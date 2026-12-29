use std::path::PathBuf;
use thiserror::Error;

pub type Result<T> = std::result::Result<T, TraceReelError>;

#[derive(Debug, Error)]
pub enum TraceReelError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("JSON serialization/deserialization error: {0}")]
    Json(#[from] serde_json::Error),

    #[error("SQLite error: {0}")]
    Sqlite(#[from] rusqlite::Error),

    #[error("Session not found: {agent} / {session_id}")]
    SessionNotFound { agent: String, session_id: String },

    #[error("Blob not found in CAS: {hash}")]
    BlobNotFound { hash: String },

    #[error("Concurrent file modification detected at {path}: expected {expected}, found {actual}")]
    ConcurrentModification {
        path: PathBuf,
        expected: String,
        actual: String,
    },

    #[error("Rollback plan contains unresolved conflicts in {count} file(s)")]
    UnresolvedConflicts { count: usize },

    #[error("Rollback transaction not found: {tx_id}")]
    TransactionNotFound { tx_id: String },

    #[error("Adapter error ({agent}): {message}")]
    Adapter { agent: String, message: String },
}
