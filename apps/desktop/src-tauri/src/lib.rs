use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::State;
use tracereel_core::adapters::{discover_all_sessions, load_session_by_agent};
use tracereel_core::causal::{
    CausalGraph, FusionSummary, build_causal_graph, fuse_live_revisions_into_session,
};
use tracereel_core::export::{
    ExportHtmlResult, RedactionOptions, export_interactive_html_to_file,
};
use tracereel_core::rollback::{
    HunkChoice, RollbackPlan, RollbackTransaction, StepFileChange, apply_rollback_plan,
    plan_selective_undo, resolve_plan_conflicts, undo_rollback,
};
use tracereel_core::snapshot::CasStore;
use tracereel_core::storage::TraceIndex;
use tracereel_core::watcher::{
    BenchmarkReport, RevisionWithDiff, WatcherManager, WatcherStatus, compute_revision_diff,
    normalize_ws_key, plan_multi_revision_selective_undo, plan_revision_selective_undo,
    run_core_benchmark,
};
use tracereel_core::{AgentKind, TraceSession, TraceSessionSummary};

#[derive(Serialize)]
struct LoadedSessionPayload {
    session: TraceSession,
    causal_graph: CausalGraph,
    fusion: FusionSummary,
    fusion_workspace: Option<String>,
}

#[derive(Deserialize)]
struct PlanRollbackInput {
    workspace_root: String,
    step_id: String,
    changes: Vec<StepFileChange>,
}

#[derive(Serialize)]
struct SandboxUndoDemoResult {
    plan: RollbackPlan,
    before_step_7: String,
    after_step_7: String,
    current_after_step_12: String,
    merged_result: String,
    tx_committed: RollbackTransaction,
    restored_after_undo_of_undo: String,
}

/// Resolve a safe CAS store directory for a workspace.
/// Avoids creating `.tracereel` at a bare drive root like `D:\`; uses app data dir instead
/// for drive roots, and `<workspace>/.tracereel` for normal project folders.
fn resolve_cas_dir(workspace_root: &str) -> PathBuf {
    let ws = PathBuf::from(workspace_root);
    let is_drive_root = ws.parent().is_none()
        || workspace_root.trim().len() <= 3;
    if is_drive_root {
        let drive_tag: String = workspace_root
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        return std::env::temp_dir()
            .join("tracereel-stores")
            .join(if drive_tag.is_empty() {
                "root".to_string()
            } else {
                drive_tag
            });
    }
    ws.join(".tracereel")
}

#[tauri::command]
fn discover_sessions(limit_per_agent: Option<usize>) -> Vec<TraceSessionSummary> {
    discover_all_sessions(limit_per_agent.or(Some(80)))
}

fn load_and_fuse_session(
    watcher: &WatcherManager,
    agent: AgentKind,
    session_id: &str,
) -> Result<LoadedSessionPayload, String> {
    let mut session = load_session_by_agent(agent, session_id).map_err(|e| e.to_string())?;
    let mut fusion = FusionSummary::default();
    let mut fusion_workspace: Option<String> = None;

    // Candidate workspace for live CAS auto-attribution:
    // 1. Currently watched workspace if active (or matching)
    // 2. Session's own workspace_root if it has a .tracereel/index.sqlite
    let active_watch_ws = watcher.status().map(|st| st.workspace_root);
    let candidate_ws = active_watch_ws.or_else(|| {
        session
            .summary
            .workspace_root
            .as_deref()
            .filter(|p| p.trim().len() > 3)
            .map(|p| p.to_string())
    });

    if let Some(ws_root) = candidate_ws {
        let store_dir = resolve_cas_dir(&ws_root);
        if store_dir.join("index.sqlite").exists() {
            if let (Ok(cas), Ok(index)) = (CasStore::open(&store_dir), TraceIndex::open(&store_dir))
            {
                let canon_ws =
                    fs::canonicalize(&ws_root).unwrap_or_else(|_| PathBuf::from(&ws_root));
                let ws_key = normalize_ws_key(&canon_ws);
                if let Ok(revs) = index.list_revisions(&ws_key, 200) {
                    if !revs.is_empty() {
                        fusion = fuse_live_revisions_into_session(&mut session, &cas, &revs);
                        if fusion.fused_count > 0 {
                            fusion_workspace = Some(ws_key);
                        }
                    }
                }
            }
        }
    }

    let causal_graph = build_causal_graph(&session);
    Ok(LoadedSessionPayload {
        session,
        causal_graph,
        fusion,
        fusion_workspace,
    })
}

#[tauri::command]
fn load_session(
    watcher: State<'_, WatcherManager>,
    agent: AgentKind,
    session_id: String,
) -> Result<LoadedSessionPayload, String> {
    load_and_fuse_session(&watcher, agent, &session_id)
}

#[tauri::command]
fn export_session_html(
    watcher: State<'_, WatcherManager>,
    agent: AgentKind,
    session_id: String,
    redact_secrets: Option<bool>,
    mask_home_paths: Option<bool>,
) -> Result<ExportHtmlResult, String> {
    let payload = load_and_fuse_session(&watcher, agent, &session_id)?;
    let opts = RedactionOptions {
        redact_secrets: redact_secrets.unwrap_or(true),
        mask_home_paths: mask_home_paths.unwrap_or(true),
    };

    let safe_id: String = session_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(24)
        .collect();
    let ts_tag = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    let file_name = format!("tracereel-{}-{}-{}.html", agent.as_str(), safe_id, ts_tag);

    let out_dir = dirs::desktop_dir()
        .or_else(dirs::document_dir)
        .unwrap_or_else(std::env::temp_dir)
        .join("TraceReel-Replays");
    let out_path = out_dir.join(file_name);

    export_interactive_html_to_file(&payload.session, &payload.causal_graph, &opts, &out_path)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn open_exported_file(path: String) -> Result<(), String> {
    let p = Path::new(&path);
    if !p.exists() {
        return Err(format!("Exported file not found: {path}"));
    }
    #[cfg(target_os = "windows")]
    {
        std::process::Command::new("cmd")
            .args(["/C", "start", "", &path])
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    #[cfg(all(unix, not(target_os = "macos")))]
    {
        std::process::Command::new("xdg-open")
            .arg(&path)
            .spawn()
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn start_workspace_watch(
    watcher: State<'_, WatcherManager>,
    workspace_root: String,
) -> Result<WatcherStatus, String> {
    let trimmed = workspace_root.trim();
    if trimmed.is_empty() {
        return Err("Workspace path cannot be empty".to_string());
    }
    let ws_path = Path::new(trimmed);
    if !ws_path.exists() || !ws_path.is_dir() {
        return Err(format!("Workspace directory does not exist: {trimmed}"));
    }
    // Guard against accidentally baseline-scanning an entire drive root (e.g. D:\)
    if trimmed.len() <= 3 && trimmed.contains(':') {
        return Err(
            "Refusing to watch an entire drive root (e.g. D:\\). Pick a specific project folder like D:\\TraceReel."
                .to_string(),
        );
    }
    let store_dir = resolve_cas_dir(trimmed);
    watcher
        .start(ws_path, &store_dir)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn stop_workspace_watch(watcher: State<'_, WatcherManager>) -> Option<WatcherStatus> {
    watcher.stop()
}

#[tauri::command]
fn get_watch_status(watcher: State<'_, WatcherManager>) -> Option<WatcherStatus> {
    watcher.status()
}

#[tauri::command]
fn list_captured_revisions(
    workspace_root: String,
    limit: Option<usize>,
) -> Result<Vec<RevisionWithDiff>, String> {
    let trimmed = workspace_root.trim();
    if trimmed.is_empty() {
        return Ok(Vec::new());
    }
    let store_dir = resolve_cas_dir(trimmed);
    if !store_dir.join("index.sqlite").exists() {
        return Ok(Vec::new());
    }
    let canon_ws = fs::canonicalize(trimmed).unwrap_or_else(|_| PathBuf::from(trimmed));
    let ws_key = normalize_ws_key(&canon_ws);

    let cas = CasStore::open(&store_dir).map_err(|e| e.to_string())?;
    let index = TraceIndex::open(&store_dir).map_err(|e| e.to_string())?;
    let revs = index
        .list_revisions(&ws_key, limit.unwrap_or(80))
        .map_err(|e| e.to_string())?;

    let mut out = Vec::with_capacity(revs.len());
    for rev in revs {
        let unified_diff = compute_revision_diff(&cas, &rev);
        out.push(RevisionWithDiff {
            revision: rev,
            unified_diff,
        });
    }
    Ok(out)
}

#[tauri::command]
fn pick_workspace_folder(initial_dir: Option<String>) -> Option<String> {
    let mut dialog = rfd::FileDialog::new().set_title("Select Project Workspace for TraceReel");
    if let Some(dir) = initial_dir.filter(|s| !s.trim().is_empty()) {
        let p = Path::new(&dir);
        if p.exists() && p.is_dir() {
            dialog = dialog.set_directory(p);
        }
    }
    dialog
        .pick_folder()
        .map(|p| p.to_string_lossy().to_string())
}

#[tauri::command]
fn plan_revision_undo(workspace_root: String, rev_id: String) -> Result<RollbackPlan, String> {
    let store_dir = resolve_cas_dir(workspace_root.trim());
    let cas = CasStore::open(&store_dir).map_err(|e| e.to_string())?;
    let index = TraceIndex::open(&store_dir).map_err(|e| e.to_string())?;
    plan_revision_selective_undo(&cas, &index, &rev_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn plan_multi_revision_undo(
    workspace_root: String,
    rev_ids: Vec<String>,
) -> Result<RollbackPlan, String> {
    let store_dir = resolve_cas_dir(workspace_root.trim());
    let cas = CasStore::open(&store_dir).map_err(|e| e.to_string())?;
    let index = TraceIndex::open(&store_dir).map_err(|e| e.to_string())?;
    plan_multi_revision_selective_undo(&cas, &index, &rev_ids).map_err(|e| e.to_string())
}

#[tauri::command]
fn resolve_and_apply_rollback(
    plan: RollbackPlan,
    choices: HashMap<String, HunkChoice>,
) -> Result<RollbackTransaction, String> {
    let resolved = resolve_plan_conflicts(&plan, &choices);
    let cas =
        CasStore::open(resolve_cas_dir(&resolved.workspace_root)).map_err(|e| e.to_string())?;
    apply_rollback_plan(&cas, &resolved).map_err(|e| e.to_string())
}

#[tauri::command]
fn plan_rollback(input: PlanRollbackInput) -> Result<RollbackPlan, String> {
    plan_selective_undo(&input.workspace_root, input.step_id, &input.changes)
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn apply_rollback(plan: RollbackPlan) -> Result<RollbackTransaction, String> {
    let cas = CasStore::open(resolve_cas_dir(&plan.workspace_root)).map_err(|e| e.to_string())?;
    apply_rollback_plan(&cas, &plan).map_err(|e| e.to_string())
}

#[tauri::command]
fn revert_rollback(workspace_root: String, tx_id: String) -> Result<RollbackTransaction, String> {
    let cas = CasStore::open(resolve_cas_dir(&workspace_root)).map_err(|e| e.to_string())?;
    undo_rollback(&cas, &tx_id).map_err(|e| e.to_string())
}

#[tauri::command]
fn run_core_benchmark_cmd(iterations: Option<usize>) -> Result<BenchmarkReport, String> {
    run_core_benchmark(iterations.unwrap_or(300)).map_err(|e| e.to_string())
}

/// Sanitize an arbitrary path hint (which may be a Windows absolute path like `/D:/TraceReel/README.md`)
/// into a safe relative path inside the isolated sandbox workspace.
fn sanitize_sandbox_rel_path(raw: Option<String>) -> String {
    let default_path = "src/timeline_engine.ts".to_string();
    let Some(s) = raw else {
        return default_path;
    };
    let normalized = s.trim().replace('\\', "/");
    if normalized.is_empty() {
        return default_path;
    }
    let parts: Vec<&str> = normalized
        .split('/')
        .filter(|seg| {
            !seg.is_empty()
                && *seg != "."
                && *seg != ".."
                && !seg.contains(':')
                && !seg.contains('*')
                && !seg.contains('?')
                && !seg.contains('"')
                && !seg.contains('<')
                && !seg.contains('>')
                && !seg.contains('|')
        })
        .collect();
    if parts.is_empty() {
        return default_path;
    }
    let take_start = parts.len().saturating_sub(2);
    parts[take_start..].join("/")
}

/// Interactive verification command: executes real reverse 3-way merge + transactional apply
/// + undo-of-undo inside an isolated temp directory without touching the user's real project.
#[tauri::command]
fn run_selective_undo_sandbox_demo(
    file_name: Option<String>,
    simulate_conflict: Option<bool>,
) -> Result<SandboxUndoDemoResult, String> {
    let fname = sanitize_sandbox_rel_path(file_name);
    let conflict_mode = simulate_conflict.unwrap_or(false);

    let sandbox_root = std::env::temp_dir().join(format!(
        "tracereel-sandbox-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let ws = sandbox_root.join("repo");
    fs::create_dir_all(&ws).map_err(|e| e.to_string())?;
    let cas = CasStore::open(sandbox_root.join(".tracereel")).map_err(|e| e.to_string())?;

    let before_s7 = [
        "export interface ScrubConfig {",
        "  fps: number;",
        "  cacheBudgetMb: number;",
        "  debounceMs: number;",
        "}",
        "",
        "export function computeFrameBudget(fps: number): number {",
        "  return 1000 / Math.max(fps, 30);",
        "}",
        "",
        "export function formatTokenCount(n: number): string {",
        "  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;",
        "}",
        "",
    ]
    .join("\n");

    let after_s7 = [
        "export interface ScrubConfig {",
        "  fps: number;",
        "  cacheBudgetMb: number;",
        "  debounceMs: number;",
        "}",
        "",
        "// [Step 7 — Misguided refactor broke 120fps cap]",
        "export function computeFrameBudget(fps: number): number {",
        "  return 1000 / Math.min(fps, 15); // BUG introduced in step 7",
        "}",
        "",
        "export function formatTokenCount(n: number): string {",
        "  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;",
        "}",
        "",
    ]
    .join("\n");

    let current_s12 = if conflict_mode {
        [
            "export interface ScrubConfig {",
            "  fps: number;",
            "  cacheBudgetMb: number;",
            "  debounceMs: number;",
            "}",
            "",
            "// [Step 11 — Edited the SAME lines as Step 7 -> overlapping conflict!]",
            "export function computeFrameBudget(fps: number): number {",
            "  return Math.floor(1000 / Math.min(fps, 24));",
            "}",
            "",
            "export function formatTokenCount(n: number): string {",
            "  return n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : `${n}`;",
            "}",
            "",
        ]
        .join("\n")
    } else {
        [
            "export interface ScrubConfig {",
            "  fps: number;",
            "  cacheBudgetMb: number;",
            "  debounceMs: number;",
            "}",
            "",
            "// [Step 7 — Misguided refactor broke 120fps cap]",
            "export function computeFrameBudget(fps: number): number {",
            "  return 1000 / Math.min(fps, 15); // BUG introduced in step 7",
            "}",
            "",
            "// [Step 12 — Good feature we MUST preserve when undoing Step 7]",
            "export function formatTokenCount(n: number): string {",
            "  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;",
            "  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;",
            "}",
            "",
        ]
        .join("\n")
    };

    let target_file = ws.join(&fname);
    if let Some(parent) = target_file.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    fs::write(&target_file, &current_s12).map_err(|e| e.to_string())?;

    let plan = plan_selective_undo(
        &ws,
        "step-7",
        &[StepFileChange {
            relative_path: fname.clone(),
            before_step_content: Some(before_s7.clone()),
            after_step_content: Some(after_s7.clone()),
        }],
    )
    .map_err(|e| e.to_string())?;

    let (merged_result, tx_committed, restored) = if plan.conflict_count == 0 {
        let tx = apply_rollback_plan(&cas, &plan).map_err(|e| e.to_string())?;
        let after_apply = fs::read_to_string(&target_file).map_err(|e| e.to_string())?;
        let _undone = undo_rollback(&cas, &tx.tx_id).map_err(|e| e.to_string())?;
        let after_undo = fs::read_to_string(&target_file).map_err(|e| e.to_string())?;
        (after_apply, tx, after_undo)
    } else {
        let merged_preview = plan
            .files
            .first()
            .and_then(|f| f.proposed_content.clone())
            .unwrap_or_default();
        let placeholder_tx = RollbackTransaction {
            tx_id: "blocked-by-conflict".to_string(),
            step_id: "step-7".to_string(),
            workspace_root: ws.to_string_lossy().to_string(),
            created_at_ms: 0,
            state: tracereel_core::rollback::TransactionState::Pending,
            backups: vec![],
        };
        (merged_preview, placeholder_tx, current_s12.clone())
    };

    let _ = fs::remove_dir_all(&sandbox_root);

    Ok(SandboxUndoDemoResult {
        plan,
        before_step_7: before_s7,
        after_step_7: after_s7,
        current_after_step_12: current_s12,
        merged_result,
        tx_committed,
        restored_after_undo_of_undo: restored,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(WatcherManager::default())
        .invoke_handler(tauri::generate_handler![
            discover_sessions,
            load_session,
            export_session_html,
            open_exported_file,
            pick_workspace_folder,
            start_workspace_watch,
            stop_workspace_watch,
            get_watch_status,
            list_captured_revisions,
            plan_revision_undo,
            plan_multi_revision_undo,
            resolve_and_apply_rollback,
            plan_rollback,
            apply_rollback,
            revert_rollback,
            run_core_benchmark_cmd,
            run_selective_undo_sandbox_demo
        ])
        .run(tauri::generate_context!())
        .expect("error while running TraceReel desktop");
}
