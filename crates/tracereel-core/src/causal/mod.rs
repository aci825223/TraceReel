use crate::model::{AttributionConfidence, EventKind, TraceEvent, TraceSession};
use crate::snapshot::CasStore;
use crate::storage::CapturedFileRevision;
use crate::watcher::compute_revision_diff;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CausalEdge {
    pub from_event_id: String,
    pub to_event_id: String,
    pub relation: CausalRelation,
    pub confidence: AttributionConfidence,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CausalRelation {
    PromptTriggeredTool,
    ToolProducedResult,
    ToolModifiedFile,
    ErrorTriggeredRetry,
    TurnContinuation,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CausalGraph {
    pub session_id: String,
    pub node_count: usize,
    pub edges: Vec<CausalEdge>,
    pub touched_files: Vec<String>,
    pub error_count: usize,
    pub tool_call_count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FusionSummary {
    pub fused_count: usize,
    pub high_confidence: usize,
    pub medium_confidence: usize,
    pub low_confidence: usize,
}

/// Fuse live-captured CAS `CapturedFileRevision` entries into an Agent's `TraceSession` timeline
/// using graded temporal + path causal attribution.
///
/// - **High**: Matches a `ToolCall` / `CommandExecution` within `[-15s, +3s]` whose arguments or
///   target paths explicitly reference the modified file.
/// - **Medium**: Falls inside the active window `[-15s, +3s]` of a `ToolCall` / `CommandExecution`
///   in the same workspace, without explicit path reference (e.g. build script / codegen).
/// - **Low**: Outside any agent tool window (likely concurrent human hand-edit); preserved honestly
///   as an unattributed/low-confidence `FileDelta` rather than hallucinating a link.
pub fn fuse_live_revisions_into_session(
    session: &mut TraceSession,
    cas: &CasStore,
    revisions: &[CapturedFileRevision],
) -> FusionSummary {
    let mut summary = FusionSummary::default();
    if revisions.is_empty() {
        return summary;
    }

    // Determine session temporal bounds (if available)
    let session_start = session
        .summary
        .started_at_ms
        .or_else(|| session.events.iter().filter_map(|e| e.timestamp_ms).min());
    let session_end = session
        .summary
        .updated_at_ms
        .or_else(|| session.events.iter().filter_map(|e| e.timestamp_ms).max());

    // Collect existing FileDeltas for deduplication (avoid duplicating T3 Code native file_change)
    let existing_deltas: Vec<(String, Option<i64>)> = session
        .events
        .iter()
        .filter_map(|ev| match &ev.kind {
            EventKind::FileDelta { path, .. } => Some((normalize_path(path), ev.timestamp_ms)),
            _ => None,
        })
        .collect();

    // Collect candidate tool/command events for causal matching
    struct ToolCandidate {
        id: String,
        call_id: Option<String>,
        ts_ms: i64,
        paths: Vec<String>,
        search_blob: String,
    }

    let candidates: Vec<ToolCandidate> = session
        .events
        .iter()
        .filter_map(|ev| {
            let ts_ms = ev.timestamp_ms?;
            match &ev.kind {
                EventKind::ToolCall {
                    target_paths,
                    arguments_preview,
                    ..
                } => Some(ToolCandidate {
                    id: ev.id.clone(),
                    call_id: ev.call_id.clone(),
                    ts_ms,
                    paths: target_paths.iter().map(|p| normalize_path(p)).collect(),
                    search_blob: arguments_preview.to_ascii_lowercase(),
                }),
                EventKind::CommandExecution { command, .. } => Some(ToolCandidate {
                    id: ev.id.clone(),
                    call_id: ev.call_id.clone(),
                    ts_ms,
                    paths: Vec::new(),
                    search_blob: command.to_ascii_lowercase(),
                }),
                _ => None,
            }
        })
        .collect();

    let mut injected: Vec<TraceEvent> = Vec::new();

    for rev in revisions {
        // Temporal window filter: allow 10s before start up to 60s after latest session event
        if let (Some(s_start), Some(s_end)) = (session_start, session_end) {
            if rev.timestamp_ms < s_start - 10_000 || rev.timestamp_ms > s_end + 60_000 {
                continue;
            }
        }

        let norm_rel = normalize_path(&rev.relative_path);
        let file_basename = norm_rel
            .rsplit('/')
            .next()
            .unwrap_or(&norm_rel)
            .to_ascii_lowercase();
        let norm_rel_lower = norm_rel.to_ascii_lowercase();

        // Skip if an existing native FileDelta already covers this file within 3 seconds
        let is_dup = existing_deltas.iter().any(|(p, ts)| {
            let same_file = p.eq_ignore_ascii_case(&norm_rel)
                || p.to_ascii_lowercase().ends_with(&format!("/{norm_rel_lower}"));
            let close_time = ts
                .map(|t| (t - rev.timestamp_ms).abs() <= 3_000)
                .unwrap_or(false);
            same_file && close_time
        });
        if is_dup {
            continue;
        }

        // Find best matching tool/command in [-15_000ms, +3_000ms]
        let mut best_high: Option<(&ToolCandidate, i64)> = None;
        let mut best_med: Option<(&ToolCandidate, i64)> = None;

        for cand in &candidates {
            let delta_ms = rev.timestamp_ms - cand.ts_ms;
            if delta_ms < -3_000 || delta_ms > 15_000 {
                continue;
            }
            let dist = delta_ms.abs();
            let path_matches = cand.paths.iter().any(|cp| {
                let cpl = cp.to_ascii_lowercase();
                cpl == norm_rel_lower
                    || cpl.ends_with(&format!("/{norm_rel_lower}"))
                    || (!file_basename.is_empty() && cpl.ends_with(&format!("/{file_basename}")))
            }) || (!file_basename.is_empty() && cand.search_blob.contains(&file_basename));

            if path_matches {
                if best_high.map(|(_, d)| dist < d).unwrap_or(true) {
                    best_high = Some((cand, dist));
                }
            } else if best_med.map(|(_, d)| dist < d).unwrap_or(true) {
                best_med = Some((cand, dist));
            }
        }

        let (confidence, parent_event_id, call_id) = if let Some((cand, _)) = best_high {
            summary.high_confidence += 1;
            (
                AttributionConfidence::High,
                Some(cand.id.clone()),
                cand.call_id.clone(),
            )
        } else if let Some((cand, _)) = best_med {
            summary.medium_confidence += 1;
            (AttributionConfidence::Medium, Some(cand.id.clone()), None)
        } else {
            summary.low_confidence += 1;
            (AttributionConfidence::Low, None, None)
        };

        let unified_diff = compute_revision_diff(cas, rev);

        injected.push(TraceEvent {
            id: format!("cas-rev:{}", rev.rev_id),
            seq: 0,
            timestamp_ms: Some(rev.timestamp_ms),
            turn_id: None,
            parent_event_id,
            call_id,
            confidence,
            kind: EventKind::FileDelta {
                path: rev.relative_path.clone(),
                change_kind: rev.change_kind,
                before_hash: rev.before_hash.clone(),
                after_hash: rev.after_hash.clone(),
                unified_diff,
            },
        });
        summary.fused_count += 1;
    }

    if injected.is_empty() {
        return summary;
    }

    // Merge chronologically while preserving relative order for equal/missing timestamps
    let mut combined: Vec<(i64, usize, TraceEvent)> = Vec::with_capacity(
        session.events.len() + injected.len(),
    );
    let mut running_ts = session_start.unwrap_or(0);
    for (idx, ev) in session.events.drain(..).enumerate() {
        if let Some(t) = ev.timestamp_ms {
            running_ts = t;
        }
        combined.push((ev.timestamp_ms.unwrap_or(running_ts), idx, ev));
    }
    let offset = combined.len();
    for (idx, ev) in injected.into_iter().enumerate() {
        combined.push((ev.timestamp_ms.unwrap_or(running_ts), offset + idx, ev));
    }

    combined.sort_by_key(|(ts, ord, _)| (*ts, *ord));
    session.events = combined
        .into_iter()
        .enumerate()
        .map(|(i, (_, _, mut ev))| {
            ev.seq = (i + 1) as u64;
            ev
        })
        .collect();
    session.summary.event_count_hint = Some(session.events.len());

    summary
}

/// Build an explainable causal DAG from a normalized TraceSession.
/// Explicitly preserves confidence grading instead of fabricating links.
pub fn build_causal_graph(session: &TraceSession) -> CausalGraph {
    let mut edges = Vec::new();
    let mut call_id_to_event: HashMap<String, String> = HashMap::new();
    let mut path_to_last_tool: HashMap<String, (String, Option<i64>)> = HashMap::new();
    let mut touched_files: Vec<String> = Vec::new();

    let mut active_prompt_id: Option<String> = None;
    let mut last_error_id: Option<String> = None;
    let mut error_count = 0usize;
    let mut tool_call_count = 0usize;

    for ev in &session.events {
        match &ev.kind {
            EventKind::UserPrompt { .. } => {
                active_prompt_id = Some(ev.id.clone());
                last_error_id = None;
            }
            EventKind::ToolCall { target_paths, .. } => {
                tool_call_count += 1;
                if let Some(cid) = &ev.call_id {
                    call_id_to_event.insert(cid.clone(), ev.id.clone());
                }
                for p in target_paths {
                    let norm = normalize_path(p);
                    path_to_last_tool.insert(norm, (ev.id.clone(), ev.timestamp_ms));
                }
                if let Some(err_id) = last_error_id.take() {
                    edges.push(CausalEdge {
                        from_event_id: err_id,
                        to_event_id: ev.id.clone(),
                        relation: CausalRelation::ErrorTriggeredRetry,
                        confidence: AttributionConfidence::Medium,
                    });
                } else if let Some(prompt_id) = &active_prompt_id {
                    edges.push(CausalEdge {
                        from_event_id: prompt_id.clone(),
                        to_event_id: ev.id.clone(),
                        relation: CausalRelation::PromptTriggeredTool,
                        confidence: AttributionConfidence::High,
                    });
                }
            }
            EventKind::ToolResult { is_error, .. } => {
                if *is_error {
                    error_count += 1;
                    last_error_id = Some(ev.id.clone());
                }
                if let Some(cid) = &ev.call_id {
                    if let Some(call_ev_id) = call_id_to_event.get(cid) {
                        edges.push(CausalEdge {
                            from_event_id: call_ev_id.clone(),
                            to_event_id: ev.id.clone(),
                            relation: CausalRelation::ToolProducedResult,
                            confidence: AttributionConfidence::High,
                        });
                    }
                }
            }
            EventKind::CommandExecution { exit_code, .. } => {
                tool_call_count += 1;
                if let Some(code) = exit_code {
                    if *code != 0 {
                        error_count += 1;
                        last_error_id = Some(ev.id.clone());
                    }
                }
                if let Some(prompt_id) = &active_prompt_id {
                    edges.push(CausalEdge {
                        from_event_id: prompt_id.clone(),
                        to_event_id: ev.id.clone(),
                        relation: CausalRelation::PromptTriggeredTool,
                        confidence: AttributionConfidence::High,
                    });
                }
            }
            EventKind::FileDelta { path, .. } => {
                let norm = normalize_path(path);
                if !touched_files.iter().any(|f| f == &norm) {
                    touched_files.push(norm.clone());
                }
                if let Some(cid) = &ev.call_id {
                    if let Some(call_ev_id) = call_id_to_event.get(cid) {
                        edges.push(CausalEdge {
                            from_event_id: call_ev_id.clone(),
                            to_event_id: ev.id.clone(),
                            relation: CausalRelation::ToolModifiedFile,
                            confidence: AttributionConfidence::High,
                        });
                        continue;
                    }
                }
                // Respect explicit parent_event_id populated by live CAS fusion
                if let Some(parent_id) = &ev.parent_event_id {
                    edges.push(CausalEdge {
                        from_event_id: parent_id.clone(),
                        to_event_id: ev.id.clone(),
                        relation: CausalRelation::ToolModifiedFile,
                        confidence: ev.confidence,
                    });
                    continue;
                }
                if let Some((tool_ev_id, tool_ts)) = path_to_last_tool.get(&norm) {
                    let close_in_time = match (tool_ts, ev.timestamp_ms) {
                        (Some(t1), Some(t2)) => (t2 - t1).abs() <= 15_000,
                        _ => false,
                    };
                    edges.push(CausalEdge {
                        from_event_id: tool_ev_id.clone(),
                        to_event_id: ev.id.clone(),
                        relation: CausalRelation::ToolModifiedFile,
                        confidence: if close_in_time {
                            AttributionConfidence::Medium
                        } else {
                            AttributionConfidence::Low
                        },
                    });
                } else if ev.confidence != AttributionConfidence::Low {
                    if let Some(prompt_id) = &active_prompt_id {
                        edges.push(CausalEdge {
                            from_event_id: prompt_id.clone(),
                            to_event_id: ev.id.clone(),
                            relation: CausalRelation::TurnContinuation,
                            confidence: ev.confidence,
                        });
                    }
                }
            }
            EventKind::Error { .. } => {
                error_count += 1;
                last_error_id = Some(ev.id.clone());
            }
            _ => {}
        }
    }

    CausalGraph {
        session_id: session.summary.session_id.clone(),
        node_count: session.events.len(),
        edges,
        touched_files,
        error_count,
        tool_call_count,
    }
}

fn normalize_path(p: &str) -> String {
    p.replace('\\', "/")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{AgentKind, FileChangeKind, TokenUsage, TraceSessionSummary};
    use tempfile::TempDir;

    #[test]
    fn live_fusion_grades_high_medium_and_low_confidence_honestly() {
        let dir = TempDir::new().unwrap();
        let cas = CasStore::open(dir.path().join(".tracereel")).unwrap();
        let b0 = cas.put_bytes(b"fn a() {}\n").unwrap();
        let b1 = cas.put_bytes(b"fn a() { 1 }\n").unwrap();

        let mut session = TraceSession {
            summary: TraceSessionSummary {
                agent: AgentKind::Codex,
                session_id: "sess-1".to_string(),
                title: Some("Test fusion".to_string()),
                workspace_root: Some("D:\\demo".to_string()),
                model: Some("gpt-6".to_string()),
                started_at_ms: Some(1_000_000),
                updated_at_ms: Some(1_100_000),
                event_count_hint: Some(2),
                token_usage: TokenUsage::default(),
                source_locator: "mem".to_string(),
            },
            events: vec![
                TraceEvent {
                    id: "tool-edit".to_string(),
                    seq: 1,
                    timestamp_ms: Some(1_010_000),
                    turn_id: None,
                    parent_event_id: None,
                    call_id: Some("call-1".to_string()),
                    confidence: AttributionConfidence::High,
                    kind: EventKind::ToolCall {
                        tool_name: "edit_file".to_string(),
                        arguments_preview: "{\"path\":\"src/lib.rs\"}".to_string(),
                        target_paths: vec!["src/lib.rs".to_string()],
                    },
                },
                TraceEvent {
                    id: "cmd-build".to_string(),
                    seq: 2,
                    timestamp_ms: Some(1_040_000),
                    turn_id: None,
                    parent_event_id: None,
                    call_id: None,
                    confidence: AttributionConfidence::High,
                    kind: EventKind::CommandExecution {
                        command: "cargo build".to_string(),
                        exit_code: Some(0),
                        output_preview: "ok".to_string(),
                        duration_ms: Some(400),
                    },
                },
            ],
        };

        let revisions = vec![
            // High: exact path match right after edit_file
            CapturedFileRevision {
                rev_id: "r1".to_string(),
                workspace_root: "D:\\demo".to_string(),
                relative_path: "src/lib.rs".to_string(),
                change_kind: FileChangeKind::Modified,
                before_hash: Some(b0.hash.clone()),
                after_hash: Some(b1.hash.clone()),
                size_bytes: 12,
                compressed_bytes: 12,
                deduplicated: false,
                timestamp_ms: 1_011_200,
            },
            // Medium: generated file right after cargo build (no path in command)
            CapturedFileRevision {
                rev_id: "r2".to_string(),
                workspace_root: "D:\\demo".to_string(),
                relative_path: "generated/schema.json".to_string(),
                change_kind: FileChangeKind::Created,
                before_hash: None,
                after_hash: Some(b1.hash.clone()),
                size_bytes: 12,
                compressed_bytes: 12,
                deduplicated: true,
                timestamp_ms: 1_042_000,
            },
            // Low: human edit 40 seconds after any tool
            CapturedFileRevision {
                rev_id: "r3".to_string(),
                workspace_root: "D:\\demo".to_string(),
                relative_path: "notes.md".to_string(),
                change_kind: FileChangeKind::Modified,
                before_hash: Some(b0.hash),
                after_hash: Some(b1.hash),
                size_bytes: 12,
                compressed_bytes: 12,
                deduplicated: true,
                timestamp_ms: 1_090_000,
            },
        ];

        let res = fuse_live_revisions_into_session(&mut session, &cas, &revisions);
        assert_eq!(res.fused_count, 3);
        assert_eq!(res.high_confidence, 1);
        assert_eq!(res.medium_confidence, 1);
        assert_eq!(res.low_confidence, 1);

        let graph = build_causal_graph(&session);
        assert_eq!(graph.touched_files.len(), 3);
        assert!(graph.edges.iter().any(|e| e.from_event_id == "tool-edit" && e.to_event_id == "cas-rev:r1" && e.confidence == AttributionConfidence::High));
        assert!(graph.edges.iter().any(|e| e.from_event_id == "cmd-build" && e.to_event_id == "cas-rev:r2" && e.confidence == AttributionConfidence::Medium));
        assert!(!graph.edges.iter().any(|e| e.to_event_id == "cas-rev:r3"));
    }
}
