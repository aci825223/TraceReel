use crate::adapters::patch_synth::synthesize_file_deltas_from_tool;
use crate::adapters::{AgentAdapter, open_sqlite_readonly};
use crate::error::{Result, TraceReelError};
use crate::model::{
    AgentKind, AttributionConfidence, EventKind, TokenUsage, TraceEvent, TraceSession,
    TraceSessionSummary, extract_paths_from_json, truncate_preview,
};
use serde_json::Value;
use std::path::PathBuf;

#[derive(Debug, Clone)]
pub struct OpenCodeAdapter {
    db_path: PathBuf,
}

impl Default for OpenCodeAdapter {
    fn default() -> Self {
        let db_path = dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".local")
            .join("share")
            .join("opencode")
            .join("opencode.db");
        Self { db_path }
    }
}

impl OpenCodeAdapter {
    pub fn with_db_path(db_path: impl Into<PathBuf>) -> Self {
        Self {
            db_path: db_path.into(),
        }
    }
}

impl AgentAdapter for OpenCodeAdapter {
    fn agent(&self) -> AgentKind {
        AgentKind::OpenCode
    }

    fn discover_sessions(&self, limit: Option<usize>) -> Result<Vec<TraceSessionSummary>> {
        if !self.db_path.exists() {
            return Ok(Vec::new());
        }
        let conn = open_sqlite_readonly(&self.db_path)?;
        let lim = limit.unwrap_or(200) as i64;
        let mut stmt = conn.prepare(
            "SELECT id, directory, title, model, cost,
                    COALESCE(tokens_input, 0), COALESCE(tokens_output, 0),
                    COALESCE(tokens_reasoning, 0), COALESCE(tokens_cache_read, 0),
                    COALESCE(tokens_cache_write, 0),
                    time_created, time_updated,
                    (SELECT COUNT(*) FROM session_part p WHERE p.session_id = session_v2.id)
             FROM session_v2
             ORDER BY COALESCE(time_updated, time_created) DESC
             LIMIT ?1",
        )?;

        let locator = self.db_path.to_string_lossy().to_string();
        let rows = stmt.query_map([lim], |row| {
            let id: String = row.get(0)?;
            let directory: Option<String> = row.get(1)?;
            let title: Option<String> = row.get(2)?;
            let model: Option<String> = row
                .get::<_, Option<String>>(3)?
                .map(|raw| format_opencode_model(&raw));
            let cost: Option<f64> = row.get(4)?;
            let usage = TokenUsage {
                input_tokens: row.get::<_, i64>(5)?.max(0) as u64,
                output_tokens: row.get::<_, i64>(6)?.max(0) as u64,
                reasoning_tokens: row.get::<_, i64>(7)?.max(0) as u64,
                cache_read_tokens: row.get::<_, i64>(8)?.max(0) as u64,
                cache_write_tokens: row.get::<_, i64>(9)?.max(0) as u64,
                cost_usd: cost,
            };
            let started_at_ms: Option<i64> = row.get(10)?;
            let updated_at_ms: Option<i64> = row.get(11)?;
            let part_count: i64 = row.get(12)?;

            Ok(TraceSessionSummary {
                agent: AgentKind::OpenCode,
                session_id: id,
                title,
                workspace_root: directory,
                model,
                started_at_ms,
                updated_at_ms,
                event_count_hint: Some(part_count.max(0) as usize),
                token_usage: usage,
                source_locator: locator.clone(),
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
        if !self.db_path.exists() {
            return Err(TraceReelError::SessionNotFound {
                agent: self.agent().to_string(),
                session_id: session_id.to_string(),
            });
        }
        let conn = open_sqlite_readonly(&self.db_path)?;

        let summary = conn
            .query_row(
                "SELECT id, directory, title, model, cost,
                        COALESCE(tokens_input, 0), COALESCE(tokens_output, 0),
                        COALESCE(tokens_reasoning, 0), COALESCE(tokens_cache_read, 0),
                        COALESCE(tokens_cache_write, 0),
                        time_created, time_updated
                 FROM session_v2
                 WHERE id = ?1",
                [session_id],
                |row| {
                    Ok(TraceSessionSummary {
                        agent: AgentKind::OpenCode,
                        session_id: row.get(0)?,
                        workspace_root: row.get(1)?,
                        title: row.get(2)?,
                        model: row
                            .get::<_, Option<String>>(3)?
                            .map(|raw| format_opencode_model(&raw)),
                        token_usage: TokenUsage {
                            cost_usd: row.get(4)?,
                            input_tokens: row.get::<_, i64>(5)?.max(0) as u64,
                            output_tokens: row.get::<_, i64>(6)?.max(0) as u64,
                            reasoning_tokens: row.get::<_, i64>(7)?.max(0) as u64,
                            cache_read_tokens: row.get::<_, i64>(8)?.max(0) as u64,
                            cache_write_tokens: row.get::<_, i64>(9)?.max(0) as u64,
                        },
                        started_at_ms: row.get(10)?,
                        updated_at_ms: row.get(11)?,
                        event_count_hint: None,
                        source_locator: self.db_path.to_string_lossy().to_string(),
                    })
                },
            )
            .map_err(|_| TraceReelError::SessionNotFound {
                agent: self.agent().to_string(),
                session_id: session_id.to_string(),
            })?;

        let mut events = Vec::new();
        let mut seq: u64 = 0;

        // Load user prompts from session_message
        {
            let mut msg_stmt = conn.prepare(
                "SELECT id, type, time_created, data
                 FROM session_message
                 WHERE session_id = ?1
                 ORDER BY seq ASC, time_created ASC",
            )?;
            let rows = msg_stmt.query_map([session_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, Option<i64>>(2)?,
                    row.get::<_, Option<String>>(3)?,
                ))
            })?;

            for r in rows.flatten() {
                let (msg_id, msg_type, ts, raw_data) = r;
                if msg_type == "user" {
                    let text = raw_data
                        .as_deref()
                        .and_then(|d| serde_json::from_str::<Value>(d).ok())
                        .and_then(|v| {
                            v.get("text")
                                .or_else(|| v.pointer("/metadata/displayText"))
                                .and_then(Value::as_str)
                                .map(String::from)
                        })
                        .unwrap_or_default();
                    if !text.trim().is_empty() {
                        seq += 1;
                        events.push(TraceEvent {
                            id: format!("oc-msg-{msg_id}"),
                            seq,
                            timestamp_ms: ts,
                            turn_id: Some(msg_id),
                            parent_event_id: None,
                            call_id: None,
                            confidence: AttributionConfidence::High,
                            kind: EventKind::UserPrompt {
                                text_preview: truncate_preview(&text, 400),
                            },
                        });
                    }
                }
            }
        }

        // Load assistant reasoning, text, and tool parts from session_part
        {
            let mut part_stmt = conn.prepare(
                "SELECT message_id, ordinal, type, call_id, time_created, time_updated, data
                 FROM session_part
                 WHERE session_id = ?1
                 ORDER BY time_created ASC, ordinal ASC",
            )?;
            let rows = part_stmt.query_map([session_id], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, String>(2)?,
                    row.get::<_, Option<String>>(3)?,
                    row.get::<_, Option<i64>>(4)?,
                    row.get::<_, Option<i64>>(5)?,
                    row.get::<_, Option<String>>(6)?,
                ))
            })?;

            for r in rows.flatten() {
                let (msg_id, ordinal, part_type, call_id, ts_created, ts_updated, raw_data) = r;
                let parsed = raw_data
                    .as_deref()
                    .and_then(|d| serde_json::from_str::<Value>(d).ok())
                    .unwrap_or(Value::Null);

                match part_type.as_str() {
                    "reasoning" => {
                        let text = parsed
                            .get("text")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        let duration_ms = match (
                            parsed.pointer("/time/created").and_then(Value::as_i64),
                            parsed.pointer("/time/completed").and_then(Value::as_i64),
                        ) {
                            (Some(s), Some(e)) if e >= s => Some((e - s) as u64),
                            _ => None,
                        };
                        seq += 1;
                        events.push(TraceEvent {
                            id: format!("oc-part-{msg_id}-{ordinal}"),
                            seq,
                            timestamp_ms: ts_created,
                            turn_id: Some(msg_id),
                            parent_event_id: None,
                            call_id,
                            confidence: AttributionConfidence::High,
                            kind: EventKind::Reasoning {
                                summary_preview: truncate_preview(text, 300),
                                duration_ms,
                            },
                        });
                    }
                    "text" => {
                        let text = parsed
                            .get("text")
                            .and_then(Value::as_str)
                            .unwrap_or_default();
                        if !text.trim().is_empty() {
                            seq += 1;
                            events.push(TraceEvent {
                                id: format!("oc-part-{msg_id}-{ordinal}"),
                                seq,
                                timestamp_ms: ts_created,
                                turn_id: Some(msg_id),
                                parent_event_id: None,
                                call_id,
                                confidence: AttributionConfidence::High,
                                kind: EventKind::AssistantMessage {
                                    text_preview: truncate_preview(text, 400),
                                },
                            });
                        }
                    }
                    "tool" => {
                        let name = parsed
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("tool")
                            .to_string();
                        let cid = call_id.or_else(|| {
                            parsed.get("id").and_then(Value::as_str).map(String::from)
                        });
                        let input_val = parsed.pointer("/state/input").unwrap_or(&Value::Null);
                        let target_paths = extract_paths_from_json(input_val);
                        let args_preview = truncate_preview(&input_val.to_string(), 300);

                        let call_ev_id = format!("oc-tool-call-{msg_id}-{ordinal}");
                        seq += 1;
                        events.push(TraceEvent {
                            id: call_ev_id.clone(),
                            seq,
                            timestamp_ms: ts_created,
                            turn_id: Some(msg_id.clone()),
                            parent_event_id: None,
                            call_id: cid.clone(),
                            confidence: AttributionConfidence::High,
                            kind: EventKind::ToolCall {
                                tool_name: name.clone(),
                                arguments_preview: args_preview,
                                target_paths,
                            },
                        });
                        for mut delta_ev in synthesize_file_deltas_from_tool(
                            &call_ev_id,
                            ts_created,
                            Some(msg_id.clone()),
                            cid.clone(),
                            &name,
                            "",
                            Some(input_val),
                        ) {
                            seq += 1;
                            delta_ev.seq = seq;
                            events.push(delta_ev);
                        }

                        let status = parsed
                            .pointer("/state/status")
                            .and_then(Value::as_str)
                            .unwrap_or("completed")
                            .to_string();
                        let is_error = status.eq_ignore_ascii_case("error")
                            || status.eq_ignore_ascii_case("failed");
                        let duration_ms = match (
                            parsed.pointer("/time/ran").and_then(Value::as_i64),
                            parsed.pointer("/time/completed").and_then(Value::as_i64),
                        ) {
                            (Some(s), Some(e)) if e >= s => Some((e - s) as u64),
                            _ => None,
                        };
                        let output_preview = parsed
                            .pointer("/state/content")
                            .map(|c| truncate_preview(&c.to_string(), 300))
                            .unwrap_or_default();

                        seq += 1;
                        events.push(TraceEvent {
                            id: format!("oc-tool-res-{msg_id}-{ordinal}"),
                            seq,
                            timestamp_ms: ts_updated.or(ts_created),
                            turn_id: Some(msg_id),
                            parent_event_id: None,
                            call_id: cid,
                            confidence: AttributionConfidence::High,
                            kind: EventKind::ToolResult {
                                tool_name: Some(name),
                                status,
                                is_error,
                                output_preview,
                                duration_ms,
                            },
                        });
                    }
                    _ => {}
                }
            }
        }

        events.sort_by_key(|e| (e.timestamp_ms.unwrap_or(0), e.seq));
        for (i, ev) in events.iter_mut().enumerate() {
            ev.seq = (i + 1) as u64;
        }

        let mut summary = summary;
        summary.event_count_hint = Some(events.len());
        Ok(TraceSession { summary, events })
    }
}

fn format_opencode_model(raw: &str) -> String {
    if let Ok(v) = serde_json::from_str::<Value>(raw) {
        if let Some(id) = v.get("id").and_then(Value::as_str) {
            if let Some(prov) = v.get("providerID").and_then(Value::as_str) {
                return format!("{prov}/{id}");
            }
            return id.to_string();
        }
    }
    raw.to_string()
}
