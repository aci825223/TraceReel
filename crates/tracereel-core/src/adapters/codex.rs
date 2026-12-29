use crate::adapters::patch_synth::synthesize_file_deltas_from_tool;
use crate::adapters::{AgentAdapter, parse_rfc3339_ms};
use crate::error::{Result, TraceReelError};
use crate::model::{
    AgentKind, AttributionConfidence, EventKind, TokenUsage, TraceEvent, TraceSession,
    TraceSessionSummary, extract_paths_from_json, truncate_preview,
};
use serde_json::Value;
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone)]
pub struct CodexAdapter {
    sessions_root: PathBuf,
}

impl Default for CodexAdapter {
    fn default() -> Self {
        let root = dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".codex")
            .join("sessions");
        Self {
            sessions_root: root,
        }
    }
}

impl CodexAdapter {
    pub fn with_root(sessions_root: impl Into<PathBuf>) -> Self {
        Self {
            sessions_root: sessions_root.into(),
        }
    }

    fn collect_jsonl_files(&self) -> Vec<PathBuf> {
        if !self.sessions_root.exists() {
            return Vec::new();
        }
        let mut files: Vec<PathBuf> = WalkDir::new(&self.sessions_root)
            .into_iter()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_type().is_file()
                    && e.path()
                        .extension()
                        .and_then(|ext| ext.to_str())
                        .map(|ext| ext.eq_ignore_ascii_case("jsonl"))
                        .unwrap_or(false)
            })
            .map(|e| e.into_path())
            .collect();

        // Sort newest-modified first for fast limited scans.
        files.sort_by(|a, b| {
            let ma = a.metadata().and_then(|m| m.modified()).ok();
            let mb = b.metadata().and_then(|m| m.modified()).ok();
            mb.cmp(&ma)
        });
        files
    }

    fn parse_file(&self, path: &Path, summary_only: bool) -> Result<TraceSession> {
        let file = File::open(path)?;
        let reader = BufReader::new(file);

        let fallback_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown-codex")
            .to_string();

        let mut session_id = fallback_id;
        let mut workspace_root: Option<String> = None;
        let mut model: Option<String> = None;
        let mut title: Option<String> = None;
        let mut started_at_ms: Option<i64> = None;
        let mut updated_at_ms: Option<i64> = None;
        let mut total_usage = TokenUsage::default();
        let mut events = Vec::new();
        let mut seq: u64 = 0;
        let mut current_turn_id: Option<String> = None;

        for line_res in reader.lines() {
            let line = match line_res {
                Ok(l) => l,
                Err(_) => continue,
            };
            if line.trim().is_empty() {
                continue;
            }
            let Ok(v) = serde_json::from_str::<Value>(&line) else {
                // Resilient to truncated/half-written trailing JSONL lines.
                continue;
            };

            let ts_ms = v
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(parse_rfc3339_ms);
            if let Some(t) = ts_ms {
                if started_at_ms.is_none() {
                    started_at_ms = Some(t);
                }
                updated_at_ms = Some(t);
            }

            let record_type = v.get("type").and_then(Value::as_str).unwrap_or_default();
            let payload = v.get("payload").unwrap_or(&Value::Null);

            match record_type {
                "session_meta" => {
                    if let Some(sid) = payload
                        .get("session_id")
                        .or_else(|| payload.get("id"))
                        .and_then(Value::as_str)
                    {
                        session_id = sid.to_string();
                    }
                    if let Some(cwd) = payload.get("cwd").and_then(Value::as_str) {
                        workspace_root = Some(cwd.to_string());
                    }
                    let cli_version = payload
                        .get("cli_version")
                        .and_then(Value::as_str)
                        .map(String::from);
                    if !summary_only {
                        seq += 1;
                        events.push(TraceEvent {
                            id: format!("codex-{seq}"),
                            seq,
                            timestamp_ms: ts_ms,
                            turn_id: None,
                            parent_event_id: None,
                            call_id: None,
                            confidence: AttributionConfidence::High,
                            kind: EventKind::SessionMeta {
                                cwd: workspace_root.clone(),
                                model: model.clone(),
                                cli_version,
                            },
                        });
                    }
                }
                "turn_context" => {
                    if let Some(tid) = payload.get("turn_id").and_then(Value::as_str) {
                        current_turn_id = Some(tid.to_string());
                    }
                    if let Some(m) = payload.get("model").and_then(Value::as_str) {
                        model = Some(m.to_string());
                    }
                    if workspace_root.is_none() {
                        if let Some(cwd) = payload.get("cwd").and_then(Value::as_str) {
                            workspace_root = Some(cwd.to_string());
                        }
                    }
                }
                "token_usage_record" => {
                    if let Some(m) = payload.get("model").and_then(Value::as_str) {
                        model = Some(m.to_string());
                    }
                    if let Some(u) = payload.get("usage") {
                        let usage = TokenUsage {
                            input_tokens: u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0),
                            output_tokens: u
                                .get("output_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            reasoning_tokens: u
                                .get("reasoning_output_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            cache_read_tokens: u
                                .get("cached_input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            cache_write_tokens: u
                                .get("cache_write_input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            cost_usd: None,
                        };
                        total_usage.add_assign(&usage);
                        if !summary_only {
                            seq += 1;
                            events.push(TraceEvent {
                                id: format!("codex-{seq}"),
                                seq,
                                timestamp_ms: ts_ms,
                                turn_id: payload
                                    .get("turn_id")
                                    .and_then(Value::as_str)
                                    .map(String::from)
                                    .or_else(|| current_turn_id.clone()),
                                parent_event_id: None,
                                call_id: None,
                                confidence: AttributionConfidence::High,
                                kind: EventKind::TokenUsage {
                                    model: model.clone(),
                                    usage,
                                },
                            });
                        }
                    }
                }
                "response_item" => {
                    let pt = payload.get("type").and_then(Value::as_str).unwrap_or_default();
                    let turn_id = payload
                        .pointer("/internal_chat_message_metadata_passthrough/turn_id")
                        .and_then(Value::as_str)
                        .map(String::from)
                        .or_else(|| current_turn_id.clone());

                    match pt {
                        "message" => {
                            let role = payload.get("role").and_then(Value::as_str).unwrap_or("");
                            let text = extract_codex_message_text(payload);
                            if role == "user"
                                && title.is_none()
                                && !text.trim().is_empty()
                                && !is_codex_injected_preamble(&text)
                            {
                                title = Some(truncate_preview(&text, 90));
                            }
                            if !summary_only && !text.trim().is_empty() {
                                if role == "user" {
                                    seq += 1;
                                    events.push(TraceEvent {
                                        id: payload
                                            .get("id")
                                            .and_then(Value::as_str)
                                            .map(String::from)
                                            .unwrap_or_else(|| format!("codex-{seq}")),
                                        seq,
                                        timestamp_ms: ts_ms,
                                        turn_id,
                                        parent_event_id: None,
                                        call_id: None,
                                        confidence: AttributionConfidence::High,
                                        kind: EventKind::UserPrompt {
                                            text_preview: truncate_preview(&text, 400),
                                        },
                                    });
                                } else if role == "assistant" {
                                    seq += 1;
                                    events.push(TraceEvent {
                                        id: payload
                                            .get("id")
                                            .and_then(Value::as_str)
                                            .map(String::from)
                                            .unwrap_or_else(|| format!("codex-{seq}")),
                                        seq,
                                        timestamp_ms: ts_ms,
                                        turn_id,
                                        parent_event_id: None,
                                        call_id: None,
                                        confidence: AttributionConfidence::High,
                                        kind: EventKind::AssistantMessage {
                                            text_preview: truncate_preview(&text, 400),
                                        },
                                    });
                                }
                            }
                        }
                        "reasoning" if !summary_only => {
                            let summary = payload
                                .get("summary")
                                .and_then(Value::as_array)
                                .map(|arr| {
                                    arr.iter()
                                        .filter_map(|x| x.get("text").and_then(Value::as_str))
                                        .collect::<Vec<_>>()
                                        .join(" ")
                                })
                                .unwrap_or_default();
                            seq += 1;
                            events.push(TraceEvent {
                                id: payload
                                    .get("id")
                                    .and_then(Value::as_str)
                                    .map(String::from)
                                    .unwrap_or_else(|| format!("codex-{seq}")),
                                seq,
                                timestamp_ms: ts_ms,
                                turn_id,
                                parent_event_id: None,
                                call_id: None,
                                confidence: AttributionConfidence::High,
                                kind: EventKind::Reasoning {
                                    summary_preview: if summary.is_empty() {
                                        "(encrypted reasoning)".to_string()
                                    } else {
                                        truncate_preview(&summary, 300)
                                    },
                                    duration_ms: None,
                                },
                            });
                        }
                        "function_call" | "custom_tool_call" if !summary_only => {
                            let name = payload
                                .get("name")
                                .and_then(Value::as_str)
                                .unwrap_or("tool")
                                .to_string();
                            let call_id = payload
                                .get("call_id")
                                .and_then(Value::as_str)
                                .map(String::from);
                            let raw_args = payload
                                .get("arguments")
                                .or_else(|| payload.get("input"))
                                .and_then(Value::as_str)
                                .unwrap_or_default();
                            let parsed_val = serde_json::from_str::<Value>(raw_args).ok();
                            let target_paths = parsed_val
                                .as_ref()
                                .map(extract_paths_from_json)
                                .unwrap_or_default();
                            seq += 1;
                            let ev_id = payload
                                .get("id")
                                .and_then(Value::as_str)
                                .map(String::from)
                                .unwrap_or_else(|| format!("codex-{seq}"));
                            events.push(TraceEvent {
                                id: ev_id.clone(),
                                seq,
                                timestamp_ms: ts_ms,
                                turn_id: turn_id.clone(),
                                parent_event_id: None,
                                call_id: call_id.clone(),
                                confidence: AttributionConfidence::High,
                                kind: EventKind::ToolCall {
                                    tool_name: name.clone(),
                                    arguments_preview: truncate_preview(raw_args, 300),
                                    target_paths,
                                },
                            });
                            for mut delta_ev in synthesize_file_deltas_from_tool(
                                &ev_id,
                                ts_ms,
                                turn_id,
                                call_id,
                                &name,
                                raw_args,
                                parsed_val.as_ref(),
                            ) {
                                seq += 1;
                                delta_ev.seq = seq;
                                events.push(delta_ev);
                            }
                        }
                        "function_call_output" | "custom_tool_call_output" if !summary_only => {
                            let call_id = payload
                                .get("call_id")
                                .and_then(Value::as_str)
                                .map(String::from);
                            let out_str = match payload.get("output") {
                                Some(Value::String(s)) => s.clone(),
                                Some(Value::Array(arr)) => arr
                                    .iter()
                                    .filter_map(|x| x.get("text").and_then(Value::as_str))
                                    .collect::<Vec<_>>()
                                    .join("\n"),
                                _ => String::new(),
                            };
                            let is_error = out_str.contains("exit code: 1")
                                || out_str.contains("Error:")
                                || out_str.contains("error:");
                            seq += 1;
                            events.push(TraceEvent {
                                id: payload
                                    .get("id")
                                    .and_then(Value::as_str)
                                    .map(String::from)
                                    .unwrap_or_else(|| format!("codex-{seq}")),
                                seq,
                                timestamp_ms: ts_ms,
                                turn_id,
                                parent_event_id: None,
                                call_id,
                                confidence: AttributionConfidence::High,
                                kind: EventKind::ToolResult {
                                    tool_name: None,
                                    status: if is_error { "error" } else { "completed" }.to_string(),
                                    is_error,
                                    output_preview: truncate_preview(&out_str, 300),
                                    duration_ms: None,
                                },
                            });
                        }
                        _ => {}
                    }
                }
                _ => {}
            }
        }

        let summary = TraceSessionSummary {
            agent: AgentKind::Codex,
            session_id,
            title,
            workspace_root,
            model,
            started_at_ms,
            updated_at_ms,
            event_count_hint: if summary_only { None } else { Some(events.len()) },
            token_usage: total_usage,
            source_locator: path.to_string_lossy().to_string(),
        };

        Ok(TraceSession { summary, events })
    }
}

fn is_codex_injected_preamble(text: &str) -> bool {
    let t = text.trim_start();
    t.starts_with("# AGENTS.md")
        || t.starts_with("<INSTRUCTIONS>")
        || t.starts_with("<environment_context>")
        || t.starts_with("<permissions")
        || t.starts_with("<collaboration_mode>")
}

fn extract_codex_message_text(payload: &Value) -> String {
    payload
        .get("content")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|item| item.get("text").and_then(Value::as_str))
                .collect::<Vec<_>>()
                .join("\n")
        })
        .unwrap_or_default()
}

impl AgentAdapter for CodexAdapter {
    fn agent(&self) -> AgentKind {
        AgentKind::Codex
    }

    fn discover_sessions(&self, limit: Option<usize>) -> Result<Vec<TraceSessionSummary>> {
        let mut files = self.collect_jsonl_files();
        if let Some(lim) = limit {
            files.truncate(lim);
        }
        let mut out = Vec::with_capacity(files.len());
        for path in files {
            if let Ok(sess) = self.parse_file(&path, true) {
                out.push(sess.summary);
            }
        }
        Ok(out)
    }

    fn load_session(&self, session_id: &str) -> Result<TraceSession> {
        for path in self.collect_jsonl_files() {
            if path.to_string_lossy().contains(session_id) {
                return self.parse_file(&path, false);
            }
            if let Ok(sess) = self.parse_file(&path, true) {
                if sess.summary.session_id == session_id {
                    return self.parse_file(&path, false);
                }
            }
        }
        Err(TraceReelError::SessionNotFound {
            agent: self.agent().to_string(),
            session_id: session_id.to_string(),
        })
    }
}
