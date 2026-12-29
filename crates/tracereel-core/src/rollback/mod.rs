use crate::error::{Result, TraceReelError};
use crate::snapshot::CasStore;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use uuid::Uuid;

/// Input describing a single file modified by the target step S that the user wants to undo.
/// - `before_step_content` (A): file content immediately before step S
/// - `after_step_content`  (B): file content immediately after step S
/// - Current workspace file on disk is (C)
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepFileChange {
    pub relative_path: String,
    pub before_step_content: Option<String>,
    pub after_step_content: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilePlanStatus {
    /// Clean reverse 3-way merge succeeded; subsequent non-overlapping edits are preserved.
    CleanMerge,
    /// File was created by step S and has not been modified since -> safe to delete.
    CleanDelete,
    /// File was deleted by step S and still absent -> safe to recreate.
    CleanRecreate,
    /// Overlapping lines changed between step S and current workspace -> needs user resolution.
    Conflict,
    /// Nothing to change (already matches expected undone state).
    NoOp,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum HunkChoice {
    /// Keep current workspace lines (preserve later edits).
    KeepOurs,
    /// Take pre-step lines (revert this hunk to before target step).
    TakeTheirs,
    /// Keep both blocks concatenated.
    KeepBoth,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConflictHunk {
    pub hunk_id: String,
    pub start_line: usize,
    pub ours_text: String,
    pub theirs_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlannedFileRollback {
    pub relative_path: String,
    pub status: FilePlanStatus,
    /// Live BLAKE3 hash observed during Dry-Run (re-checked at apply time to block TOCTOU races).
    pub expected_current_hash: Option<String>,
    /// Merged content to write (None if status == CleanDelete).
    pub proposed_content: Option<String>,
    /// Preview unified diff from current workspace -> proposed state.
    pub preview_diff: Option<String>,
    pub warning: Option<String>,
    #[serde(default)]
    pub conflict_hunks: Vec<ConflictHunk>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RollbackPlan {
    pub plan_id: String,
    pub step_id: String,
    pub workspace_root: String,
    pub files: Vec<PlannedFileRollback>,
    pub conflict_count: usize,
    pub semantic_warning: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RollbackBackupEntry {
    pub relative_path: String,
    /// CAS hash of file content right before applying rollback (None if file did not exist).
    pub pre_rollback_hash: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TransactionState {
    Pending,
    Committed,
    RolledBack,
    Failed,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RollbackTransaction {
    pub tx_id: String,
    pub step_id: String,
    pub workspace_root: String,
    pub created_at_ms: i64,
    pub state: TransactionState,
    pub backups: Vec<RollbackBackupEntry>,
}

/// Phase 1: Pure in-memory Dry-Run of Selective Step Undo.
/// Computes reverse 3-way merge: `merge(base = B, ours = C, theirs = A)`.
pub fn plan_selective_undo(
    workspace_root: impl AsRef<Path>,
    step_id: impl Into<String>,
    changes: &[StepFileChange],
) -> Result<RollbackPlan> {
    let root = workspace_root.as_ref();
    let mut planned = Vec::with_capacity(changes.len());
    let mut conflict_count = 0usize;

    for ch in changes {
        let abs = root.join(&ch.relative_path);
        let current_bytes = if abs.exists() {
            Some(fs::read(&abs)?)
        } else {
            None
        };
        let expected_current_hash = current_bytes
            .as_ref()
            .map(|b| blake3::hash(b).to_hex().to_string());
        let current_text = current_bytes
            .as_ref()
            .map(|b| String::from_utf8_lossy(b).into_owned());

        let item = match (&ch.before_step_content, &ch.after_step_content, &current_text) {
            // Normal modification: A -> B, currently C. Reverse 3-way merge(base=B, ours=C, theirs=A).
            (Some(a), Some(b), Some(c)) => {
                if c == a {
                    PlannedFileRollback {
                        relative_path: ch.relative_path.clone(),
                        status: FilePlanStatus::NoOp,
                        expected_current_hash,
                        proposed_content: Some(c.clone()),
                        preview_diff: None,
                        warning: None,
                        conflict_hunks: Vec::new(),
                    }
                } else {
                    match diffy::merge(b, c, a) {
                        Ok(merged) => {
                            let preview = diffy::create_patch(c, &merged).to_string();
                            PlannedFileRollback {
                                relative_path: ch.relative_path.clone(),
                                status: FilePlanStatus::CleanMerge,
                                expected_current_hash,
                                proposed_content: Some(merged),
                                preview_diff: Some(preview),
                                warning: None,
                                conflict_hunks: Vec::new(),
                            }
                        }
                        Err(conflicted) => {
                            conflict_count += 1;
                            let conflict_hunks =
                                parse_conflict_hunks(&ch.relative_path, &conflicted);
                            PlannedFileRollback {
                                relative_path: ch.relative_path.clone(),
                                status: FilePlanStatus::Conflict,
                                expected_current_hash,
                                proposed_content: Some(conflicted),
                                preview_diff: None,
                                warning: Some(
                                    "Overlapping edits occurred after this step; resolve conflict hunks before applying."
                                        .to_string(),
                                ),
                                conflict_hunks,
                            }
                        }
                    }
                }
            }
            // Step created this file (A=None, B=Some). Safe to delete if unchanged since B.
            (None, Some(b), Some(c)) => {
                if c == b {
                    PlannedFileRollback {
                        relative_path: ch.relative_path.clone(),
                        status: FilePlanStatus::CleanDelete,
                        expected_current_hash,
                        proposed_content: None,
                        preview_diff: Some(diffy::create_patch(c, "").to_string()),
                        warning: None,
                        conflict_hunks: Vec::new(),
                    }
                } else {
                    conflict_count += 1;
                    PlannedFileRollback {
                        relative_path: ch.relative_path.clone(),
                        status: FilePlanStatus::Conflict,
                        expected_current_hash,
                        proposed_content: None,
                        preview_diff: None,
                        warning: Some(
                            "File created in this step was modified by later steps; refusing automatic deletion."
                                .to_string(),
                        ),
                        conflict_hunks: Vec::new(),
                    }
                }
            }
            // Step deleted this file (A=Some, B=None). Recreate if still absent.
            (Some(a), None, None) => PlannedFileRollback {
                relative_path: ch.relative_path.clone(),
                status: FilePlanStatus::CleanRecreate,
                expected_current_hash,
                proposed_content: Some(a.clone()),
                preview_diff: Some(diffy::create_patch("", a).to_string()),
                warning: None,
                conflict_hunks: Vec::new(),
            },
            // Step deleted file, later step recreated it -> conflict.
            (Some(a), None, Some(c)) => {
                if c == a {
                    PlannedFileRollback {
                        relative_path: ch.relative_path.clone(),
                        status: FilePlanStatus::NoOp,
                        expected_current_hash,
                        proposed_content: Some(c.clone()),
                        preview_diff: None,
                        warning: None,
                        conflict_hunks: Vec::new(),
                    }
                } else {
                    conflict_count += 1;
                    PlannedFileRollback {
                        relative_path: ch.relative_path.clone(),
                        status: FilePlanStatus::Conflict,
                        expected_current_hash,
                        proposed_content: None,
                        preview_diff: None,
                        warning: Some(
                            "File deleted in this step was recreated with different content later."
                                .to_string(),
                        ),
                        conflict_hunks: Vec::new(),
                    }
                }
            }
            // File already absent for a CleanDelete or inconsistent missing file.
            (None, Some(_), None) => PlannedFileRollback {
                relative_path: ch.relative_path.clone(),
                status: FilePlanStatus::NoOp,
                expected_current_hash: None,
                proposed_content: None,
                preview_diff: None,
                warning: None,
                conflict_hunks: Vec::new(),
            },
            (Some(_), Some(_), None) => {
                conflict_count += 1;
                PlannedFileRollback {
                    relative_path: ch.relative_path.clone(),
                    status: FilePlanStatus::Conflict,
                    expected_current_hash: None,
                    proposed_content: None,
                    preview_diff: None,
                    warning: Some("Target file was deleted after this step.".to_string()),
                    conflict_hunks: Vec::new(),
                }
            }
            (None, None, _) => PlannedFileRollback {
                relative_path: ch.relative_path.clone(),
                status: FilePlanStatus::NoOp,
                expected_current_hash,
                proposed_content: current_text,
                preview_diff: None,
                warning: None,
                conflict_hunks: Vec::new(),
            },
        };

        planned.push(item);
    }

    Ok(RollbackPlan {
        plan_id: Uuid::new_v4().to_string(),
        step_id: step_id.into(),
        workspace_root: root.to_string_lossy().to_string(),
        files: planned,
        conflict_count,
        semantic_warning:
            "Reverse 3-way merge preserves non-overlapping text edits, but later code may still reference symbols introduced in the undone step. Run tests or typecheck after rollback."
                .to_string(),
    })
}

/// Parse standard `<<<<<<<` / `=======` / `>>>>>>>` conflict markers into structured hunks.
pub fn parse_conflict_hunks(relative_path: &str, conflicted: &str) -> Vec<ConflictHunk> {
    let mut hunks = Vec::new();
    let lines: Vec<&str> = conflicted.lines().collect();
    let mut i = 0usize;
    let mut idx = 0usize;

    while i < lines.len() {
        if lines[i].starts_with("<<<<<<<") {
            let start_line = i + 1;
            i += 1;
            let mut ours = Vec::new();
            let mut theirs = Vec::new();
            let mut in_theirs = false;

            while i < lines.len() && !lines[i].starts_with(">>>>>>>") {
                if lines[i].starts_with("=======") {
                    in_theirs = true;
                } else if !in_theirs {
                    ours.push(lines[i]);
                } else {
                    theirs.push(lines[i]);
                }
                i += 1;
            }
            hunks.push(ConflictHunk {
                hunk_id: format!("{relative_path}::hunk-{idx}"),
                start_line,
                ours_text: ours.join("\n"),
                theirs_text: theirs.join("\n"),
            });
            idx += 1;
        }
        i += 1;
    }

    hunks
}

/// Apply per-hunk user resolutions (`KeepOurs` / `TakeTheirs` / `KeepBoth`) to a conflicted
/// `RollbackPlan`, producing a clean conflict-free plan ready for transactional apply.
pub fn resolve_plan_conflicts(
    plan: &RollbackPlan,
    choices: &HashMap<String, HunkChoice>,
) -> RollbackPlan {
    let mut resolved = plan.clone();
    let mut remaining_conflicts = 0usize;

    for file in &mut resolved.files {
        if file.status != FilePlanStatus::Conflict || file.conflict_hunks.is_empty() {
            if file.status == FilePlanStatus::Conflict {
                remaining_conflicts += 1;
            }
            continue;
        }
        let Some(raw) = file.proposed_content.clone() else {
            remaining_conflicts += 1;
            continue;
        };

        let lines: Vec<&str> = raw.lines().collect();
        let mut out_lines: Vec<String> = Vec::with_capacity(lines.len());
        let mut i = 0usize;
        let mut idx = 0usize;
        let mut all_resolved = true;

        while i < lines.len() {
            if lines[i].starts_with("<<<<<<<") {
                let hunk_id = format!("{}::hunk-{idx}", file.relative_path);
                i += 1;
                let mut ours = Vec::new();
                let mut theirs = Vec::new();
                let mut in_theirs = false;
                while i < lines.len() && !lines[i].starts_with(">>>>>>>") {
                    if lines[i].starts_with("=======") {
                        in_theirs = true;
                    } else if !in_theirs {
                        ours.push(lines[i].to_string());
                    } else {
                        theirs.push(lines[i].to_string());
                    }
                    i += 1;
                }
                match choices.get(&hunk_id) {
                    Some(HunkChoice::KeepOurs) => out_lines.extend(ours),
                    Some(HunkChoice::TakeTheirs) => out_lines.extend(theirs),
                    Some(HunkChoice::KeepBoth) => {
                        out_lines.extend(ours);
                        out_lines.extend(theirs);
                    }
                    None => {
                        all_resolved = false;
                        out_lines.push("<<<<<<< ours".to_string());
                        out_lines.extend(ours);
                        out_lines.push("=======".to_string());
                        out_lines.extend(theirs);
                        out_lines.push(">>>>>>> theirs".to_string());
                    }
                }
                idx += 1;
            } else {
                out_lines.push(lines[i].to_string());
            }
            i += 1;
        }

        let mut final_text = out_lines.join("\n");
        if raw.ends_with('\n') && !final_text.ends_with('\n') {
            final_text.push('\n');
        }

        if all_resolved {
            file.status = FilePlanStatus::CleanMerge;
            file.proposed_content = Some(final_text);
            file.warning = None;
            file.conflict_hunks.clear();
        } else {
            file.proposed_content = Some(final_text);
            remaining_conflicts += 1;
        }
    }

    resolved.conflict_count = remaining_conflicts;
    resolved
}

/// Phase 2: Transactional Applier with TOCTOU hash check, pre-rollback CAS backup, and atomic writes.
pub fn apply_rollback_plan(cas: &CasStore, plan: &RollbackPlan) -> Result<RollbackTransaction> {
    if plan.conflict_count > 0 {
        return Err(TraceReelError::UnresolvedConflicts {
            count: plan.conflict_count,
        });
    }

    let root = PathBuf::from(&plan.workspace_root);

    // Step 1: Verify live file hashes match the Dry-Run plan (blocks TOCTOU concurrent edits).
    let mut backups = Vec::with_capacity(plan.files.len());
    for item in &plan.files {
        let abs = root.join(&item.relative_path);
        let live_bytes = if abs.exists() {
            Some(fs::read(&abs)?)
        } else {
            None
        };
        let live_hash = live_bytes
            .as_ref()
            .map(|b| blake3::hash(b).to_hex().to_string());

        if live_hash != item.expected_current_hash {
            return Err(TraceReelError::ConcurrentModification {
                path: abs,
                expected: item
                    .expected_current_hash
                    .clone()
                    .unwrap_or_else(|| "<absent>".to_string()),
                actual: live_hash.unwrap_or_else(|| "<absent>".to_string()),
            });
        }

        // Persist pre-rollback content into CAS so Undo-of-Undo is always lossless.
        let pre_hash = match live_bytes {
            Some(bytes) => Some(cas.put_bytes(&bytes)?.hash),
            None => None,
        };
        backups.push(RollbackBackupEntry {
            relative_path: item.relative_path.clone(),
            pre_rollback_hash: pre_hash,
        });
    }

    // Step 2: Persist Pending transaction record before mutating workspace.
    let mut tx = RollbackTransaction {
        tx_id: Uuid::new_v4().to_string(),
        step_id: plan.step_id.clone(),
        workspace_root: plan.workspace_root.clone(),
        created_at_ms: chrono::Utc::now().timestamp_millis(),
        state: TransactionState::Pending,
        backups,
    };
    save_transaction(cas, &tx)?;

    // Step 3: Apply mutations atomically; compensate from backup on any failure.
    for item in &plan.files {
        let abs = root.join(&item.relative_path);
        let op_res = match item.status {
            FilePlanStatus::NoOp => Ok(()),
            FilePlanStatus::CleanDelete => {
                if abs.exists() {
                    fs::remove_file(&abs)
                } else {
                    Ok(())
                }
            }
            FilePlanStatus::CleanMerge | FilePlanStatus::CleanRecreate => {
                let content = item.proposed_content.as_deref().unwrap_or_default();
                atomic_write_file(&abs, content.as_bytes())
            }
            FilePlanStatus::Conflict => unreachable!("checked conflict_count == 0"),
        };

        if let Err(err) = op_res {
            let _ = restore_backups(cas, &root, &tx.backups);
            tx.state = TransactionState::Failed;
            let _ = save_transaction(cas, &tx);
            return Err(err.into());
        }
    }

    tx.state = TransactionState::Committed;
    save_transaction(cas, &tx)?;
    Ok(tx)
}

/// One-click Undo-of-Undo: restores the exact workspace state captured before `tx_id`.
pub fn undo_rollback(cas: &CasStore, tx_id: &str) -> Result<RollbackTransaction> {
    let tx_path = cas
        .root()
        .join("transactions")
        .join(format!("{tx_id}.json"));
    if !tx_path.exists() {
        return Err(TraceReelError::TransactionNotFound {
            tx_id: tx_id.to_string(),
        });
    }
    let mut tx: RollbackTransaction = serde_json::from_slice(&fs::read(&tx_path)?)?;
    let root = PathBuf::from(&tx.workspace_root);
    restore_backups(cas, &root, &tx.backups)?;
    tx.state = TransactionState::RolledBack;
    save_transaction(cas, &tx)?;
    Ok(tx)
}

fn restore_backups(cas: &CasStore, root: &Path, backups: &[RollbackBackupEntry]) -> Result<()> {
    for b in backups {
        let abs = root.join(&b.relative_path);
        match &b.pre_rollback_hash {
            Some(hash) => {
                let data = cas.get_bytes(hash)?;
                atomic_write_file(&abs, &data)?;
            }
            None => {
                if abs.exists() {
                    fs::remove_file(&abs)?;
                }
            }
        }
    }
    Ok(())
}

fn save_transaction(cas: &CasStore, tx: &RollbackTransaction) -> Result<()> {
    let tx_path = cas
        .root()
        .join("transactions")
        .join(format!("{}.json", tx.tx_id));
    atomic_write_file(&tx_path, &serde_json::to_vec_pretty(tx)?)?;
    Ok(())
}

fn atomic_write_file(target: &Path, bytes: &[u8]) -> std::io::Result<()> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)?;
    }
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let tmp = parent.join(format!(".tracereel-tmp-{}", Uuid::new_v4()));
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    // On Windows, fs::rename fails if target exists; remove-then-rename or replace safely.
    #[cfg(windows)]
    {
        if target.exists() {
            let backup = parent.join(format!(".tracereel-old-{}", Uuid::new_v4()));
            fs::rename(target, &backup)?;
            match fs::rename(&tmp, target) {
                Ok(()) => {
                    let _ = fs::remove_file(&backup);
                    Ok(())
                }
                Err(e) => {
                    let _ = fs::rename(&backup, target);
                    let _ = fs::remove_file(&tmp);
                    Err(e)
                }
            }
        } else {
            fs::rename(&tmp, target)
        }
    }
    #[cfg(not(windows))]
    {
        fs::rename(&tmp, target)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn selective_undo_reverts_step_7_while_keeping_steps_8_to_12_and_supports_undo_of_undo() {
        let dir = TempDir::new().unwrap();
        let ws = dir.path().join("repo");
        fs::create_dir_all(&ws).unwrap();
        let cas = CasStore::open(dir.path().join(".tracereel")).unwrap();

        let state_before_s7 = "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n";
        let state_after_s7 =
            "line 1\nBAD REFACTOR STEP 7\nline 3\nline 4\nline 5\nline 6\nline 7\nline 8\n";
        let state_after_s12 =
            "line 1\nBAD REFACTOR STEP 7\nline 3\nline 4\nline 5\nline 6\nGOOD FEATURE STEP 12\nline 8\n";

        fs::write(ws.join("app.ts"), state_after_s12).unwrap();

        let plan = plan_selective_undo(
            &ws,
            "step-7",
            &[StepFileChange {
                relative_path: "app.ts".to_string(),
                before_step_content: Some(state_before_s7.to_string()),
                after_step_content: Some(state_after_s7.to_string()),
            }],
        )
        .unwrap();

        assert_eq!(plan.conflict_count, 0);
        assert_eq!(plan.files[0].status, FilePlanStatus::CleanMerge);

        let tx = apply_rollback_plan(&cas, &plan).unwrap();
        assert_eq!(tx.state, TransactionState::Committed);

        let after_undo = fs::read_to_string(ws.join("app.ts")).unwrap();
        assert_eq!(
            after_undo,
            "line 1\nline 2\nline 3\nline 4\nline 5\nline 6\nGOOD FEATURE STEP 12\nline 8\n"
        );

        // One-click Undo-of-Undo restores state_after_s12 losslessly!
        let undone_tx = undo_rollback(&cas, &tx.tx_id).unwrap();
        assert_eq!(undone_tx.state, TransactionState::RolledBack);
        assert_eq!(fs::read_to_string(ws.join("app.ts")).unwrap(), state_after_s12);
    }

    #[test]
    fn selective_undo_detects_overlapping_conflict_and_blocks_apply() {
        let dir = TempDir::new().unwrap();
        let ws = dir.path().join("repo");
        fs::create_dir_all(&ws).unwrap();
        let cas = CasStore::open(dir.path().join(".tracereel")).unwrap();

        let a = "alpha\nbeta\ngamma\n";
        let b = "alpha\nbeta_step7\ngamma\n";
        let c = "alpha\nbeta_step12_override\ngamma\n";
        fs::write(ws.join("f.txt"), c).unwrap();

        let plan = plan_selective_undo(
            &ws,
            "step-7",
            &[StepFileChange {
                relative_path: "f.txt".to_string(),
                before_step_content: Some(a.to_string()),
                after_step_content: Some(b.to_string()),
            }],
        )
        .unwrap();

        assert_eq!(plan.conflict_count, 1);
        assert_eq!(plan.files[0].status, FilePlanStatus::Conflict);
        assert_eq!(plan.files[0].conflict_hunks.len(), 1);
        assert!(matches!(
            apply_rollback_plan(&cas, &plan),
            Err(TraceReelError::UnresolvedConflicts { count: 1 })
        ));

        // Interactive per-hunk resolution: choose TakeTheirs (revert to before Step 7)
        let mut choices = HashMap::new();
        choices.insert(
            plan.files[0].conflict_hunks[0].hunk_id.clone(),
            HunkChoice::TakeTheirs,
        );
        let resolved = resolve_plan_conflicts(&plan, &choices);
        assert_eq!(resolved.conflict_count, 0);
        assert_eq!(resolved.files[0].status, FilePlanStatus::CleanMerge);

        let tx = apply_rollback_plan(&cas, &resolved).unwrap();
        assert_eq!(fs::read_to_string(ws.join("f.txt")).unwrap(), a);
        undo_rollback(&cas, &tx.tx_id).unwrap();
        assert_eq!(fs::read_to_string(ws.join("f.txt")).unwrap(), c);
    }

    #[test]
    fn apply_aborts_on_toctou_concurrent_human_edit() {
        let dir = TempDir::new().unwrap();
        let ws = dir.path().join("repo");
        fs::create_dir_all(&ws).unwrap();
        let cas = CasStore::open(dir.path().join(".tracereel")).unwrap();

        let a = "l1\nl2\nl3\nl4\nl5\n";
        let b = "l1\nl2_s7\nl3\nl4\nl5\n";
        let c = "l1\nl2_s7\nl3\nl4\nl5_s9\n";
        fs::write(ws.join("main.rs"), c).unwrap();

        let plan = plan_selective_undo(
            &ws,
            "step-7",
            &[StepFileChange {
                relative_path: "main.rs".to_string(),
                before_step_content: Some(a.to_string()),
                after_step_content: Some(b.to_string()),
            }],
        )
        .unwrap();

        // Human edits file between dry-run and apply!
        fs::write(ws.join("main.rs"), "HUMAN EDIT WHILE MODAL OPEN\n").unwrap();

        assert!(matches!(
            apply_rollback_plan(&cas, &plan),
            Err(TraceReelError::ConcurrentModification { .. })
        ));
        assert_eq!(
            fs::read_to_string(ws.join("main.rs")).unwrap(),
            "HUMAN EDIT WHILE MODAL OPEN\n"
        );
    }
}
