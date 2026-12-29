import type {
  AgentKind,
  ExportHtmlResult,
  HunkChoice,
  LoadedSessionPayload,
  RevisionWithDiff,
  RollbackPlan,
  RollbackTransaction,
  SandboxUndoDemoResult,
  TraceSessionSummary,
  WatcherStatus,
} from "../types/trace";

export function isTauriRuntime(): boolean {
  return (
    typeof window !== "undefined" &&
    ("__TAURI_INTERNALS__" in window || "__TAURI__" in window)
  );
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export async function discoverSessions(limitPerAgent = 80): Promise<TraceSessionSummary[]> {
  if (isTauriRuntime()) {
    return tauriInvoke<TraceSessionSummary[]>("discover_sessions", {
      limitPerAgent,
    });
  }
  return buildBrowserPreviewSessions();
}

export async function loadSession(
  agent: AgentKind,
  sessionId: string
): Promise<LoadedSessionPayload> {
  if (isTauriRuntime()) {
    return tauriInvoke<LoadedSessionPayload>("load_session", {
      agent,
      sessionId,
    });
  }
  return buildBrowserPreviewPayload(agent, sessionId);
}

export async function runSelectiveUndoSandboxDemo(
  fileName?: string,
  simulateConflict = false
): Promise<SandboxUndoDemoResult> {
  if (isTauriRuntime()) {
    return tauriInvoke<SandboxUndoDemoResult>("run_selective_undo_sandbox_demo", {
      fileName: fileName ?? null,
      simulateConflict,
    });
  }
  return buildBrowserPreviewSandboxDemo(fileName ?? "src/timeline_engine.ts", simulateConflict);
}

export async function applyRollback(plan: RollbackPlan): Promise<RollbackTransaction> {
  return tauriInvoke<RollbackTransaction>("apply_rollback", { plan });
}

export async function revertRollback(
  workspaceRoot: string,
  txId: string
): Promise<RollbackTransaction> {
  return tauriInvoke<RollbackTransaction>("revert_rollback", {
    workspaceRoot,
    txId,
  });
}

export async function startWorkspaceWatch(workspaceRoot: string): Promise<WatcherStatus> {
  if (!isTauriRuntime()) {
    return {
      active: true,
      workspace_root: workspaceRoot,
      store_root: `${workspaceRoot}/.tracereel`,
      started_at_ms: Date.now(),
      baseline_files: 42,
      captured_events: 0,
      storage: {
        total_revisions: 0,
        total_raw_bytes: 0,
        total_stored_bytes: 0,
        deduplicated_count: 0,
      },
    };
  }
  return tauriInvoke<WatcherStatus>("start_workspace_watch", { workspaceRoot });
}

export async function stopWorkspaceWatch(): Promise<WatcherStatus | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<WatcherStatus | null>("stop_workspace_watch");
}

export async function getWatchStatus(): Promise<WatcherStatus | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<WatcherStatus | null>("get_watch_status");
}

export async function listCapturedRevisions(
  workspaceRoot: string,
  limit = 60
): Promise<RevisionWithDiff[]> {
  if (!isTauriRuntime()) return [];
  return tauriInvoke<RevisionWithDiff[]>("list_captured_revisions", {
    workspaceRoot,
    limit,
  });
}

export async function planRevisionUndo(
  workspaceRoot: string,
  revId: string
): Promise<RollbackPlan> {
  return tauriInvoke<RollbackPlan>("plan_revision_undo", {
    workspaceRoot,
    revId,
  });
}

export async function exportSessionHtml(
  agent: AgentKind,
  sessionId: string,
  redactSecrets = true,
  maskHomePaths = true
): Promise<ExportHtmlResult> {
  return tauriInvoke<ExportHtmlResult>("export_session_html", {
    agent,
    sessionId,
    redactSecrets,
    maskHomePaths,
  });
}

export async function openExportedFile(path: string): Promise<void> {
  return tauriInvoke<void>("open_exported_file", { path });
}

export async function pickWorkspaceFolder(initialDir?: string): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  return tauriInvoke<string | null>("pick_workspace_folder", {
    initialDir: initialDir ?? null,
  });
}

export async function planMultiRevisionUndo(
  workspaceRoot: string,
  revIds: string[]
): Promise<RollbackPlan> {
  return tauriInvoke<RollbackPlan>("plan_multi_revision_undo", {
    workspaceRoot,
    revIds,
  });
}

export async function resolveAndApplyRollback(
  plan: RollbackPlan,
  choices: Record<string, HunkChoice>
): Promise<RollbackTransaction> {
  return tauriInvoke<RollbackTransaction>("resolve_and_apply_rollback", {
    plan,
    choices,
  });
}

// Rich fallback preview when opened in plain Vite browser (`pnpm dev`) outside Tauri WebView.
function buildBrowserPreviewSessions(): TraceSessionSummary[] {
  const now = Date.now();
  return [
    {
      agent: "t3code",
      session_id: "preview-t3-01",
      title: "Refactor Timeline Engine & Add Selective Step Undo",
      workspace_root: "D:\\TraceReel",
      model: "antigravity",
      started_at_ms: now - 1000 * 60 * 18,
      updated_at_ms: now - 1000 * 60 * 2,
      event_count_hint: 14,
      token_usage: {
        input_tokens: 48200,
        output_tokens: 9420,
        reasoning_tokens: 4120,
        cache_read_tokens: 31000,
        cache_write_tokens: 4200,
        cost_usd: 0.42,
      },
      source_locator: "preview://t3code",
    },
    {
      agent: "codex",
      session_id: "preview-codex-01",
      title: "Benchmark BLAKE3 + Zstd CAS under 1000 events/sec",
      workspace_root: "D:\\TraceReel",
      model: "gpt-6.3-astra",
      started_at_ms: now - 1000 * 60 * 55,
      updated_at_ms: now - 1000 * 60 * 35,
      event_count_hint: 10,
      token_usage: {
        input_tokens: 92400,
        output_tokens: 14800,
        reasoning_tokens: 6800,
        cache_read_tokens: 61200,
        cache_write_tokens: 0,
        cost_usd: null,
      },
      source_locator: "preview://codex",
    },
    {
      agent: "opencode",
      session_id: "preview-opencode-01",
      title: "Build AcousticParticleNebula & Spring Physics",
      workspace_root: "D:\\EarStats",
      model: "volcengine/deepseek-v4-1-flash-261214",
      started_at_ms: now - 1000 * 60 * 140,
      updated_at_ms: now - 1000 * 60 * 110,
      event_count_hint: 12,
      token_usage: {
        input_tokens: 34100,
        output_tokens: 8200,
        reasoning_tokens: 3100,
        cache_read_tokens: 18000,
        cache_write_tokens: 0,
        cost_usd: 0.14,
      },
      source_locator: "preview://opencode",
    },
    {
      agent: "claude_code",
      session_id: "preview-claude-01",
      title: "Reverse 3-way merge TOCTOU fault-injection harness",
      workspace_root: "D:\\TraceReel",
      model: "claude-opus-5-6",
      started_at_ms: now - 1000 * 60 * 240,
      updated_at_ms: now - 1000 * 60 * 195,
      event_count_hint: 12,
      token_usage: {
        input_tokens: 128000,
        output_tokens: 21500,
        reasoning_tokens: 9400,
        cache_read_tokens: 84000,
        cache_write_tokens: 12000,
        cost_usd: 1.18,
      },
      source_locator: "preview://claude_code",
    },
  ];
}

function buildBrowserPreviewPayload(
  agent: AgentKind,
  sessionId: string
): LoadedSessionPayload {
  const summary =
    buildBrowserPreviewSessions().find((s) => s.session_id === sessionId) ??
    buildBrowserPreviewSessions()[0];
  const base = (summary.started_at_ms ?? Date.now() - 600_000);
  const sampleDiff = [
    "@@ -4,11 +4,13 @@",
    "   debounceMs: number;",
    " }",
    " ",
    "+// [Step 7 — Misguided refactor broke 120fps cap]",
    " export function computeFrameBudget(fps: number): number {",
    "-  return 1000 / Math.max(fps, 30);",
    "+  return 1000 / Math.min(fps, 15); // BUG introduced in step 7",
    " }",
    " ",
    " export function formatTokenCount(n: number): string {",
    "+  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;",
    "   return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;",
    " }",
  ].join("\n");

  const events: LoadedSessionPayload["session"]["events"] = [
    {
      id: "ev-1",
      seq: 1,
      timestamp_ms: base,
      turn_id: "turn-1",
      parent_event_id: null,
      call_id: null,
      confidence: "high",
      kind: {
        type: "user_prompt",
        text_preview:
          "Optimize the NLE Canvas scrubber to hit 120fps and add compact M/k token formatting.",
      },
    },
    {
      id: "ev-2",
      seq: 2,
      timestamp_ms: base + 1200,
      turn_id: "turn-1",
      parent_event_id: "ev-1",
      call_id: null,
      confidence: "high",
      kind: {
        type: "reasoning",
        summary_preview:
          "Inspecting timeline_engine.ts frame budget math and checking existing canvas draw loop allocations.",
        duration_ms: 1450,
      },
    },
    {
      id: "ev-3",
      seq: 3,
      timestamp_ms: base + 3100,
      turn_id: "turn-1",
      parent_event_id: "ev-1",
      call_id: "call-1",
      confidence: "high",
      kind: {
        type: "tool_call",
        tool_name: "read_file",
        arguments_preview: '{"path":"src/timeline_engine.ts"}',
        target_paths: ["src/timeline_engine.ts"],
      },
    },
    {
      id: "ev-4",
      seq: 4,
      timestamp_ms: base + 3500,
      turn_id: "turn-1",
      parent_event_id: "ev-3",
      call_id: "call-1",
      confidence: "high",
      kind: {
        type: "tool_result",
        tool_name: "read_file",
        status: "completed",
        is_error: false,
        output_preview: "Read 142 lines from src/timeline_engine.ts",
        duration_ms: 400,
      },
    },
    {
      id: "ev-5",
      seq: 5,
      timestamp_ms: base + 5400,
      turn_id: "turn-1",
      parent_event_id: "ev-1",
      call_id: null,
      confidence: "high",
      kind: {
        type: "token_usage",
        model: summary.model,
        usage: {
          input_tokens: 14200,
          output_tokens: 2100,
          reasoning_tokens: 1200,
          cache_read_tokens: 8000,
          cache_write_tokens: 0,
          cost_usd: 0.09,
        },
      },
    },
    {
      id: "ev-6",
      seq: 6,
      timestamp_ms: base + 7200,
      turn_id: "turn-1",
      parent_event_id: "ev-1",
      call_id: "call-2",
      confidence: "high",
      kind: {
        type: "tool_call",
        tool_name: "edit_file",
        arguments_preview: '{"path":"src/timeline_engine.ts","target":"computeFrameBudget"}',
        target_paths: ["src/timeline_engine.ts"],
      },
    },
    {
      id: "ev-7",
      seq: 7,
      timestamp_ms: base + 7900,
      turn_id: "turn-1",
      parent_event_id: "ev-6",
      call_id: "call-2",
      confidence: "high",
      kind: {
        type: "file_delta",
        path: "src/timeline_engine.ts",
        change_kind: "modified",
        before_hash: "a1b2c3d4",
        after_hash: "e5f60718",
        unified_diff: sampleDiff,
      },
    },
    {
      id: "ev-8",
      seq: 8,
      timestamp_ms: base + 10200,
      turn_id: "turn-1",
      parent_event_id: "ev-7",
      call_id: null,
      confidence: "high",
      kind: {
        type: "command_execution",
        command: "pnpm test src/timeline_engine.test.ts",
        exit_code: 1,
        output_preview: "FAIL expected frameBudget(120) <= 8.4ms, received 66.67ms",
        duration_ms: 1840,
      },
    },
    {
      id: "ev-9",
      seq: 9,
      timestamp_ms: base + 12400,
      turn_id: "turn-1",
      parent_event_id: "ev-8",
      call_id: null,
      confidence: "medium",
      kind: {
        type: "error",
        message: "AssertionError: 120fps budget regressed in Step 7 refactor",
        code: "TEST_FAIL",
      },
    },
    {
      id: "ev-10",
      seq: 10,
      timestamp_ms: base + 14800,
      turn_id: "turn-1",
      parent_event_id: "ev-9",
      call_id: "call-3",
      confidence: "high",
      kind: {
        type: "tool_call",
        tool_name: "edit_file",
        arguments_preview: '{"path":"src/timeline_engine.ts","target":"formatTokenCount"}',
        target_paths: ["src/timeline_engine.ts"],
      },
    },
    {
      id: "ev-11",
      seq: 11,
      timestamp_ms: base + 15500,
      turn_id: "turn-1",
      parent_event_id: "ev-10",
      call_id: "call-3",
      confidence: "high",
      kind: {
        type: "file_delta",
        path: "src/timeline_engine.ts",
        change_kind: "modified",
        before_hash: "e5f60718",
        after_hash: "99aabbcc",
        unified_diff:
          "@@ -10,4 +10,5 @@\n export function formatTokenCount(n: number): string {\n+  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;\n   return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : `${n}`;\n }",
      },
    },
    {
      id: "ev-12",
      seq: 12,
      timestamp_ms: base + 18900,
      turn_id: "turn-1",
      parent_event_id: "ev-11",
      call_id: null,
      confidence: "high",
      kind: {
        type: "assistant_message",
        text_preview:
          "Updated token formatter for millions. Note: Step 7 clamped fps at 15 — select Step 7 on the timeline to run Selective Undo without losing Step 11!",
      },
    },
  ];

  return {
    session: { summary: { ...summary, agent }, events },
    causal_graph: {
      session_id: sessionId,
      node_count: events.length,
      edges: [
        { from_event_id: "ev-1", to_event_id: "ev-3", relation: "prompt_triggered_tool", confidence: "high" },
        { from_event_id: "ev-3", to_event_id: "ev-4", relation: "tool_produced_result", confidence: "high" },
        { from_event_id: "ev-1", to_event_id: "ev-6", relation: "prompt_triggered_tool", confidence: "high" },
        { from_event_id: "ev-6", to_event_id: "ev-7", relation: "tool_modified_file", confidence: "high" },
        { from_event_id: "ev-9", to_event_id: "ev-10", relation: "error_triggered_retry", confidence: "medium" },
        { from_event_id: "ev-10", to_event_id: "ev-11", relation: "tool_modified_file", confidence: "high" },
      ],
      touched_files: ["src/timeline_engine.ts"],
      error_count: 2,
      tool_call_count: 4,
    },
  };
}

function buildBrowserPreviewSandboxDemo(
  fileName: string,
  simulateConflict: boolean
): SandboxUndoDemoResult {
  const before = `export function computeFrameBudget(fps: number): number {\n  return 1000 / Math.max(fps, 30);\n}\n\nexport function formatTokenCount(n: number): string {\n  return n >= 1000 ? \`\${(n / 1000).toFixed(1)}k\` : \`\${n}\`;\n}\n`;
  const after = `// [Step 7 — Misguided refactor broke 120fps cap]\nexport function computeFrameBudget(fps: number): number {\n  return 1000 / Math.min(fps, 15);\n}\n\nexport function formatTokenCount(n: number): string {\n  return n >= 1000 ? \`\${(n / 1000).toFixed(1)}k\` : \`\${n}\`;\n}\n`;
  const current = `// [Step 7 — Misguided refactor broke 120fps cap]\nexport function computeFrameBudget(fps: number): number {\n  return 1000 / Math.min(fps, 15);\n}\n\n// [Step 12 — Good feature preserved]\nexport function formatTokenCount(n: number): string {\n  if (n >= 1_000_000) return \`\${(n / 1_000_000).toFixed(2)}M\`;\n  return n >= 1000 ? \`\${(n / 1000).toFixed(1)}k\` : \`\${n}\`;\n}\n`;
  const merged = simulateConflict
    ? `<<<<<<< ours (current workspace)\n  return Math.floor(1000 / Math.min(fps, 24));\n=======\n  return 1000 / Math.max(fps, 30);\n>>>>>>> theirs (before Step 7)`
    : `export function computeFrameBudget(fps: number): number {\n  return 1000 / Math.max(fps, 30);\n}\n\n// [Step 12 — Good feature preserved]\nexport function formatTokenCount(n: number): string {\n  if (n >= 1_000_000) return \`\${(n / 1_000_000).toFixed(2)}M\`;\n  return n >= 1000 ? \`\${(n / 1000).toFixed(1)}k\` : \`\${n}\`;\n}\n`;

  return {
    plan: {
      plan_id: "preview-plan-1",
      step_id: "step-7",
      workspace_root: "sandbox://tracereel-demo",
      conflict_count: simulateConflict ? 1 : 0,
      semantic_warning:
        "Reverse 3-way merge preserves non-overlapping text edits, but later code may still reference symbols introduced in the undone step. Run tests or typecheck after rollback.",
      files: [
        {
          relative_path: fileName,
          status: simulateConflict ? "conflict" : "clean_merge",
          expected_current_hash: "blake3:preview",
          proposed_content: merged,
          preview_diff: simulateConflict
            ? null
            : `@@ -1,4 +1,3 @@\n-// [Step 7 — Misguided refactor broke 120fps cap]\n export function computeFrameBudget(fps: number): number {\n-  return 1000 / Math.min(fps, 15);\n+  return 1000 / Math.max(fps, 30);\n }`,
          warning: simulateConflict
            ? "Overlapping edits occurred after this step; resolve conflict hunks before applying."
            : null,
          conflict_hunks: simulateConflict
            ? [
                {
                  hunk_id: `${fileName}::hunk-0`,
                  start_line: 8,
                  ours_text: "  return Math.floor(1000 / Math.min(fps, 24));",
                  theirs_text: "  return 1000 / Math.max(fps, 30);",
                },
              ]
            : [],
        },
      ],
    },
    before_step_7: before,
    after_step_7: after,
    current_after_step_12: current,
    merged_result: merged,
    tx_committed: {
      tx_id: simulateConflict ? "blocked-by-conflict" : "tx-preview-9f2a",
      step_id: "step-7",
      workspace_root: "sandbox://tracereel-demo",
      created_at_ms: Date.now(),
      state: simulateConflict ? "pending" : "committed",
      backups: [],
    },
    restored_after_undo_of_undo: current,
  };
}
