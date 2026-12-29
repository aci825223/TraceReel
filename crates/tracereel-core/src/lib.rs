pub mod adapters;
pub mod causal;
pub mod error;
pub mod model;
pub mod rollback;
pub mod snapshot;

pub use error::{Result, TraceReelError};
pub use model::{
    AgentKind, AttributionConfidence, EventKind, FileChangeKind, TokenUsage, TraceEvent,
    TraceSession, TraceSessionSummary,
};
