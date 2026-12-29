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
pub struct ClaudeCodeAdapter {
    projects_root: PathBuf,
}

impl Default for ClaudeCodeAdapter {
    fn default() -> Self {
        let root = dirs::home_dir()
            .unwrap_or_else(|| PathBuf::from("."))
            .join(".claude")
            .join("projects");
        Self {
            projects_root: root,
        }
    }
}

impl ClaudeCodeAdapter {
    pub fn with_root(projects_root: impl Into<PathBuf>) -> Self {
        Self {
            projects_root: projects_root.into(),
        }
    }

    fn collect_jsonl_files(&self) -> Vec<PathBuf> {
        if !self.projects_root.exists() {
            return Vec::new();
        }
        let mut files: Vec<PathBuf> = WalkDir::new(&self.projects_root)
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

        let mut session_id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("unknown-claude")
            .to_string();
        let mut title: Option<String> = None;
        let mut workspace_root: Option<String> = None;
        let mut model: Option<String> = None;
        let mut started_at_ms: Option<i64> = None;
        let mut updated_at_ms: Option<i64> = None;
        let mut total_usage = TokenUsage::default();
        let mut total_cost_usd: Option<f64> = None;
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

            if let Some(sid) = v.get("sessionId").and_then(Value::as_str) {
                session_id = sid.to_string();
            }
            if workspace_root.is_none() {
                if let Some(cwd) = v.get("cwd").and_then(Value::as_str) {
                    workspace_root = Some(cwd.to_string());
                }
            }

            let ts_ms = v
                .get("timestamp")
                .and_then(Value::as_str)
                .and_then(parse_rfc3339_ms)
                .or_else(|| v.get("sentAtMs").and_then(Value::as_i64));
            if let Some(t) = ts_ms {
                if started_at_ms.is_none() {
                    started_at_ms = Some(t);
                }
                updated_at_ms = Some(t);
            }

            let rtype = v.get("type").and_then(Value::as_str).unwrap_or_default();
            let uuid = v.get("uuid").and_then(Value::as_str).map(String::from);
            let parent_uuid = v.get("parentUuid").and_then(Value::as_str).map(String::from);

            match rtype {
                "custom-title" => {
                    if let Some(t) = v.get("customTitle").and_then(Value::as_str) {
                        if !t.trim().is_empty() {
                            title = Some(t.to_string());
                        }
                    }
                }
                "cost-state" => {
                    if let Some(cost) = v.get("totalCostUSD").and_then(Value::as_f64) {
                        total_cost_usd = Some(cost);
                    }
                }
                "user" => {
                    let content = v.pointer("/message/content");
                    match content {
                        Some(Value::String(text)) => {
                            if title.is_none() && !text.trim().is_empty() {
                                title = Some(truncate_preview(text, 90));
                            }
                            if !summary_only && !text.trim().is_empty() {
                                seq += 1;
                                events.push(TraceEvent {
                                    id: uuid.unwrap_or_else(|| format!("cc-{seq}")),
                                    seq,
                                    timestamp_ms: ts_ms,
                                    turn_id: v
                                        .get("promptId")
                                        .and_then(Value::as_str)
                                        .map(String::from),
                                    parent_event_id: parent_uuid,
                                    call_id: None,
                                    confidence: AttributionConfidence::High,
                                    kind: EventKind::UserPrompt {
                                        text_preview: truncate_preview(text, 400),
                                    },
                                });
                            }
                        }
                        Some(Value::Array(blocks)) if !summary_only => {
                            for (idx, blk) in blocks.iter().enumerate() {
                                let bt = blk.get("type").and_then(Value::as_str).unwrap_or_default();
                                if bt == "tool_result" {
                                    let cid = blk
                                        .get("tool_use_id")
                                        .and_then(Value::as_str)
                                        .map(String::from);
                                    let is_error = blk
                                        .get("is_error")
                                        .and_then(Value::as_bool)
                                        .unwrap_or(false);
                                    let out = blk
                                        .get("content")
                                        .map(|c| match c {
                                            Value::String(s) => s.clone(),
                                            other => other.to_string(),
                                        })
                                        .unwrap_or_default();
                                    seq += 1;
                                    events.push(TraceEvent {
                                        id: format!(
                                            "{}-res-{idx}",
                                            uuid.as_deref().unwrap_or("cc")
                                        ),
                                        seq,
                                        timestamp_ms: ts_ms,
                                        turn_id: None,
                                        parent_event_id: parent_uuid.clone(),
                                        call_id: cid,
                                        confidence: AttributionConfidence::High,
                                        kind: EventKind::ToolResult {
                                            tool_name: None,
                                            status: if is_error { "error" } else { "completed" }
                                                .to_string(),
                                            is_error,
                                            output_preview: truncate_preview(&out, 300),
                                            duration_ms: None,
                                        },
                                    });
                                } else if bt == "text" {
                                    if let Some(t) = blk.get("text").and_then(Value::as_str) {
                                        if title.is_none() && !t.trim().is_empty() {
                                            title = Some(truncate_preview(t, 90));
                                        }
                                        seq += 1;
                                        events.push(TraceEvent {
                                            id: format!(
                                                "{}-txt-{idx}",
                                                uuid.as_deref().unwrap_or("cc")
                                            ),
                                            seq,
                                            timestamp_ms: ts_ms,
                                            turn_id: None,
                                            parent_event_id: parent_uuid.clone(),
                                            call_id: None,
                                            confidence: AttributionConfidence::High,
                                            kind: EventKind::UserPrompt {
                                                text_preview: truncate_preview(t, 400),
                                            },
                                        });
                                    }
                                }
                            }
                        }
                        _ => {}
                    }
                }
                "assistant" => {
                    if let Some(m) = v.pointer("/message/model").and_then(Value::as_str) {
                        if !m.is_empty() && m != "<synthetic>" {
                            model = Some(m.to_string());
                        }
                    }
                    if let Some(u) = v.pointer("/message/usage") {
                        let usage = TokenUsage {
                            input_tokens: u.get("input_tokens").and_then(Value::as_u64).unwrap_or(0),
                            output_tokens: u
                                .get("output_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            reasoning_tokens: u
                                .pointer("/output_tokens_details/thinking_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            cache_read_tokens: u
                                .get("cache_read_input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            cache_write_tokens: u
                                .get("cache_creation_input_tokens")
                                .and_then(Value::as_u64)
                                .unwrap_or(0),
                            cost_usd: None,
                        };
                        total_usage.add_assign(&usage);
                        if !summary_only && usage.total_tokens() > 0 {
                            seq += 1;
                            events.push(TraceEvent {
                                id: format!("{}-usage", uuid.as_deref().unwrap_or("cc")),
                                seq,
                                timestamp_ms: ts_ms,
                                turn_id: None,
                                parent_event_id: parent_uuid.clone(),
                                call_id: None,
                                confidence: AttributionConfidence::High,
                                kind: EventKind::TokenUsage {
                                    model: model.clone(),
                                    usage,
                                },
                            });
                        }
                    }

                    if !summary_only {
                        let thinking_ms = v.get("thinkingDurationMs").and_then(Value::as_u64);
                        if let Some(blocks) =
                            v.pointer("/message/content").and_then(Value::as_array)
                        {
                            for (idx, blk) in blocks.iter().enumerate() {
                                let bt = blk.get("type").and_then(Value::as_str).unwrap_or_default();
                                match bt {
                                    "thinking" => {
                                        let t = blk
                                            .get("thinking")
                                            .and_then(Value::as_str)
                                            .unwrap_or_default();
                                        seq += 1;
                                        events.push(TraceEvent {
                                            id: format!(
                                                "{}-think-{idx}",
                                                uuid.as_deref().unwrap_or("cc")
                                            ),
                                            seq,
                                            timestamp_ms: ts_ms,
                                            turn_id: None,
                                            parent_event_id: parent_uuid.clone(),
                                            call_id: None,
                                            confidence: AttributionConfidence::High,
                                            kind: EventKind::Reasoning {
                                                summary_preview: truncate_preview(t, 300),
                                                duration_ms: thinking_ms,
                                            },
                                        });
                                    }
                                    "text" => {
                                        let t = blk
                                            .get("text")
                                            .and_then(Value::as_str)
                                            .unwrap_or_default();
                                        if !t.trim().is_empty() {
                                            seq += 1;
                                            events.push(TraceEvent {
                                                id: format!(
                                                    "{}-text-{idx}",
                                                    uuid.as_deref().unwrap_or("cc")
                                                ),
                                                seq,
                                                timestamp_ms: ts_ms,
                                                turn_id: None,
                                                parent_event_id: parent_uuid.clone(),
                                                call_id: None,
                                                confidence: AttributionConfidence::High,
                                                kind: EventKind::AssistantMessage {
                                                    text_preview: truncate_preview(t, 400),
                                                },
                                            });
                                        }
                                    }
                                    "tool_use" => {
                                        let name = blk
                                            .get("name")
                                            .and_then(Value::as_str)
                                            .unwrap_or("tool")
                                            .to_string();
                                        let cid =
                                            blk.get("id").and_then(Value::as_str).map(String::from);
                                        let input = blk.get("input").unwrap_or(&Value::Null);
                                        let target_paths = extract_paths_from_json(input);
                                        let ev_id = format!(
                                            "{}-tool-{idx}",
                                            uuid.as_deref().unwrap_or("cc")
                                        );
                                        seq += 1;
                                        events.push(TraceEvent {
                                            id: ev_id.clone(),
                                            seq,
                                            timestamp_ms: ts_ms,
                                            turn_id: None,
                                            parent_event_id: parent_uuid.clone(),
                                            call_id: cid.clone(),
                                            confidence: AttributionConfidence::High,
                                            kind: EventKind::ToolCall {
                                                tool_name: name.clone(),
                                                arguments_preview: truncate_preview(
                                                    &input.to_string(),
                                                    300,
                                                ),
                                                target_paths,
                                            },
                                        });
                                        for mut delta_ev in synthesize_file_deltas_from_tool(
                                            &ev_id,
                                            ts_ms,
                                            None,
                                            cid,
                                            &name,
                                            "",
                                            Some(input),
                                        ) {
                                            seq += 1;
                                            delta_ev.seq = seq;
                                            events.push(delta_ev);
                                        }
                                    }
                                    _ => {}
                                }
                            }
                        }
                    }
                }
                _ => {}
            }
        }

        if let Some(c) = total_cost_usd {
            total_usage.cost_usd = Some(c);
        }

        let summary = TraceSessionSummary {
            agent: AgentKind::ClaudeCode,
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

impl AgentAdapter for ClaudeCodeAdapter {
    fn agent(&self) -> AgentKind {
        AgentKind::ClaudeCode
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
