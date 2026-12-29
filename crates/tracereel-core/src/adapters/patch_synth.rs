use crate::model::{
    AttributionConfidence, EventKind, FileChangeKind, TraceEvent, extract_paths_from_json,
};
use serde_json::Value;

/// Synthesize a real `FileDelta` event (with unified diff!) directly from structured
/// historical tool-call arguments across Codex, Claude Code, OpenCode, and Antigravity.
///
/// Supported tool argument patterns:
/// 1. `apply_patch` (Codex / OpenCode patch format: `*** Update File: ...` / `*** Add File: ...`)
/// 2. `Edit` / `edit_file` / `replace_file_content` (`old_string`/`new_string`, `Target`/`Replacement`, `TargetContent`/`ReplacementContent`)
/// 3. `MultiEdit` / `multi_replace_file_content` (`edits` / `Edits` / `ReplacementChunks` arrays)
/// 4. `Write` / `write_file` / `write_to_file` (`content` / `Content` / `CodeContent`)
pub fn synthesize_file_deltas_from_tool(
    base_event_id: &str,
    ts_ms: Option<i64>,
    turn_id: Option<String>,
    call_id: Option<String>,
    tool_name: &str,
    raw_args: &str,
    parsed_args: Option<&Value>,
) -> Vec<TraceEvent> {
    let lower_name = tool_name.to_ascii_lowercase();

    // 1. Codex / OpenCode `apply_patch` raw patch syntax
    if lower_name.contains("apply_patch") || raw_args.contains("*** Begin Patch") {
        let patch_text = parsed_args
            .and_then(|v| {
                v.get("patch")
                    .or_else(|| v.get("input"))
                    .or_else(|| v.get("patchText"))
                    .and_then(Value::as_str)
            })
            .unwrap_or(raw_args);
        let parsed = parse_apply_patch_deltas(patch_text);
        if !parsed.is_empty() {
            return parsed
                .into_iter()
                .enumerate()
                .map(|(idx, (path, change_kind, diff))| TraceEvent {
                    id: format!("{base_event_id}-synth-{idx}"),
                    seq: 0,
                    timestamp_ms: ts_ms,
                    turn_id: turn_id.clone(),
                    parent_event_id: Some(base_event_id.to_string()),
                    call_id: call_id.clone(),
                    confidence: AttributionConfidence::High,
                    kind: EventKind::FileDelta {
                        path,
                        change_kind,
                        before_hash: None,
                        after_hash: None,
                        unified_diff: Some(diff),
                    },
                })
                .collect();
        }
    }

    let owned_val;
    let val = match parsed_args {
        Some(v) => v,
        None => match serde_json::from_str::<Value>(raw_args) {
            Ok(v) => {
                owned_val = v;
                &owned_val
            }
            Err(_) => return Vec::new(),
        },
    };

    let target_paths = extract_paths_from_json(val);
    let primary_path = target_paths.first().cloned();

    // 2. Single-replace Edit tools (Claude `Edit`, Antigravity `edit_file`/`replace_file_content`, OpenCode `edit`)
    let is_edit_tool = matches!(
        lower_name.as_str(),
        "edit"
            | "edit_file"
            | "replace_file_content"
            | "str_replace"
            | "str_replace_editor"
            | "file_edit"
    ) || lower_name.contains("edit")
        || lower_name.contains("replace");

    if is_edit_tool {
        // Multi-edit array (`Edits`, `edits`, `ReplacementChunks`)
        if let Some(arr) = val
            .get("Edits")
            .or_else(|| val.get("edits"))
            .or_else(|| val.get("ReplacementChunks"))
            .and_then(Value::as_array)
        {
            if let Some(path) = primary_path.clone() {
                let mut combined_diff = String::new();
                for chunk in arr {
                    let old_s = first_str(
                        chunk,
                        &["Target", "old_string", "oldString", "TargetContent", "old_str"],
                    );
                    let new_s = first_str(
                        chunk,
                        &[
                            "Replacement",
                            "new_string",
                            "newString",
                            "ReplacementContent",
                            "new_str",
                        ],
                    );
                    if let (Some(o), Some(n)) = (old_s, new_s) {
                        if !combined_diff.is_empty() {
                            combined_diff.push('\n');
                        }
                        combined_diff.push_str(&diffy::create_patch(o, n).to_string());
                    }
                }
                if !combined_diff.is_empty() {
                    return vec![TraceEvent {
                        id: format!("{base_event_id}-synth-0"),
                        seq: 0,
                        timestamp_ms: ts_ms,
                        turn_id,
                        parent_event_id: Some(base_event_id.to_string()),
                        call_id,
                        confidence: AttributionConfidence::High,
                        kind: EventKind::FileDelta {
                            path,
                            change_kind: FileChangeKind::Modified,
                            before_hash: None,
                            after_hash: None,
                            unified_diff: Some(combined_diff),
                        },
                    }];
                }
            }
        }

        // Single old -> new replacement
        let old_s = first_str(
            val,
            &["Target", "old_string", "oldString", "TargetContent", "old_str"],
        );
        let new_s = first_str(
            val,
            &[
                "Replacement",
                "new_string",
                "newString",
                "ReplacementContent",
                "new_str",
            ],
        );
        if let (Some(path), Some(o), Some(n)) = (primary_path.clone(), old_s, new_s) {
            let patch = diffy::create_patch(o, n).to_string();
            return vec![TraceEvent {
                id: format!("{base_event_id}-synth-0"),
                seq: 0,
                timestamp_ms: ts_ms,
                turn_id,
                parent_event_id: Some(base_event_id.to_string()),
                call_id,
                confidence: AttributionConfidence::High,
                kind: EventKind::FileDelta {
                    path,
                    change_kind: FileChangeKind::Modified,
                    before_hash: None,
                    after_hash: None,
                    unified_diff: Some(patch),
                },
            }];
        }
    }

    // 3. File creation / full write tools (Claude `Write`, Antigravity `write_file`/`write_to_file`, OpenCode `write`)
    let is_write_tool = matches!(
        lower_name.as_str(),
        "write" | "write_file" | "write_to_file" | "create_file"
    );
    if is_write_tool {
        let content = first_str(val, &["Content", "content", "CodeContent", "text"]);
        if let (Some(path), Some(body)) = (primary_path, content) {
            // Cap synthesized diff at 250 lines to stay lightweight on massive generated files
            let snippet: String = body.lines().take(250).collect::<Vec<_>>().join("\n");
            let patch = diffy::create_patch("", &snippet).to_string();
            return vec![TraceEvent {
                id: format!("{base_event_id}-synth-0"),
                seq: 0,
                timestamp_ms: ts_ms,
                turn_id,
                parent_event_id: Some(base_event_id.to_string()),
                call_id,
                confidence: AttributionConfidence::High,
                kind: EventKind::FileDelta {
                    path,
                    change_kind: FileChangeKind::Created,
                    before_hash: None,
                    after_hash: None,
                    unified_diff: Some(patch),
                },
            }];
        }
    }

    Vec::new()
}

fn first_str<'a>(val: &'a Value, keys: &[&str]) -> Option<&'a str> {
    for k in keys {
        if let Some(s) = val.get(*k).and_then(Value::as_str) {
            return Some(s);
        }
    }
    None
}

/// Parse Codex / OpenCode `apply_patch` envelopes into per-file `(path, FileChangeKind, unified_diff)`.
fn parse_apply_patch_deltas(patch_text: &str) -> Vec<(String, FileChangeKind, String)> {
    let mut out: Vec<(String, FileChangeKind, String)> = Vec::new();
    let mut current: Option<(String, FileChangeKind, Vec<String>)> = None;

    for raw_line in patch_text.lines() {
        let line = raw_line.trim_end_matches('\r');
        if let Some(path) = line.strip_prefix("*** Update File: ") {
            if let Some((p, k, lines)) = current.take() {
                out.push((p, k, lines.join("\n")));
            }
            current = Some((path.trim().to_string(), FileChangeKind::Modified, Vec::new()));
        } else if let Some(path) = line.strip_prefix("*** Add File: ") {
            if let Some((p, k, lines)) = current.take() {
                out.push((p, k, lines.join("\n")));
            }
            current = Some((path.trim().to_string(), FileChangeKind::Created, Vec::new()));
        } else if let Some(path) = line.strip_prefix("*** Delete File: ") {
            if let Some((p, k, lines)) = current.take() {
                out.push((p, k, lines.join("\n")));
            }
            current = Some((path.trim().to_string(), FileChangeKind::Deleted, Vec::new()));
        } else if line.starts_with("*** End Patch") || line.starts_with("*** Begin Patch") {
            continue;
        } else if let Some((_, _, ref mut lines)) = current {
            lines.push(line.to_string());
        }
    }

    if let Some((p, k, lines)) = current {
        out.push((p, k, lines.join("\n")));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthesizes_diff_from_apply_patch_and_edit_tools() {
        let patch = "*** Begin Patch\n*** Update File: src/app.rs\n@@ -1,2 +1,2 @@\n-let x = 1;\n+let x = 2;\n*** Add File: src/new.rs\n+pub fn hi() {}\n*** End Patch";
        let evs = synthesize_file_deltas_from_tool(
            "call-1",
            Some(1000),
            None,
            Some("c1".into()),
            "apply_patch",
            patch,
            None,
        );
        assert_eq!(evs.len(), 2);
        match &evs[0].kind {
            EventKind::FileDelta {
                path,
                change_kind,
                unified_diff,
                ..
            } => {
                assert_eq!(path, "src/app.rs");
                assert_eq!(*change_kind, FileChangeKind::Modified);
                assert!(unified_diff.as_deref().unwrap().contains("+let x = 2;"));
            }
            _ => panic!("expected FileDelta"),
        }

        let edit_json = serde_json::json!({
            "file_path": "src/main.ts",
            "old_string": "const a = 1;\n",
            "new_string": "const a = 42;\n"
        });
        let evs2 = synthesize_file_deltas_from_tool(
            "call-2",
            Some(2000),
            None,
            Some("c2".into()),
            "Edit",
            "",
            Some(&edit_json),
        );
        assert_eq!(evs2.len(), 1);
        match &evs2[0].kind {
            EventKind::FileDelta {
                path, unified_diff, ..
            } => {
                assert_eq!(path, "src/main.ts");
                assert!(unified_diff.as_deref().unwrap().contains("+const a = 42;"));
            }
            _ => panic!("expected FileDelta"),
        }
    }
}
