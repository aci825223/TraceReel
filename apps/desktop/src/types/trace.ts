export type AgentKind = "codex" | "opencode" | "t3code" | "antigravity" | "claude_code";

export type AttributionConfidence = "high" | "medium" | "low";

export type FileChangeKind = "created" | "modified" | "deleted" | "renamed";

export interface TokenUsage {
  input_tokens: number;
  output_tokens: number;
  reasoning_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
  cost_usd: number | null;
}

export interface TraceSessionSummary {
  agent: AgentKind;
  session_id: string;
  title: string | null;
  workspace_root: string | null;
  model: string | null;
  started_at_ms: number | null;
  updated_at_ms: number | null;
  event_count_hint: number | null;
  token_usage: TokenUsage;
  source_locator: string;
}

export type EventKind =
  | {
      type: "session_meta";
      cwd: string | null;
      model: string | null;
      cli_version: string | null;
    }
  | {
      type: "user_prompt";
      text_preview: string;
    }
  | {
      type: "assistant_message";
      text_preview: string;
    }
  | {
      type: "reasoning";
      summary_preview: string;
      duration_ms: number | null;
    }
  | {
      type: "tool_call";
      tool_name: string;
      arguments_preview: string;
      target_paths: string[];
    }
  | {
      type: "tool_result";
      tool_name: string | null;
      status: string;
      is_error: boolean;
      output_preview: string;
      duration_ms: number | null;
    }
  | {
      type: "command_execution";
      command: string;
      exit_code: number | null;
      output_preview: string;
      duration_ms: number | null;
    }
  | {
      type: "file_delta";
      path: string;
      change_kind: FileChangeKind;
      before_hash: string | null;
      after_hash: string | null;
      unified_diff: string | null;
    }
  | {
      type: "token_usage";
      model: string | null;
      usage: TokenUsage;
    }
  | {
      type: "checkpoint";
      checkpoint_id: string;
      files: string[];
    }
  | {
      type: "subagent_spawn";
      role_or_title: string | null;
      driver: string | null;
      child_session_id: string | null;
    }
  | {
      type: "error";
      message: string;
      code: string | null;
    };

export interface TraceEvent {
  id: string;
  seq: number;
  timestamp_ms: number | null;
  turn_id: string | null;
  parent_event_id: string | null;
  call_id: string | null;
  confidence: AttributionConfidence;
  kind: EventKind;
}

export interface TraceSession {
  summary: TraceSessionSummary;
  events: TraceEvent[];
}

export type CausalRelation =
  | "prompt_triggered_tool"
  | "tool_produced_result"
  | "tool_modified_file"
  | "error_triggered_retry"
  | "turn_continuation";

export interface CausalEdge {
  from_event_id: string;
  to_event_id: string;
  relation: CausalRelation;
  confidence: AttributionConfidence;
}

export interface CausalGraph {
  session_id: string;
  node_count: number;
  edges: CausalEdge[];
  touched_files: string[];
  error_count: number;
  tool_call_count: number;
}

export interface FusionSummary {
  fused_count: number;
  high_confidence: number;
  medium_confidence: number;
  low_confidence: number;
}

export interface LoadedSessionPayload {
  session: TraceSession;
  causal_graph: CausalGraph;
  fusion?: FusionSummary;
  fusion_workspace?: string | null;
}

export interface RedactionStats {
  secrets_redacted: number;
  paths_masked: number;
}

export interface ExportHtmlResult {
  output_path: string;
  bytes_written: number;
  event_count: number;
  redaction: RedactionStats;
}

export type FilePlanStatus =
  | "clean_merge"
  | "clean_delete"
  | "clean_recreate"
  | "conflict"
  | "no_op";

export type HunkChoice = "keep_ours" | "take_theirs" | "keep_both";

export interface ConflictHunk {
  hunk_id: string;
  start_line: number;
  ours_text: string;
  theirs_text: string;
}

export interface PlannedFileRollback {
  relative_path: string;
  status: FilePlanStatus;
  expected_current_hash: string | null;
  proposed_content: string | null;
  preview_diff: string | null;
  warning: string | null;
  conflict_hunks?: ConflictHunk[];
}

export interface RollbackPlan {
  plan_id: string;
  step_id: string;
  workspace_root: string;
  files: PlannedFileRollback[];
  conflict_count: number;
  semantic_warning: string;
}

export interface RollbackBackupEntry {
  relative_path: string;
  pre_rollback_hash: string | null;
}

export interface RollbackTransaction {
  tx_id: string;
  step_id: string;
  workspace_root: string;
  created_at_ms: number;
  state: "pending" | "committed" | "rolled_back" | "failed";
  backups: RollbackBackupEntry[];
}

export interface SandboxUndoDemoResult {
  plan: RollbackPlan;
  before_step_7: string;
  after_step_7: string;
  current_after_step_12: string;
  merged_result: string;
  tx_committed: RollbackTransaction;
  restored_after_undo_of_undo: string;
}

export interface WatchStorageStats {
  total_revisions: number;
  total_raw_bytes: number;
  total_stored_bytes: number;
  deduplicated_count: number;
}

export interface WatcherStatus {
  active: boolean;
  workspace_root: string;
  store_root: string;
  started_at_ms: number;
  baseline_files: number;
  captured_events: number;
  storage: WatchStorageStats;
}

export interface CapturedFileRevision {
  rev_id: string;
  workspace_root: string;
  relative_path: string;
  change_kind: FileChangeKind;
  before_hash: string | null;
  after_hash: string | null;
  size_bytes: number;
  compressed_bytes: number;
  deduplicated: boolean;
  timestamp_ms: number;
}

export interface RevisionWithDiff {
  revision: CapturedFileRevision;
  unified_diff: string | null;
}
