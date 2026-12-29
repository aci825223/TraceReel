use crate::adapters::patch_synth::synthesize_file_deltas_from_tool;
use crate::adapters::{AgentAdapter, open_sqlite_readonly, parse_rfc3339_ms};
use crate::error::{Result, TraceReelError};
use crate::model::{
    AgentKind, AttributionConfidence, EventKind, FileChangeKind, TokenUsage, TraceEvent,
    TraceSession, TraceSessionSummary, extract_paths_from_json, truncate_preview,
};
use chrono::DateTime;
use serde_json::Value;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::PathBuf;

/// Adapter for standalone Google Antigravity (`~/.gemini/antigravity`).
/// - Fast session discovery via `conversation_summaries.db` (read-only SQLite).
/// - Full event timeline via `brain/<conversation_id>/.system_generated/logs/transcript.jsonl`.
#[derive(Debug, Clone)]
pub struct AntigravityAdapter {
    base_dir: PathBuf,
}

impl Default for AntigravityAdapter {
    fn default() -> Self {
        let base_dir = dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".gemini")
            .join("antigravity");
        Self { base_dir }
    }
}

impl AntigravityAdapter {
    pub fn with_base_dir(base_dir: impl Into<PathBuf>) -> Self {
        Self {
            base_dir: base_dir.into(),
        }
    }

    fn summaries_db(&self) -> PathBuf {
        self.base_dir.join("conversation_summaries.db")
    }

    fn transcript_path(&self, conversation_id: &str) -> PathBuf {
        self.base_dir
            .join("brain")
            .join(conversation_id)
            .join(".system_generated")
            .join("logs")
            .join("transcript.jsonl")
    }
}

impl AgentAdapter for AntigravityAdapter {
    fn agent(&self) -> AgentKind {
        AgentKind::Antigravity
    }

    fn discover_sessions(&self, limit: Option<usize>) -> Result<Vec<TraceSessionSummary>> {
        let db = self.summaries_db();
        if !db.exists() {
            return Ok(Vec::new());
        }
        let conn = open_sqlite_readonly(&db)?;
        let lim = limit.unwrap_or(200) as i64;

        let mut stmt = conn.prepare(
            "SELECT conversation_id, title, step_count, last_modified_time, workspace_uris, agent_name
             FROM conversation_summaries
             ORDER BY last_modified_time DESC
             LIMIT ?1",
        )?;

        let rows = stmt.query_map([lim], |row| {
            let id: String = row.get(0)?;
            let title: Option<String> = row.get(1)?;
            let step_count: Option<i64> = row.get(2)?;
            let modified_raw: Option<String> = row.get(3)?;
            let workspace_uris: Option<String> = row.get(4)?;
            let agent_name: Option<String> = row.get(5)?;

            let updated_at_ms = modified_raw.as_deref().and_then(parse_antigravity_ts_ms);
            let workspace_root = workspace_uris
                .as_deref()
                .and_then(decode_first_workspace_uri);
            let model = agent_name
                .filter(|s| !s.trim().is_empty())
                .or_else(|| Some("antigravity".to_string()));

            Ok(TraceSessionSummary {
                agent: AgentKind::Antigravity,
                session_id: id.clone(),
                title: title.filter(|s| !s.trim().is_empty()),
                workspace_root,
                model,
                started_at_ms: updated_at_ms,
                updated_at_ms,
                event_count_hint: step_count.map(|c| c.max(0) as usize),
                token_usage: TokenUsage::default(),
                source_locator: self.transcript_path(&id).to_string_lossy().to_string(),
            })
        })?;

        let mut out = Vec::new();
        for r in rows {
            if let Ok(s) = r {
                out.push(s);
            }
        }
        Ok(out)
    }

    fn load_session(&self, session_id: &str) -> Result<TraceSession> {
        let db = self.summaries_db();
        let mut summary = TraceSessionSummary {
            agent: AgentKind::Antigravity,
            session_id: session_id.to_string(),
            title: None,
            workspace_root: None,
            model: Some("antigravity".to_string()),
            started_at_ms: None,
            updated_at_ms: None,
            event_count_hint: None,
            token_usage: TokenUsage::default(),
            source_locator: self.transcript_path(session_id).to_string_lossy().to_string(),
        };

        if db.exists() {
            if let Ok(conn) = open_sqlite_readonly(&db) {
                let _ = conn.query_row(
                    "SELECT title, step_count, last_modified_time, workspace_uris, agent_name
                     FROM conversation_summaries
                     WHERE conversation_id = ?1",
                    [session_id],
                    |row| {
                        let title: Option<String> = row.get(0)?;
                        let step_count: Option<i64> = row.get(1)?;
                        let modified_raw: Option<String> = row.get(2)?;
                        let workspace_uris: Option<String> = row.get(3)?;
                        let agent_name: Option<String> = row.get(4)?;

                        summary.title = title.filter(|s| !s.trim().is_empty());
                        summary.event_count_hint = step_count.map(|c| c.max(0) as usize);
                        summary.updated_at_ms =
                            modified_raw.as_deref().and_then(parse_antigravity_ts_ms);
                        summary.workspace_root = workspace_uris
                            .as_deref()
                            .and_then(decode_first_workspace_uri);
                        if let Some(name) = agent_name.filter(|s| !s.trim().is_empty()) {
                            summary.model = Some(name);
                        }
                        Ok(())
                    },
                );
            }
        }

        let transcript = self.transcript_path(session_id);
        if !transcript.exists() {
            if summary.title.is_none() && summary.updated_at_ms.is_none() {
                return Err(TraceReelError::SessionNotFound {
                    agent: self.agent().to_string(),
                    session_id: session_id.to_string(),
                });
            }
            return Ok(TraceSession {
                summary,
                events: Vec::new(),
            });
        }

        let file = File::open(&transcript)?;
        let reader = BufReader::new(file);

        let mut events = Vec::new();
        let mut seq: u64 = 0;

        for line_res in reader.lines() {
            let line = match line_res {
                Ok(l) => l,
                Err(_) => continue,
            };
            if line.trim().is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                continue;
            };

            let step_idx = v.get("step_index").and_then(Value::as_u64).unwrap_or(seq);
            let ts_ms = v
                .get("created_at")
                .and_then(Value::as_str)
                .and_then(parse_antigravity_ts_ms);
            if let Some(t) = ts_ms {
                if summary.started_at_ms.is_none() {
                    summary.started_at_ms = Some(t);
                }
                summary.updated_at_ms = Some(t);
            }

            let record_type = v.get("type").and_then(Value::as_str).unwrap_or_default();

            match record_type {
                "USER_INPUT" => {
                    let text = v.get("content").and_then(Value::as_str).unwrap_or_default();
                    if summary.title.is_none() && !text.trim().is_empty() {
                        summary.title = Some(truncate_preview(text, 90));
                    }
                    if !text.trim().is_empty() {
                        seq += 1;
                        events.push(TraceEvent {
                            id: format!("agy-{step_idx}-user"),
                            seq,
                            timestamp_ms: ts_ms,
                            turn_id: Some(format!("step-{step_idx}")),
                            parent_event_id: None,
                            call_id: None,
                            confidence: AttributionConfidence::High,
                            kind: EventKind::UserPrompt {
                                text_preview: truncate_preview(text, 400),
                            },
                        });
                    }
                }
                "PLANNER_RESPONSE" => {
                    if let Some(m) = v.get("model").and_then(Value::as_str) {
                        if !m.trim().is_empty() {
                            summary.model = Some(m.to_string());
                        }
                    }

                    // Token usage
                    let input_tokens = v.get("input_tokens").and_then(Value::as_u64).unwrap_or(0);
                    let output_tokens = v.get("output_tokens").and_then(Value::as_u64).unwrap_or(0);
                    let cache_read_tokens = v
                        .get("cache_read_tokens")
                        .and_then(Value::as_u64)
                        .unwrap_or(0);
                    if input_tokens > 0 || output_tokens > 0 {
                        let usage = TokenUsage {
                            input_tokens,
                            output_tokens,
                            reasoning_tokens: 0,
                            cache_read_tokens,
                            cache_write_tokens: 0,
                            cost_usd: None,
                        };
                        summary.token_usage.add_assign(&usage);
                        seq += 1;
                        events.push(TraceEvent {
                            id: format!("agy-{step_idx}-tok"),
                            seq,
                            timestamp_ms: ts_ms,
                            turn_id: Some(format!("step-{step_idx}")),
                            parent_event_id: None,
                            call_id: None,
                            confidence: AttributionConfidence::High,
                            kind: EventKind::TokenUsage {
                                model: summary.model.clone(),
                                usage,
                            },
                        });
                    }

                    // Reasoning / Thinking
                    if let Some(thinking) = v.get("thinking").and_then(Value::as_str) {
                        if !thinking.trim().is_empty() {
                            seq += 1;
                            events.push(TraceEvent {
                                id: format!("agy-{step_idx}-think"),
                                seq,
                                timestamp_ms: ts_ms,
                                turn_id: Some(format!("step-{step_idx}")),
                                parent_event_id: None,
                                call_id: None,
                                confidence: AttributionConfidence::High,
                                kind: EventKind::Reasoning {
                                    summary_preview: truncate_preview(thinking, 300),
                                    duration_ms: None,
                                },
                            });
                        }
                    }

                    // Assistant content
                    if let Some(content) = v.get("content").and_then(Value::as_str) {
                        if !content.trim().is_empty() {
                            seq += 1;
                            events.push(TraceEvent {
                                id: format!("agy-{step_idx}-msg"),
                                seq,
                                timestamp_ms: ts_ms,
                                turn_id: Some(format!("step-{step_idx}")),
                                parent_event_id: None,
                                call_id: None,
                                confidence: AttributionConfidence::High,
                                kind: EventKind::AssistantMessage {
                                    text_preview: truncate_preview(content, 400),
                                },
                            });
                        }
                    }

                    // Tool calls
                    if let Some(calls) = v.get("tool_calls").and_then(Value::as_array) {
                        for (cidx, tc) in calls.iter().enumerate() {
                            let name = tc
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_string();
                            let args_val = tc.get("args").unwrap_or(&Value::Null);
                            let target_paths = extract_paths_from_json(args_val);
                            let call_id = format!("agy-{step_idx}-call-{cidx}");

                            seq += 1;
                            events.push(TraceEvent {
                                id: call_id.clone(),
                                seq,
                                timestamp_ms: ts_ms,
                                turn_id: Some(format!("step-{step_idx}")),
                                parent_event_id: None,
                                call_id: Some(call_id.clone()),
                                confidence: AttributionConfidence::High,
                                kind: EventKind::ToolCall {
                                    tool_name: name.clone(),
                                    arguments_preview: truncate_preview(&args_val.to_string(), 300),
                                    target_paths: target_paths.clone(),
                                },
                            });

                            let synth = synthesize_file_deltas_from_tool(
                                &call_id,
                                ts_ms,
                                Some(format!("step-{step_idx}")),
                                Some(call_id.clone()),
                                &name,
                                "",
                                Some(args_val),
                            );
                            if !synth.is_empty() {
                                for mut delta_ev in synth {
                                    seq += 1;
                                    delta_ev.seq = seq;
                                    events.push(delta_ev);
                                }
                            } else {
                                // Fallback file pulse when args only carry a path without diff body
                                let is_file_write = matches!(
                                    name.as_str(),
                                    "write_file"
                                        | "write_to_file"
                                        | "edit_file"
                                        | "replace_file_content"
                                        | "multi_replace_file_content"
                                );
                                if is_file_write {
                                    if let Some(path) = target_paths.first() {
                                        seq += 1;
                                        events.push(TraceEvent {
                                            id: format!("agy-{step_idx}-file-{cidx}"),
                                            seq,
                                            timestamp_ms: ts_ms,
                                            turn_id: Some(format!("step-{step_idx}")),
                                            parent_event_id: Some(call_id.clone()),
                                            call_id: Some(call_id),
                                            confidence: AttributionConfidence::High,
                                            kind: EventKind::FileDelta {
                                                path: path.clone(),
                                                change_kind: if name.starts_with("write") {
                                                    FileChangeKind::Created
                                                } else {
                                                    FileChangeKind::Modified
                                                },
                                                before_hash: None,
                                                after_hash: None,
                                                unified_diff: None,
                                            },
                                        });
                                    }
                                }
                            }
                        }
                    }
                }
                "ERROR_MESSAGE" => {
                    let msg = v
                        .get("error")
                        .or_else(|| v.get("content"))
                        .and_then(Value::as_str)
                        .unwrap_or("Antigravity step error")
                        .to_string();
                    seq += 1;
                    events.push(TraceEvent {
                        id: format!("agy-{step_idx}-err"),
                        seq,
                        timestamp_ms: ts_ms,
                        turn_id: Some(format!("step-{step_idx}")),
                        parent_event_id: None,
                        call_id: None,
                        confidence: AttributionConfidence::High,
                        kind: EventKind::Error {
                            message: truncate_preview(&msg, 300),
                            code: None,
                        },
                    });
                }
                "GENERIC" => {
                    let content = v.get("content").and_then(Value::as_str).unwrap_or_default();
                    if !content.trim().is_empty() {
                        let status = v
                            .get("status")
                            .and_then(Value::as_str)
                            .unwrap_or("completed");
                        let is_error = status.contains("ERROR") || status.contains("FAIL");
                        seq += 1;
                        events.push(TraceEvent {
                            id: format!("agy-{step_idx}-res"),
                            seq,
                            timestamp_ms: ts_ms,
                            turn_id: Some(format!("step-{step_idx}")),
                            parent_event_id: None,
                            call_id: None,
                            confidence: AttributionConfidence::Medium,
                            kind: EventKind::ToolResult {
                                tool_name: None,
                                status: status.to_lowercase(),
                                is_error,
                                output_preview: truncate_preview(content, 260),
                                duration_ms: None,
                            },
                        });
                    }
                }
                _ => {}
            }
        }

        summary.event_count_hint = Some(events.len());
        Ok(TraceSession { summary, events })
    }
}

fn parse_antigravity_ts_ms(raw: &str) -> Option<i64> {
    if let Some(ms) = parse_rfc3339_ms(raw) {
        return Some(ms);
    }
    // Antigravity SQLite stores timestamps like "2026-12-29 04:28:58.0778948+00:00"
    let normalized = raw.trim().replacen(' ', "T", 1);
    DateTime::parse_from_rfc3339(&normalized)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

fn decode_first_workspace_uri(raw: &str) -> Option<String> {
    let arr: Vec<String> = serde_json::from_str(raw).ok()?;
    let first = arr.first()?;
    let stripped = first
        .strip_prefix("file:///")
        .or_else(|| first.strip_prefix("file://"))
        .unwrap_or(first);
    let decoded = stripped
        .replace("%3A", ":")
        .replace("%3a", ":")
        .replace("%20", " ");
    // Normalize Windows drive letter to uppercase e.g. d:/ -> D:\
    if decoded.len() >= 2 && decoded.as_bytes()[1] == b':' {
        let mut chars = decoded.chars();
        let drive = chars.next()?.to_ascii_uppercase();
        let rest: String = chars.collect();
        return Some(format!("{drive}{}", rest.replace('/', "\\")));
    }
    Some(decoded)
}
