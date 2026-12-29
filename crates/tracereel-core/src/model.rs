use serde::{Deserialize, Serialize};

/// Phase 1 priority AI coding agents supported natively by TraceReel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum AgentKind {
    #[serde(rename = "codex")]
    Codex,
    #[serde(rename = "opencode")]
    OpenCode,
    #[serde(rename = "t3code")]
    T3Code,
    #[serde(rename = "antigravity")]
    Antigravity,
    #[serde(rename = "claude_code")]
    ClaudeCode,
}

impl AgentKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            AgentKind::Codex => "codex",
            AgentKind::OpenCode => "opencode",
            AgentKind::T3Code => "t3code",
            AgentKind::Antigravity => "antigravity",
            AgentKind::ClaudeCode => "claude_code",
        }
    }

    pub fn display_name(&self) -> &'static str {
        match self {
            AgentKind::Codex => "Codex",
            AgentKind::OpenCode => "OpenCode",
            AgentKind::T3Code => "T3 Code",
            AgentKind::Antigravity => "Antigravity",
            AgentKind::ClaudeCode => "Claude Code",
        }
    }
}

impl std::fmt::Display for AgentKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.as_str())
    }
}

impl std::str::FromStr for AgentKind {
    type Err = String;

    fn from_str(s: &str) -> std::result::Result<Self, Self::Err> {
        match s.to_ascii_lowercase().as_str() {
            "codex" => Ok(AgentKind::Codex),
            "opencode" | "open_code" => Ok(AgentKind::OpenCode),
            "t3" | "t3code" | "t3_code" => Ok(AgentKind::T3Code),
            "antigravity" | "agy" => Ok(AgentKind::Antigravity),
            "claude" | "claudecode" | "claude_code" | "claude-code" => Ok(AgentKind::ClaudeCode),
            other => Err(format!(
                "unknown agent '{other}' (expected: codex, opencode, t3code, antigravity, claude_code)"
            )),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AttributionConfidence {
    /// Explicit tool_call_id, native file_change record, or hook boundary on exclusive workspace.
    High,
    /// Path in tool arguments + matching cwd + narrow temporal window.
    Medium,
    /// Ambiguous (concurrent agents or human manual edits); preserves candidate list.
    #[default]
    Low,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FileChangeKind {
    Created,
    Modified,
    Deleted,
    Renamed,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct TokenUsage {
    pub input_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_tokens: u64,
    pub cache_read_tokens: u64,
    pub cache_write_tokens: u64,
    pub cost_usd: Option<f64>,
}

impl TokenUsage {
    pub fn total_tokens(&self) -> u64 {
        self.input_tokens + self.output_tokens + self.reasoning_tokens
    }

    pub fn add_assign(&mut self, other: &TokenUsage) {
        self.input_tokens += other.input_tokens;
        self.output_tokens += other.output_tokens;
        self.reasoning_tokens += other.reasoning_tokens;
        self.cache_read_tokens += other.cache_read_tokens;
        self.cache_write_tokens += other.cache_write_tokens;
        if let Some(c) = other.cost_usd {
            *self.cost_usd.get_or_insert(0.0) += c;
        }
    }
}

/// Lightweight session metadata returned by fast discovery scans.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraceSessionSummary {
    pub agent: AgentKind,
    pub session_id: String,
    pub title: Option<String>,
    pub workspace_root: Option<String>,
    pub model: Option<String>,
    pub started_at_ms: Option<i64>,
    pub updated_at_ms: Option<i64>,
    pub event_count_hint: Option<usize>,
    pub token_usage: TokenUsage,
    pub source_locator: String,
}

/// Full normalized session timeline ready for causal graph construction & UI scrubbing.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraceSession {
    pub summary: TraceSessionSummary,
    pub events: Vec<TraceEvent>,
}

/// Single normalized event on TraceReel's unified append-only timeline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraceEvent {
    pub id: String,
    pub seq: u64,
    pub timestamp_ms: Option<i64>,
    pub turn_id: Option<String>,
    pub parent_event_id: Option<String>,
    pub call_id: Option<String>,
    pub confidence: AttributionConfidence,
    pub kind: EventKind,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum EventKind {
    SessionMeta {
        cwd: Option<String>,
        model: Option<String>,
        cli_version: Option<String>,
    },
    UserPrompt {
        text_preview: String,
    },
    AssistantMessage {
        text_preview: String,
    },
    Reasoning {
        summary_preview: String,
        duration_ms: Option<u64>,
    },
    ToolCall {
        tool_name: String,
        arguments_preview: String,
        target_paths: Vec<String>,
    },
    ToolResult {
        tool_name: Option<String>,
        status: String,
        is_error: bool,
        output_preview: String,
        duration_ms: Option<u64>,
    },
    CommandExecution {
        command: String,
        exit_code: Option<i32>,
        output_preview: String,
        duration_ms: Option<u64>,
    },
    FileDelta {
        path: String,
        change_kind: FileChangeKind,
        before_hash: Option<String>,
        after_hash: Option<String>,
        unified_diff: Option<String>,
    },
    TokenUsage {
        model: Option<String>,
        usage: TokenUsage,
    },
    Checkpoint {
        checkpoint_id: String,
        files: Vec<String>,
    },
    SubagentSpawn {
        role_or_title: Option<String>,
        driver: Option<String>,
        child_session_id: Option<String>,
    },
    Error {
        message: String,
        code: Option<String>,
    },
}

/// Utility to truncate long previews safely on UTF-8 char boundaries.
pub fn truncate_preview(input: &str, max_chars: usize) -> String {
    let trimmed = input.trim();
    if trimmed.chars().count() <= max_chars {
        return trimmed.to_string();
    }
    let mut out: String = trimmed.chars().take(max_chars).collect();
    out.push('…');
    out
}

/// Extract likely file paths from structured JSON tool arguments.
pub fn extract_paths_from_json(value: &serde_json::Value) -> Vec<String> {
    let mut paths = Vec::new();
    const PATH_KEYS: &[&str] = &[
        "path",
        "Path",
        "file_path",
        "filePath",
        "target_file",
        "TargetFile",
        "fileName",
        "filename",
        "file",
    ];
    if let Some(obj) = value.as_object() {
        for key in PATH_KEYS {
            if let Some(v) = obj.get(*key).and_then(|v| v.as_str()) {
                if !v.is_empty() && !paths.iter().any(|p| p == v) {
                    paths.push(v.to_string());
                }
            }
        }
    }
    paths
}
