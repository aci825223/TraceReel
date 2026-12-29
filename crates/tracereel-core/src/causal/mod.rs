use crate::model::{AttributionConfidence, EventKind, TraceEvent, TraceSession};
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
                } else if let Some(prompt_id) = &active_prompt_id {
                    edges.push(CausalEdge {
                        from_event_id: prompt_id.clone(),
                        to_event_id: ev.id.clone(),
                        relation: CausalRelation::TurnContinuation,
                        confidence: ev.confidence,
                    });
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

#[allow(dead_code)]
fn _keep_trace_event_type(_: &TraceEvent) {}
