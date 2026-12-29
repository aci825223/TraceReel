pub mod antigravity;
pub mod claude_code;
pub mod codex;
pub mod opencode;
pub mod patch_synth;
pub mod t3code;

use crate::error::Result;
use crate::model::{AgentKind, TraceSession, TraceSessionSummary};
use chrono::DateTime;
use rusqlite::{Connection, OpenFlags};
use std::path::Path;
use std::time::Duration;

pub trait AgentAdapter: Send + Sync {
    fn agent(&self) -> AgentKind;
    fn discover_sessions(&self, limit: Option<usize>) -> Result<Vec<TraceSessionSummary>>;
    fn load_session(&self, session_id: &str) -> Result<TraceSession>;
}

/// Discover sessions across all 5 Phase 1 priority sources:
/// Codex, OpenCode, T3 Code, Antigravity, and Claude Code.
pub fn discover_all_sessions(limit_per_agent: Option<usize>) -> Vec<TraceSessionSummary> {
    let adapters: Vec<Box<dyn AgentAdapter>> = vec![
        Box::new(codex::CodexAdapter::default()),
        Box::new(opencode::OpenCodeAdapter::default()),
        Box::new(t3code::T3CodeAdapter::default()),
        Box::new(antigravity::AntigravityAdapter::default()),
        Box::new(claude_code::ClaudeCodeAdapter::default()),
    ];

    let mut all = Vec::new();
    for adapter in adapters {
        if let Ok(mut list) = adapter.discover_sessions(limit_per_agent) {
            all.append(&mut list);
        }
    }

    all.sort_by(|a, b| {
        let ta = a.updated_at_ms.or(a.started_at_ms).unwrap_or(0);
        let tb = b.updated_at_ms.or(b.started_at_ms).unwrap_or(0);
        tb.cmp(&ta)
    });

    all
}

pub fn load_session_by_agent(agent: AgentKind, session_id: &str) -> Result<TraceSession> {
    match agent {
        AgentKind::Codex => codex::CodexAdapter::default().load_session(session_id),
        AgentKind::OpenCode => opencode::OpenCodeAdapter::default().load_session(session_id),
        AgentKind::T3Code => t3code::T3CodeAdapter::default().load_session(session_id),
        AgentKind::Antigravity => {
            antigravity::AntigravityAdapter::default().load_session(session_id)
        }
        AgentKind::ClaudeCode => claude_code::ClaudeCodeAdapter::default().load_session(session_id),
    }
}

pub(crate) fn parse_rfc3339_ms(s: &str) -> Option<i64> {
    DateTime::parse_from_rfc3339(s)
        .ok()
        .map(|dt| dt.timestamp_millis())
}

/// Open an external agent's SQLite WAL database strictly read-only with a short busy timeout.
pub(crate) fn open_sqlite_readonly(path: &Path) -> Result<Connection> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags)?;
    conn.busy_timeout(Duration::from_millis(1500))?;
    Ok(conn)
}
