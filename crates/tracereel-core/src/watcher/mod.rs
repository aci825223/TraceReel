use crate::error::{Result, TraceReelError};
use crate::model::FileChangeKind;
use crate::rollback::{RollbackPlan, StepFileChange, plan_selective_undo};
use crate::snapshot::{
    CasStore, DEFAULT_MAX_FILE_BYTES, SnapshotStats, is_ignored_relative_path, is_sensitive_file,
    looks_binary,
};
use crate::storage::{CapturedFileRevision, TraceIndex, WatchStorageStats};
use notify::{Config, Event, EventKind as NotifyEventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, mpsc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};
use uuid::Uuid;

const DEBOUNCE_WINDOW: Duration = Duration::from_millis(180);
const POLL_INTERVAL: Duration = Duration::from_millis(45);

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WatcherStatus {
    pub active: bool,
    pub workspace_root: String,
    pub store_root: String,
    pub started_at_ms: i64,
    pub baseline_files: usize,
    pub captured_events: usize,
    pub storage: WatchStorageStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RevisionWithDiff {
    pub revision: CapturedFileRevision,
    pub unified_diff: Option<String>,
}

/// Real-time Shadow Filesystem Watcher powered by OS native notifications
/// (`ReadDirectoryChangesW` on Windows / `FSEvents` on macOS / `inotify` on Linux)
/// + per-path debouncing + BLAKE3/Zstd CAS + SQLite WAL index.
pub struct WorkspaceWatcher {
    workspace_root: PathBuf,
    store_root: PathBuf,
    started_at_ms: i64,
    baseline_files: usize,
    captured_events: Arc<AtomicUsize>,
    stop_flag: Arc<AtomicBool>,
    _watcher: RecommendedWatcher,
    worker: Option<JoinHandle<()>>,
}

impl WorkspaceWatcher {
    pub fn start(
        workspace_root: impl AsRef<Path>,
        store_root: impl AsRef<Path>,
    ) -> Result<Self> {
        let workspace_root = fs::canonicalize(workspace_root.as_ref())
            .unwrap_or_else(|_| workspace_root.as_ref().to_path_buf());
        let store_root = store_root.as_ref().to_path_buf();

        let cas = CasStore::open(&store_root)?;
        let index = TraceIndex::open(&store_root)?;

        // Capture initial baseline so the VERY FIRST edit has a guaranteed before_hash (State A).
        let baseline = cas.capture_workspace(&workspace_root)?;
        let baseline_files = baseline.stats.file_count;

        let mut known_hashes: HashMap<String, String> = HashMap::with_capacity(baseline_files);
        for (rel, entry) in baseline.files {
            known_hashes.insert(rel, entry.blake3);
        }

        let (tx, rx) = mpsc::channel::<std::result::Result<Event, notify::Error>>();
        let mut watcher = RecommendedWatcher::new(
            move |res| {
                let _ = tx.send(res);
            },
            Config::default(),
        )
        .map_err(|e| TraceReelError::Adapter {
            agent: "fs_watcher".to_string(),
            message: e.to_string(),
        })?;

        watcher
            .watch(&workspace_root, RecursiveMode::Recursive)
            .map_err(|e| TraceReelError::Adapter {
                agent: "fs_watcher".to_string(),
                message: e.to_string(),
            })?;

        let stop_flag = Arc::new(AtomicBool::new(false));
        let captured_events = Arc::new(AtomicUsize::new(0));

        let ws_clone = workspace_root.clone();
        let store_clone = store_root.clone();
        let stop_clone = Arc::clone(&stop_flag);
        let count_clone = Arc::clone(&captured_events);

        let worker = thread::Builder::new()
            .name("tracereel-fs-watcher".to_string())
            .spawn(move || {
                run_debounced_worker(
                    ws_clone,
                    store_clone,
                    cas,
                    index,
                    known_hashes,
                    rx,
                    stop_clone,
                    count_clone,
                );
            })?;

        Ok(Self {
            workspace_root,
            store_root,
            started_at_ms: chrono::Utc::now().timestamp_millis(),
            baseline_files,
            captured_events,
            stop_flag,
            _watcher: watcher,
            worker: Some(worker),
        })
    }

    pub fn workspace_root(&self) -> &Path {
        &self.workspace_root
    }

    pub fn store_root(&self) -> &Path {
        &self.store_root
    }

    pub fn status(&self) -> Result<WatcherStatus> {
        let index = TraceIndex::open(&self.store_root)?;
        let ws_str = normalize_ws_key(&self.workspace_root);
        let storage = index.storage_summary(&ws_str)?;
        Ok(WatcherStatus {
            active: !self.stop_flag.load(Ordering::Relaxed),
            workspace_root: ws_str,
            store_root: self.store_root.to_string_lossy().to_string(),
            started_at_ms: self.started_at_ms,
            baseline_files: self.baseline_files,
            captured_events: self.captured_events.load(Ordering::Relaxed),
            storage,
        })
    }

    pub fn stop(mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for WorkspaceWatcher {
    fn drop(&mut self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        if let Some(handle) = self.worker.take() {
            let _ = handle.join();
        }
    }
}

fn run_debounced_worker(
    workspace_root: PathBuf,
    store_root: PathBuf,
    cas: CasStore,
    index: TraceIndex,
    mut known_hashes: HashMap<String, String>,
    rx: mpsc::Receiver<std::result::Result<Event, notify::Error>>,
    stop_flag: Arc<AtomicBool>,
    captured_events: Arc<AtomicUsize>,
) {
    let ws_key = normalize_ws_key(&workspace_root);
    let store_canon = fs::canonicalize(&store_root).unwrap_or(store_root);
    let mut pending: HashMap<PathBuf, Instant> = HashMap::new();
    let mut need_full_rescan = false;

    while !stop_flag.load(Ordering::Relaxed) {
        // Drain incoming OS events within POLL_INTERVAL
        match rx.recv_timeout(POLL_INTERVAL) {
            Ok(Ok(event)) => {
                if matches!(event.kind, NotifyEventKind::Other) {
                    need_full_rescan = true;
                }
                let now = Instant::now();
                for p in event.paths {
                    pending.insert(p, now);
                }
                while let Ok(Ok(ev2)) = rx.try_recv() {
                    if matches!(ev2.kind, NotifyEventKind::Other) {
                        need_full_rescan = true;
                    }
                    let now2 = Instant::now();
                    for p in ev2.paths {
                        pending.insert(p, now2);
                    }
                }
            }
            Ok(Err(_)) => {
                need_full_rescan = true;
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
        }

        // Flush paths whose debounce window has elapsed
        let now = Instant::now();
        let ready: Vec<PathBuf> = pending
            .iter()
            .filter(|(_, ts)| now.duration_since(**ts) >= DEBOUNCE_WINDOW)
            .map(|(p, _)| p.clone())
            .collect();

        for path in ready {
            pending.remove(&path);
            if process_single_path(
                &workspace_root,
                &ws_key,
                &store_canon,
                &cas,
                &index,
                &mut known_hashes,
                &path,
            ) {
                captured_events.fetch_add(1, Ordering::Relaxed);
            }
        }

        // Queue overflow safety net: reconcile full workspace against known_hashes
        if need_full_rescan && pending.is_empty() {
            need_full_rescan = false;
            let count = reconcile_workspace(
                &workspace_root,
                &ws_key,
                &cas,
                &index,
                &mut known_hashes,
            );
            if count > 0 {
                captured_events.fetch_add(count, Ordering::Relaxed);
            }
        }
    }
}

fn process_single_path(
    workspace_root: &Path,
    ws_key: &str,
    store_canon: &Path,
    cas: &CasStore,
    index: &TraceIndex,
    known_hashes: &mut HashMap<String, String>,
    abs_path: &Path,
) -> bool {
    // Ignore paths inside our own CAS store
    if abs_path.starts_with(store_canon) {
        return false;
    }

    let rel_path = match abs_path.strip_prefix(workspace_root) {
        Ok(rel) => rel.to_string_lossy().replace('\\', "/"),
        Err(_) => {
            // Try canonicalized comparison on Windows (handles \\?\ prefix differences)
            let stripped_ws = ws_key.trim_start_matches("\\\\?\\");
            let raw_str = abs_path.to_string_lossy();
            let stripped_p = raw_str.trim_start_matches("\\\\?\\");
            if let Some(rest) = stripped_p
                .strip_prefix(stripped_ws)
                .map(|r| r.trim_start_matches(['\\', '/']))
            {
                rest.replace('\\', "/")
            } else {
                return false;
            }
        }
    };

    if rel_path.is_empty() || is_ignored_relative_path(&rel_path) || is_sensitive_file(abs_path) {
        return false;
    }

    let before_hash = known_hashes.get(&rel_path).cloned();

    if !abs_path.exists() {
        // File deleted (only record if we previously tracked it)
        if let Some(prev) = before_hash {
            known_hashes.remove(&rel_path);
            let rev = CapturedFileRevision {
                rev_id: Uuid::new_v4().to_string(),
                workspace_root: ws_key.to_string(),
                relative_path: rel_path,
                change_kind: FileChangeKind::Deleted,
                before_hash: Some(prev),
                after_hash: None,
                size_bytes: 0,
                compressed_bytes: 0,
                deduplicated: true,
                timestamp_ms: chrono::Utc::now().timestamp_millis(),
            };
            return index.record_revision(&rev).is_ok();
        }
        return false;
    }

    let Ok(meta) = fs::metadata(abs_path) else {
        return false;
    };
    if !meta.is_file() || meta.len() > DEFAULT_MAX_FILE_BYTES {
        return false;
    }

    let Ok(bytes) = fs::read(abs_path) else {
        return false;
    };

    let live_hash = blake3::hash(&bytes).to_hex().to_string();
    if before_hash.as_deref() == Some(live_hash.as_str()) {
        // No-op touch / identical bytes
        return false;
    }

    let Ok(blob) = cas.put_bytes(&bytes) else {
        return false;
    };

    let change_kind = if before_hash.is_some() {
        FileChangeKind::Modified
    } else {
        FileChangeKind::Created
    };
    known_hashes.insert(rel_path.clone(), blob.hash.clone());

    let rev = CapturedFileRevision {
        rev_id: Uuid::new_v4().to_string(),
        workspace_root: ws_key.to_string(),
        relative_path: rel_path,
        change_kind,
        before_hash,
        after_hash: Some(blob.hash),
        size_bytes: blob.raw_bytes,
        compressed_bytes: blob.compressed_bytes,
        deduplicated: blob.deduplicated,
        timestamp_ms: chrono::Utc::now().timestamp_millis(),
    };
    index.record_revision(&rev).is_ok()
}

fn reconcile_workspace(
    workspace_root: &Path,
    ws_key: &str,
    cas: &CasStore,
    index: &TraceIndex,
    known_hashes: &mut HashMap<String, String>,
) -> usize {
    let Ok(manifest) = cas.capture_workspace(workspace_root) else {
        return 0;
    };
    let mut recorded = 0usize;
    let mut seen: HashSet<String> = HashSet::with_capacity(manifest.files.len());
    let now_ms = chrono::Utc::now().timestamp_millis();

    for (rel, entry) in manifest.files {
        seen.insert(rel.clone());
        let prev = known_hashes.get(&rel).cloned();
        if prev.as_deref() != Some(entry.blake3.as_str()) {
            let change_kind = if prev.is_some() {
                FileChangeKind::Modified
            } else {
                FileChangeKind::Created
            };
            known_hashes.insert(rel.clone(), entry.blake3.clone());
            let rev = CapturedFileRevision {
                rev_id: Uuid::new_v4().to_string(),
                workspace_root: ws_key.to_string(),
                relative_path: rel,
                change_kind,
                before_hash: prev,
                after_hash: Some(entry.blake3),
                size_bytes: entry.size_bytes,
                compressed_bytes: 0,
                deduplicated: true,
                timestamp_ms: now_ms,
            };
            if index.record_revision(&rev).is_ok() {
                recorded += 1;
            }
        }
    }

    let removed: Vec<String> = known_hashes
        .keys()
        .filter(|k| !seen.contains(*k))
        .cloned()
        .collect();
    for rel in removed {
        if let Some(prev) = known_hashes.remove(&rel) {
            let rev = CapturedFileRevision {
                rev_id: Uuid::new_v4().to_string(),
                workspace_root: ws_key.to_string(),
                relative_path: rel,
                change_kind: FileChangeKind::Deleted,
                before_hash: Some(prev),
                after_hash: None,
                size_bytes: 0,
                compressed_bytes: 0,
                deduplicated: true,
                timestamp_ms: now_ms,
            };
            if index.record_revision(&rev).is_ok() {
                recorded += 1;
            }
        }
    }

    recorded
}

/// Normalize workspace root key cleanly (stripping Windows extended-length `\\?\` prefix).
pub fn normalize_ws_key(path: &Path) -> String {
    let raw = path.to_string_lossy();
    raw.trim_start_matches("\\\\?\\").to_string()
}

/// Compute unified diff (`before_hash -> after_hash`) for a captured revision directly from CAS.
pub fn compute_revision_diff(cas: &CasStore, rev: &CapturedFileRevision) -> Option<String> {
    let before = match &rev.before_hash {
        Some(h) => {
            let bytes = cas.get_bytes(h).ok()?;
            if looks_binary(&bytes) {
                return None;
            }
            String::from_utf8_lossy(&bytes).into_owned()
        }
        None => String::new(),
    };
    let after = match &rev.after_hash {
        Some(h) => {
            let bytes = cas.get_bytes(h).ok()?;
            if looks_binary(&bytes) {
                return None;
            }
            String::from_utf8_lossy(&bytes).into_owned()
        }
        None => String::new(),
    };
    Some(diffy::create_patch(&before, &after).to_string())
}

/// Build a REAL Selective Step Undo dry-run plan for a captured live file revision!
/// Fetches State A (`before_hash`) & State B (`after_hash`) from CAS and runs reverse 3-way merge
/// against the live file on disk (State C).
pub fn plan_revision_selective_undo(
    cas: &CasStore,
    index: &TraceIndex,
    rev_id: &str,
) -> Result<RollbackPlan> {
    let rev = index
        .get_revision(rev_id)?
        .ok_or_else(|| TraceReelError::SessionNotFound {
            agent: "fs_watcher".to_string(),
            session_id: rev_id.to_string(),
        })?;

    let before_step_content = match &rev.before_hash {
        Some(h) => Some(cas.get_utf8(h)?),
        None => None,
    };
    let after_step_content = match &rev.after_hash {
        Some(h) => Some(cas.get_utf8(h)?),
        None => None,
    };

    plan_selective_undo(
        &rev.workspace_root,
        &rev.rev_id,
        &[StepFileChange {
            relative_path: rev.relative_path,
            before_step_content,
            after_step_content,
        }],
    )
}

/// Build a multi-file atomic Selective Step Undo plan from a batch of revision IDs (e.g. an entire Turn).
/// If the same file appears multiple times in the batch, collapses chronologically from earliest `before`
/// to latest `after` so the entire batch undoes cleanly as one atomic step.
pub fn plan_multi_revision_selective_undo(
    cas: &CasStore,
    index: &TraceIndex,
    rev_ids: &[String],
) -> Result<RollbackPlan> {
    let mut revs = Vec::with_capacity(rev_ids.len());
    for id in rev_ids {
        let rev = index
            .get_revision(id)?
            .ok_or_else(|| TraceReelError::SessionNotFound {
                agent: "fs_watcher".to_string(),
                session_id: id.clone(),
            })?;
        revs.push(rev);
    }
    if revs.is_empty() {
        return Err(TraceReelError::SessionNotFound {
            agent: "fs_watcher".to_string(),
            session_id: "<empty-batch>".to_string(),
        });
    }
    revs.sort_by_key(|r| r.timestamp_ms);
    let workspace_root = revs[0].workspace_root.clone();

    let mut per_file: HashMap<String, (Option<String>, Option<String>)> = HashMap::new();
    for rev in &revs {
        per_file
            .entry(rev.relative_path.clone())
            .and_modify(|entry| {
                entry.1 = rev.after_hash.clone();
            })
            .or_insert_with(|| (rev.before_hash.clone(), rev.after_hash.clone()));
    }

    let mut changes = Vec::with_capacity(per_file.len());
    for (rel, (before_h, after_h)) in per_file {
        let before_step_content = match before_h {
            Some(h) => Some(cas.get_utf8(&h)?),
            None => None,
        };
        let after_step_content = match after_h {
            Some(h) => Some(cas.get_utf8(&h)?),
            None => None,
        };
        changes.push(StepFileChange {
            relative_path: rel,
            before_step_content,
            after_step_content,
        });
    }

    plan_selective_undo(&workspace_root, format!("batch-{}", rev_ids.len()), &changes)
}

/// Thread-safe manager holding at most one active `WorkspaceWatcher` per desktop app instance.
#[derive(Default)]
pub struct WatcherManager {
    inner: Mutex<Option<WorkspaceWatcher>>,
}

impl WatcherManager {
    pub fn start(&self, workspace_root: &Path, store_root: &Path) -> Result<WatcherStatus> {
        let mut guard = self.inner.lock().expect("watcher lock poisoned");
        if let Some(old) = guard.take() {
            old.stop();
        }
        let w = WorkspaceWatcher::start(workspace_root, store_root)?;
        let st = w.status()?;
        *guard = Some(w);
        Ok(st)
    }

    pub fn stop(&self) -> Option<WatcherStatus> {
        let mut guard = self.inner.lock().expect("watcher lock poisoned");
        let old = guard.take()?;
        let mut st = old.status().ok();
        old.stop();
        if let Some(s) = st.as_mut() {
            s.active = false;
        }
        st
    }

    pub fn status(&self) -> Option<WatcherStatus> {
        let guard = self.inner.lock().expect("watcher lock poisoned");
        guard.as_ref().and_then(|w| w.status().ok())
    }
}

/// Benchmark metrics returned by the built-in resume benchmark harness.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchmarkReport {
    pub iterations: usize,
    pub total_raw_bytes: u64,
    pub total_stored_bytes: u64,
    pub storage_savings_pct: f64,
    pub p50_write_us: u64,
    pub p95_write_us: u64,
    pub selective_undo_passed: usize,
    pub toctou_blocks_passed: usize,
    pub undo_of_undo_passed: usize,
    pub baseline_stats: SnapshotStats,
}

/// Run an automated high-burst CAS + SQLite WAL + Selective Undo + TOCTOU stress benchmark.
pub fn run_core_benchmark(iterations: usize) -> Result<BenchmarkReport> {
    let temp_root = std::env::temp_dir().join(format!("tracereel-bench-{}", Uuid::new_v4()));
    let ws = temp_root.join("repo");
    let store = temp_root.join(".tracereel");
    fs::create_dir_all(&ws)?;

    let cas = CasStore::open(&store)?;
    let index = TraceIndex::open(&store)?;
    let ws_key = normalize_ws_key(&ws);

    // Seed 20 realistic source files
    for i in 0..20 {
        let content = format!(
            "// Module {i}\n{}\n",
            (0..40)
                .map(|line| format!("pub fn step_{i}_line_{line}() -> usize {{ {line} }}"))
                .collect::<Vec<_>>()
                .join("\n")
        );
        fs::write(ws.join(format!("mod_{i:02}.rs")), content)?;
    }
    let baseline = cas.capture_workspace(&ws)?;

    // Burst write latency & dedup benchmark
    let mut latencies_us = Vec::with_capacity(iterations);
    let mut total_raw = 0u64;
    let mut total_stored = 0u64;
    let base_file = fs::read_to_string(ws.join("mod_00.rs"))?;

    for step in 0..iterations {
        let t0 = Instant::now();
        // Repeat identical content on 50% of steps to model real multi-file snapshot cadence
        let payload = if step % 2 == 0 {
            base_file.clone()
        } else {
            format!("{base_file}\n// burst edit #{step}\n")
        };
        let blob = cas.put_bytes(payload.as_bytes())?;
        let rev = CapturedFileRevision {
            rev_id: format!("bench-{step}"),
            workspace_root: ws_key.clone(),
            relative_path: "mod_00.rs".to_string(),
            change_kind: FileChangeKind::Modified,
            before_hash: None,
            after_hash: Some(blob.hash),
            size_bytes: blob.raw_bytes,
            compressed_bytes: blob.compressed_bytes,
            deduplicated: blob.deduplicated,
            timestamp_ms: chrono::Utc::now().timestamp_millis(),
        };
        index.record_revision(&rev)?;
        latencies_us.push(t0.elapsed().as_micros() as u64);

        total_raw += blob.raw_bytes;
        if !blob.deduplicated {
            total_stored += blob.compressed_bytes;
        }
    }

    latencies_us.sort_unstable();
    let p50 = latencies_us
        .get(latencies_us.len() / 2)
        .copied()
        .unwrap_or(0);
    let p95 = latencies_us
        .get((latencies_us.len() * 95) / 100)
        .copied()
        .unwrap_or(0);

    // Fault-injection & Selective Undo stress verification (50 rounds)
    let mut selective_undo_passed = 0usize;
    let mut toctou_blocks_passed = 0usize;
    let mut undo_of_undo_passed = 0usize;

    for round in 0..50 {
        let rel = format!("stress_{round:02}.rs");
        let p = ws.join(&rel);
        let a = "fn top() { 1 }\nfn mid_1() { 2 }\nfn mid_2() { 3 }\nfn mid_3() { 4 }\nfn bot() { 5 }\n";
        let b = "fn top() { 999 }\nfn mid_1() { 2 }\nfn mid_2() { 3 }\nfn mid_3() { 4 }\nfn bot() { 5 }\n";
        let c = "fn top() { 999 }\nfn mid_1() { 2 }\nfn mid_2() { 3 }\nfn mid_3() { 4 }\nfn bot() { 500 }\n";
        fs::write(&p, c)?;

        let plan = plan_selective_undo(
            &ws,
            format!("stress-{round}"),
            &[StepFileChange {
                relative_path: rel.clone(),
                before_step_content: Some(a.to_string()),
                after_step_content: Some(b.to_string()),
            }],
        )?;

        // Half the rounds test TOCTOU concurrent external edit blocking!
        if round % 2 == 0 {
            fs::write(&p, "CONCURRENT HUMAN EDIT\n")?;
            if matches!(
                crate::rollback::apply_rollback_plan(&cas, &plan),
                Err(TraceReelError::ConcurrentModification { .. })
            ) && fs::read_to_string(&p)? == "CONCURRENT HUMAN EDIT\n"
            {
                toctou_blocks_passed += 1;
            }
        } else {
            let tx = crate::rollback::apply_rollback_plan(&cas, &plan)?;
            let after_apply = fs::read_to_string(&p)?;
            if after_apply
                == "fn top() { 1 }\nfn mid_1() { 2 }\nfn mid_2() { 3 }\nfn mid_3() { 4 }\nfn bot() { 500 }\n"
            {
                selective_undo_passed += 1;
            }
            crate::rollback::undo_rollback(&cas, &tx.tx_id)?;
            if fs::read_to_string(&p)? == c {
                undo_of_undo_passed += 1;
            }
        }
    }

    let savings = if total_raw > 0 {
        100.0 * (1.0 - (total_stored as f64 / total_raw as f64))
    } else {
        0.0
    };

    let _ = fs::remove_dir_all(&temp_root);

    Ok(BenchmarkReport {
        iterations,
        total_raw_bytes: total_raw,
        total_stored_bytes: total_stored,
        storage_savings_pct: savings,
        p50_write_us: p50,
        p95_write_us: p95,
        selective_undo_passed,
        toctou_blocks_passed,
        undo_of_undo_passed,
        baseline_stats: baseline.stats,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::rollback::{apply_rollback_plan, undo_rollback};
    use tempfile::TempDir;

    #[test]
    fn live_watcher_captures_edit_and_executes_real_selective_undo() {
        let dir = TempDir::new().unwrap();
        let ws = dir.path().join("repo");
        let store = dir.path().join(".tracereel");
        fs::create_dir_all(&ws).unwrap();

        let file_path = ws.join("engine.rs");
        let v0 = "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\n";
        fs::write(&file_path, v0).unwrap();

        let watcher = WorkspaceWatcher::start(&ws, &store).unwrap();
        let ws_key = normalize_ws_key(watcher.workspace_root());

        // Simulate Agent Step 7 breaking line 1
        let v1 = "BUG STEP 7\nline 2\nline 3\nline 4\nline 5\nline 6\n";
        fs::write(&file_path, v1).unwrap();
        thread::sleep(Duration::from_millis(450));

        // Simulate Agent Step 12 adding good feature on line 6
        let v2 = "BUG STEP 7\nline 2\nline 3\nline 4\nline 5\nGOOD FEATURE STEP 12\n";
        fs::write(&file_path, v2).unwrap();
        thread::sleep(Duration::from_millis(450));

        let index = TraceIndex::open(&store).unwrap();
        let cas = CasStore::open(&store).unwrap();
        let revs = index.list_revisions(&ws_key, 20).unwrap();
        assert!(
            revs.len() >= 2,
            "expected at least 2 captured revisions, got {}",
            revs.len()
        );

        // Find Step 7 revision (earliest revision of engine.rs)
        let step7_rev = revs.last().unwrap();
        let plan = plan_revision_selective_undo(&cas, &index, &step7_rev.rev_id).unwrap();
        assert_eq!(plan.conflict_count, 0);

        // Apply REAL Selective Undo on disk -> reverts line 1 while KEEPING line 6!
        let tx = apply_rollback_plan(&cas, &plan).unwrap();
        assert_eq!(
            fs::read_to_string(&file_path).unwrap(),
            "line 1\nline 2\nline 3\nline 4\nline 5\nGOOD FEATURE STEP 12\n"
        );

        // One-click Undo-of-Undo restores v2 losslessly!
        undo_rollback(&cas, &tx.tx_id).unwrap();
        assert_eq!(fs::read_to_string(&file_path).unwrap(), v2);

        watcher.stop();
    }

    #[test]
    fn benchmark_achieves_high_dedup_and_zero_toctou_failures() {
        let report = run_core_benchmark(200).unwrap();
        assert!(
            report.storage_savings_pct >= 80.0,
            "expected >=80% storage savings, got {:.1}%",
            report.storage_savings_pct
        );
        assert_eq!(report.selective_undo_passed, 25);
        assert_eq!(report.toctou_blocks_passed, 25);
        assert_eq!(report.undo_of_undo_passed, 25);
    }
}
