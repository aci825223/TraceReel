use crate::adapters::{AgentAdapter, open_sqlite_readonly, parse_rfc3339_ms};
use crate::error::{Result, TraceReelError};
use crate::model::{
    AgentKind, AttributionConfidence, EventKind, FileChangeKind, TokenUsage, TraceEvent,
    TraceSession, TraceSessionSummary, extract_paths_from_json, truncate_preview,
};
use serde_json::Value;
use std::path::PathBuf;

/// Adapter for T3 Code / Antigravity (`~/.t3/userdata/statev2.sqlite`).
/// Reads threads, runs, and native turn items (including `file_change` diffs,
/// `command_execution`, `dynamic_tool`, `subagent`, and `checkpoint`).
#[derive(Debug, Clone)]
pub struct T3CodeAdapter {
    db_path: PathBuf,
}

impl Default for T3CodeAdapter {
    fn default() -> Self {
        let db_path = dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".t3")
            .join("userdata")
            .join("statev2.sqlite");
        Self { db_path }
    }
}

impl T3CodeAdapter {
    pub fn with_db_path(db_path: impl Into<PathBuf>) -> Self {
        Self {
            db_path: db_path.into(),
        }
    }
}

impl AgentAdapter for T3CodeAdapter {
    fn agent(&self) -> AgentKind {
        AgentKind::T3Code
    }

    fn discover_sessions(&self, limit: Option<usize>) -> Result<Vec<TraceSessionSummary>> {
        if !self.db_path.exists() {
            return Ok(Vec::new());
        }
        let conn = open_sqlite_readonly(&self.db_path)?;
        let lim = limit.unwrap_or(200) as i64;

        let mut stmt = conn.prepare(
            "SELECT t.thread_id, t.title, p.workspace_root, t.default_provider,
                    t.created_at, t.updated_at,
                    (SELECT COUNT(*) FROM orchestration_v2_projection_turn_items ti WHERE ti.thread_id = t.thread_id)
             FROM orchestration_v2_projection_threads t
             LEFT JOIN projection_projects p ON p.project_id = t.project_id
             WHERE t.deleted_at IS NULL
             ORDER BY t.updated_at DESC
             LIMIT ?1",
        )?;

        let locator = self.db_path.to_string_lossy().to_string();
        let rows = stmt.query_map([lim], |row| {
            let thread_id: String = row.get(0)?;
            let title: Option<String> = row.get(1)?;
            let workspace_root: Option<String> = row.get(2)?;
            let provider: Option<String> = row.get(3)?;
            let created_at: Option<String> = row.get(4)?;
            let updated_at: Option<String> = row.get(5)?;
            let item_count: i64 = row.get(6)?;

            Ok(TraceSessionSummary {
                agent: AgentKind::T3Code,
                session_id: thread_id,
                title,
                workspace_root,
                model: provider,
                started_at_ms: created_at.as_deref().and_then(parse_rfc3339_ms),
                updated_at_ms: updated_at.as_deref().and_then(parse_rfc3339_ms),
                event_count_hint: Some(item_count.max(0) as usize),
                token_usage: TokenUsage::default(),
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
                "SELECT t.thread_id, t.title, p.workspace_root, t.default_provider,
                        t.created_at, t.updated_at
                 FROM orchestration_v2_projection_threads t
                 LEFT JOIN projection_projects p ON p.project_id = t.project_id
                 WHERE t.thread_id = ?1",
                [session_id],
                |row| {
                    let created_at: Option<String> = row.get(4)?;
                    let updated_at: Option<String> = row.get(5)?;
                    Ok(TraceSessionSummary {
                        agent: AgentKind::T3Code,
                        session_id: row.get(0)?,
                        title: row.get(1)?,
                        workspace_root: row.get(2)?,
                        model: row.get(3)?,
                        started_at_ms: created_at.as_deref().and_then(parse_rfc3339_ms),
                        updated_at_ms: updated_at.as_deref().and_then(parse_rfc3339_ms),
                        event_count_hint: None,
                        token_usage: TokenUsage::default(),
                        source_locator: self.db_path.to_string_lossy().to_string(),
                    })
                },
            )
            .map_err(|_| TraceReelError::SessionNotFound {
                agent: self.agent().to_string(),
                session_id: session_id.to_string(),
            })?;

        let mut stmt = conn.prepare(
            "SELECT ti.turn_item_id, ti.run_id, ti.parent_item_id, ti.type, ti.status,
                    ti.updated_at, ti.payload_json
             FROM orchestration_v2_projection_turn_items ti
             LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = ti.run_id
             WHERE ti.thread_id = ?1
             ORDER BY COALESCE(r.ordinal, 0) ASC, ti.ordinal ASC, ti.updated_at ASC",
        )?;

        let rows = stmt.query_map([session_id], |row| {
            Ok((
                row.get::<_, String>(0)?,
                row.get::<_, Option<String>>(1)?,
                row.get::<_, Option<String>>(2)?,
                row.get::<_, String>(3)?,
                row.get::<_, Option<String>>(4)?,
                row.get::<_, Option<String>>(5)?,
                row.get::<_, Option<String>>(6)?,
            ))
        })?;

        let mut events = Vec::new();
        let mut seq: u64 = 0;

        for r in rows.flatten() {
            let (item_id, run_id, parent_id, item_type, status, updated_at, raw_json) = r;
            let payload = raw_json
                .as_deref()
                .and_then(|s| serde_json::from_str::<Value>(s).ok())
                .unwrap_or(Value::Null);

            let started_ms = payload
                .get("startedAt")
                .and_then(Value::as_str)
                .and_then(parse_rfc3339_ms);
            let completed_ms = payload
                .get("completedAt")
                .and_then(Value::as_str)
                .and_then(parse_rfc3339_ms);
            let ts_ms = started_ms
                .or(completed_ms)
                .or_else(|| updated_at.as_deref().and_then(parse_rfc3339_ms));
            let duration_ms = match (started_ms, completed_ms) {
                (Some(s), Some(e)) if e >= s => Some((e - s) as u64),
                _ => None,
            };

            let kind = match item_type.as_str() {
                "user_message" => {
                    let text = payload
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    EventKind::UserPrompt {
                        text_preview: truncate_preview(text, 400),
                    }
                }
                "assistant_message" => {
                    let text = payload
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    EventKind::AssistantMessage {
                        text_preview: truncate_preview(text, 400),
                    }
                }
                "reasoning" => {
                    let text = payload
                        .get("text")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    EventKind::Reasoning {
                        summary_preview: truncate_preview(text, 300),
                        duration_ms,
                    }
                }
                "command_execution" => {
                    let cmd = payload
                        .get("input")
                        .and_then(Value::as_str)
                        .unwrap_or_default()
                        .to_string();
                    let exit_code = payload
                        .get("exitCode")
                        .and_then(Value::as_i64)
                        .map(|c| c as i32);
                    let output = payload
                        .get("output")
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    EventKind::CommandExecution {
                        command: truncate_preview(&cmd, 300),
                        exit_code,
                        output_preview: truncate_preview(output, 300),
                        duration_ms,
                    }
                }
                "file_change" => {
                    let file_name = payload
                        .get("fileName")
                        .and_then(Value::as_str)
                        .unwrap_or("<unknown>")
                        .to_string();
                    let diff_str = payload
                        .get("diffStr")
                        .and_then(Value::as_str)
                        .map(String::from);
                    EventKind::FileDelta {
                        path: file_name,
                        change_kind: FileChangeKind::Modified,
                        before_hash: None,
                        after_hash: None,
                        unified_diff: diff_str,
                    }
                }
                "dynamic_tool" => {
                    let tool_name = payload
                        .get("toolName")
                        .and_then(Value::as_str)
                        .unwrap_or("dynamic_tool")
                        .to_string();
                    let input_val = payload.get("input").unwrap_or(&Value::Null);
                    let target_paths = extract_paths_from_json(input_val);
                    EventKind::ToolCall {
                        tool_name,
                        arguments_preview: truncate_preview(&input_val.to_string(), 300),
                        target_paths,
                    }
                }
                "file_search" | "web_search" => {
                    let pattern = payload
                        .get("pattern")
                        .or_else(|| payload.get("query"))
                        .or_else(|| payload.get("title"))
                        .and_then(Value::as_str)
                        .unwrap_or_default();
                    EventKind::ToolCall {
                        tool_name: item_type.clone(),
                        arguments_preview: truncate_preview(pattern, 250),
                        target_paths: Vec::new(),
                    }
                }
                "checkpoint" => {
                    let cp_id = payload
                        .get("checkpointId")
                        .and_then(Value::as_str)
                        .unwrap_or(&item_id)
                        .to_string();
                    let files = payload
                        .get("files")
                        .and_then(Value::as_array)
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| {
                                    v.as_str()
                                        .or_else(|| v.get("path").and_then(Value::as_str))
                                        .map(String::from)
                                })
                                .collect()
                        })
                        .unwrap_or_default();
                    EventKind::Checkpoint {
                        checkpoint_id: cp_id,
                        files,
                    }
                }
                "subagent" => EventKind::SubagentSpawn {
                    role_or_title: payload
                        .get("title")
                        .and_then(Value::as_str)
                        .map(String::from),
                    driver: payload
                        .get("driver")
                        .and_then(Value::as_str)
                        .map(String::from),
                    child_session_id: payload
                        .get("childThreadId")
                        .and_then(Value::as_str)
                        .map(String::from),
                },
                "error" => {
                    let message = payload
                        .pointer("/failure/message")
                        .or_else(|| payload.get("title"))
                        .and_then(Value::as_str)
                        .unwrap_or("unknown error")
                        .to_string();
                    let code = payload
                        .pointer("/failure/code")
                        .and_then(Value::as_str)
                        .map(String::from);
                    EventKind::Error { message, code }
                }
                _ => continue,
            };

            seq += 1;
            events.push(TraceEvent {
                id: item_id,
                seq,
                timestamp_ms: ts_ms,
                turn_id: run_id,
                parent_event_id: parent_id,
                call_id: None,
                confidence: if status.as_deref() == Some("completed") {
                    AttributionConfidence::High
                } else {
                    AttributionConfidence::Medium
                },
                kind,
            });
        }

        let mut summary = summary;
        summary.event_count_hint = Some(events.len());
        Ok(TraceSession { summary, events })
    }
}
