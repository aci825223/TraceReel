import type { ChipColor } from "@/components/base/badges/chip";
import type {
  AgentKind,
  AttributionConfidence,
  EventKind,
  TokenUsage,
  TraceEvent,
} from "@/types/trace";

export function agentLabel(agent: AgentKind): string {
  switch (agent) {
    case "codex":
      return "Codex";
    case "opencode":
      return "OpenCode";
    case "t3code":
      return "T3 Code";
    case "antigravity":
      return "Antigravity";
    case "claude_code":
      return "Claude Code";
  }
}

export function agentShortLabel(agent: AgentKind): string {
  switch (agent) {
    case "codex":
      return "Codex";
    case "opencode":
      return "OpenCode";
    case "t3code":
      return "T3 Code";
    case "antigravity":
      return "Antigravity";
    case "claude_code":
      return "Claude";
  }
}

export function agentChipColor(agent: AgentKind): ChipColor {
  switch (agent) {
    case "codex":
      return "lime";
    case "opencode":
      return "cyan";
    case "t3code":
      return "blue";
    case "antigravity":
      return "purple";
    case "claude_code":
      return "orange";
  }
}

export function agentDotClass(agent: AgentKind): string {
  switch (agent) {
    case "codex":
      return "bg-status-lime-text";
    case "opencode":
      return "bg-status-cyan-text";
    case "t3code":
      return "bg-status-blue-text";
    case "antigravity":
      return "bg-status-purple-text";
    case "claude_code":
      return "bg-status-orange-text";
  }
}

export function formatShortRelativeTime(tsMs: number | null | undefined): string {
  if (!tsMs) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return `${diffSec}s`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return `${Math.floor(diffDay / 30)}mo`;
}

export function workspaceDisplayName(raw: string | null | undefined): {
  key: string;
  label: string;
  fullPath: string;
} {
  if (!raw || !raw.trim()) {
    return { key: "__unscoped__", label: "Unscoped", fullPath: "No workspace" };
  }
  const normalized = raw.trim().replace(/\//g, "\\").replace(/\\+$/, "");
  // Keep drive root like "D:" as "D:\"
  if (/^[A-Za-z]:$/.test(normalized)) {
    const drive = `${normalized.toUpperCase()}\\`;
    return { key: drive.toLowerCase(), label: drive, fullPath: drive };
  }
  const parts = normalized.split("\\").filter(Boolean);
  const label = parts[parts.length - 1] ?? normalized;
  return {
    key: normalized.toLowerCase(),
    label,
    fullPath: normalized,
  };
}

export function confidenceChipColor(confidence: AttributionConfidence): ChipColor {
  switch (confidence) {
    case "high":
      return "lime";
    case "medium":
      return "yellow";
    case "low":
      return "rose";
  }
}

export function confidenceLabel(confidence: AttributionConfidence): string {
  switch (confidence) {
    case "high":
      return "High confidence";
    case "medium":
      return "Medium confidence";
    case "low":
      return "Ambiguous / Low";
  }
}

export function totalTokens(usage: TokenUsage | null | undefined): number {
  if (!usage) return 0;
  return usage.input_tokens + usage.output_tokens + usage.reasoning_tokens;
}

export function formatCompactNumber(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

export function formatDurationMs(ms: number | null | undefined): string {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return `${mins}m ${rem}s`;
}

export function formatRelativeTime(tsMs: number | null | undefined): string {
  if (!tsMs) return "—";
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(tsMs).toLocaleDateString();
}

export function formatClockOffset(
  tsMs: number | null | undefined,
  startMs: number | null | undefined
): string {
  if (tsMs == null || startMs == null) return "";
  const delta = Math.max(0, tsMs - startMs);
  const secs = Math.floor(delta / 1000);
  const mins = Math.floor(secs / 60);
  const remSec = secs % 60;
  const tenths = Math.floor((delta % 1000) / 100);
  return `+${String(mins).padStart(2, "0")}:${String(remSec).padStart(2, "0")}.${tenths}`;
}

export type TimelineTrackIndex = 0 | 1 | 2;

/**
 * Maps every TraceEvent to one of TraceReel's 3 NLE tracks:
 * - Track 0: Narrative & Thinking (Prompt, Reasoning, Assistant, Error)
 * - Track 1: Tool & Shell Execution (ToolCall, ToolResult, Command, Subagent, TokenUsage)
 * - Track 2: Workspace File Pulses (FileDelta, Checkpoint, SessionMeta)
 */
export function eventTrackIndex(kind: EventKind): TimelineTrackIndex {
  switch (kind.type) {
    case "user_prompt":
    case "assistant_message":
    case "reasoning":
    case "error":
      return 0;
    case "tool_call":
    case "tool_result":
    case "command_execution":
    case "subagent_spawn":
    case "token_usage":
      return 1;
    case "file_delta":
    case "checkpoint":
    case "session_meta":
      return 2;
  }
}

export function eventBadgeLabel(kind: EventKind): string {
  switch (kind.type) {
    case "session_meta":
      return "META";
    case "user_prompt":
      return "PROMPT";
    case "assistant_message":
      return "REPLY";
    case "reasoning":
      return "THINK";
    case "tool_call":
      return "TOOL";
    case "tool_result":
      return kind.is_error ? "TOOL ERR" : "RESULT";
    case "command_execution":
      return kind.exit_code && kind.exit_code !== 0 ? "CMD ERR" : "SHELL";
    case "file_delta":
      return "FILE";
    case "token_usage":
      return "TOKENS";
    case "checkpoint":
      return "CKPT";
    case "subagent_spawn":
      return "SUBAGENT";
    case "error":
      return "ERROR";
  }
}

export function eventChipColor(kind: EventKind): ChipColor {
  switch (kind.type) {
    case "user_prompt":
      return "blue";
    case "assistant_message":
      return "cyan";
    case "reasoning":
      return "purple";
    case "tool_call":
      return "neutral";
    case "tool_result":
      return kind.is_error ? "rose" : "soft";
    case "command_execution":
      return kind.exit_code && kind.exit_code !== 0 ? "rose" : "orange";
    case "file_delta":
      return kind.change_kind === "deleted" ? "rose" : "lime";
    case "token_usage":
      return "yellow";
    case "checkpoint":
      return "purple";
    case "subagent_spawn":
      return "purple";
    case "error":
      return "rose";
    case "session_meta":
      return "soft";
  }
}

export function eventHeadline(ev: TraceEvent): string {
  const k = ev.kind;
  switch (k.type) {
    case "session_meta":
      return `Session initialized (${k.cwd ?? "workspace"})`;
    case "user_prompt":
      return k.text_preview;
    case "assistant_message":
      return k.text_preview;
    case "reasoning":
      return k.summary_preview || "(encrypted reasoning)";
    case "tool_call":
      return `${k.tool_name}${k.target_paths.length ? ` → ${shortPath(k.target_paths[0])}` : ""}`;
    case "tool_result":
      return `${k.tool_name ?? "tool"} [${k.status}] ${k.output_preview}`;
    case "command_execution":
      return `$ ${k.command}`;
    case "file_delta":
      return `${k.change_kind.toUpperCase()} ${shortPath(k.path)}`;
    case "token_usage":
      return `${formatCompactNumber(totalTokens(k.usage))} tokens${k.model ? ` · ${k.model}` : ""}`;
    case "checkpoint":
      return `Checkpoint ${k.checkpoint_id.slice(0, 16)} (${k.files.length} files)`;
    case "subagent_spawn":
      return `Spawned ${k.role_or_title ?? "subagent"}${k.driver ? ` (${k.driver})` : ""}`;
    case "error":
      return k.message;
  }
}

export function shortPath(p: string): string {
  const cleaned = p.replace(/\\/g, "/").replace(/^\/([A-Za-z]:\/)/, "$1");
  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length <= 3) return cleaned;
  return `…/${parts.slice(-3).join("/")}`;
}

export function isErrorEvent(ev: TraceEvent): boolean {
  if (ev.kind.type === "error") return true;
  if (ev.kind.type === "tool_result" && ev.kind.is_error) return true;
  if (ev.kind.type === "command_execution" && ev.kind.exit_code != null && ev.kind.exit_code !== 0) {
    return true;
  }
  return false;
}
