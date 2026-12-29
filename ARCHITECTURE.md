# TraceReel Architecture Specification

> Version: `0.1.0-draft`  
> Stack: **Rust (Cargo Workspace) + Tauri v2 + React / TypeScript + SQLite (WAL) + BLAKE3 / Zstd**

---

## 1. Design Philosophy & Non-Negotiable Invariants

TraceReel is engineered around two complementary pillars:
1. **Product Delight**: A 120fps non-linear-editor (NLE) causal timeline that makes a 20-minute AI coding agent run understandable in 15 seconds.
2. **Systems Reliability**: Zero-pollution shadow snapshots, honest confidence-graded causal attribution, and transactional selective rollback that **never silently overwrites or loses user work**.

### Core Safety Invariants
1. **Zero `.git` Pollution**: TraceReel never mutates the user's `.git` index, refs, stash, or hooks without explicit opt-in. All snapshots live in isolated local storage (`.tracereel/` or app data dir).
2. **Honest Attribution (No Hallucinated Links)**: When concurrent agents or manual human edits make attribution ambiguous, TraceReel explicitly downgrades confidence (`High` → `Medium` → `Low / Ambiguous`) and preserves multi-candidate links rather than guessing.
3. **Dry-Run Before Mutation**: Every selective rollback computes a full in-memory reverse 3-way merge plan first, classifies every file/hunk (`Clean`, `Conflict`, `ModifiedSince`, `Deleted`, `BinaryUnsupported`), and requires confirmation when conflicts exist.
4. **Transactional Write + Undo-of-Undo**: Before touching the workspace, TraceReel captures a pre-rollback snapshot, persists a rollback transaction log, re-verifies current file BLAKE3 hashes against TOCTOU races, performs same-directory temp-file atomic replacement, and supports one-click **Undo Rollback**.
5. **Read-Only Ingestion of Agent Databases**: SQLite stores belonging to live agents (OpenCode, T3 Code) are always opened with `SQLITE_OPEN_READ_ONLY` + busy timeout so TraceReel never blocks or corrupts an active agent session.

---

## 2. Repository & Crate Architecture

```text
TraceReel/
├── Cargo.toml                         # Rust workspace root
├── ARCHITECTURE.md                    # This document
├── crates/
│   ├── tracereel-core/                # Pure Rust library (no Tauri/UI deps)
│   │   ├── src/model.rs               # Unified Event, Session, TokenUsage, Confidence types
│   │   ├── src/snapshot/              # BLAKE3 + Zstd CAS + manifest + SQLite metadata
│   │   ├── src/adapters/              # Multi-agent log & DB ingestion
│   │   │   ├── codex.rs               # ~/.codex/sessions/**/*.jsonl
│   │   │   ├── opencode.rs            # ~/.local/share/opencode/opencode.db
│   │   │   ├── t3code.rs              # ~/.t3/userdata/statev2.sqlite
│   │   │   └── claude_code.rs         # ~/.claude/projects/**/*.jsonl
│   │   ├── src/causal/                # Causal DAG construction & confidence attribution
│   │   └── src/rollback/              # Reverse 3-way merge + transactional applier
│   └── tracereel-cli/                 # Headless CLI for discovery, inspection & benchmarks
└── apps/
    └── desktop/                       # Tauri v2 + React + TS + Canvas NLE Timeline UI
        ├── src/                       # React UI (Timeline, Diff Viewer, Rollback Modal)
        └── src-tauri/                 # Thin IPC bridge into tracereel-core
```

---

## 3. Unified Event Protocol (`tracereel-core::model`)

Every heterogeneous agent log is normalized into an append-only stream of `TraceEvent` records belonging to a `TraceSession`.

### `AgentKind` (Phase 1 Priority)
- `Codex`
- `OpenCode`
- `T3Code` (covers T3 Code orchestrator + Antigravity / Codex / Claude providers routed inside T3)
- `ClaudeCode`

### `EventKind`
- `SessionMeta` — session start, workspace root (`cwd`), model, version, title
- `UserPrompt` — human instruction / turn trigger
- `AssistantMessage` — assistant visible text output
- `Reasoning` — thinking / reasoning summary or duration
- `ToolCall` — structured tool invocation (`call_id`, `tool_name`, `arguments`, inferred target paths)
- `ToolResult` — tool completion (`call_id`, `status`, `output_preview`, `is_error`, `duration_ms`)
- `CommandExecution` — shell command (`command`, `exit_code`, `output_preview`, `duration_ms`)
- `FileDelta` — observed file change (`path`, `change_kind`, `before_hash`, `after_hash`, optional `unified_diff`)
- `TokenUsage` — token counters (`input`, `output`, `reasoning`, `cache_read`, `cache_write`, `cost_usd`)
- `Checkpoint` — explicit agent or snapshot checkpoint marker
- `SubagentSpawn` — delegation to a child agent / thread
- `Error` — runtime failure, retry, or tool error

### `AttributionConfidence`
- `High` — explicit `tool_call_id` / native `file_change` record / hook boundary on exclusive workspace
- `Medium` — file path in tool arguments + `cwd` + narrow timestamp window match
- `Low` — concurrent agent or manual user edit within window (ambiguous; preserves candidate list)

---

## 4. Verified Local Agent Schemas (Empirical Ground Truth)

Rather than guessing formats, TraceReel's Phase 1 adapters are built directly against real local storage structures verified on Windows:

### 4.1 Codex (`~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl`)
- **Format**: Append-only JSONL with top-level `{ timestamp, ordinal, type, payload }`.
- **Key record types**:
  - `session_meta`: `payload.session_id` / `payload.id`, `payload.cwd`, `payload.model_provider`, `payload.cli_version`.
  - `turn_context`: `payload.turn_id`, `payload.cwd`, `payload.model`, `payload.effort`.
  - `response_item`:
    - `payload.type == "message"`: `role`, `content[].text`.
    - `payload.type == "reasoning"`: `summary`, `encrypted_content`.
    - `payload.type == "function_call"` / `"custom_tool_call"`: `call_id`, `name`, `arguments` or `input`, `status`.
    - `payload.type == "function_call_output"` / `"custom_tool_call_output"`: `call_id`, `output`.
  - `token_usage_record`: `payload.model`, `payload.usage.{input_tokens, cached_input_tokens, output_tokens, reasoning_output_tokens, total_tokens}`.
  - `event_msg`: `task_started`, `item_completed`, `token_count`, `task_complete` (`duration_ms`).

### 4.2 OpenCode (`~/.local/share/opencode/opencode.db`)
- **Format**: SQLite database in WAL mode.
- **Key tables**:
  - `session_v2`: `id, project_id, directory, title, agent, model, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, summary_additions, summary_deletions, summary_files, time_created, time_updated`.
  - `session_message`: `id, session_id, type` (`user`, `assistant`, `system`, `idle`, `model-switched`, `synthetic`), `seq, time_created, time_updated, data` (JSON).
  - `session_part`: `message_id, session_id, ordinal, type` (`reasoning`, `text`, `tool`), `call_id, time_created, time_updated, data` (JSON with `name`, `executed`, `state.{status, input, content, metadata}`, `time.{created, ran, completed}`).

### 4.3 T3 Code / Antigravity (`~/.t3/userdata/statev2.sqlite`)
- **Format**: SQLite database in WAL mode.
- **Key tables**:
  - `projection_projects`: `project_id, title, workspace_root`.
  - `orchestration_v2_projection_threads`: `thread_id, project_id, title, default_provider, runtime_mode, created_at, updated_at, archived_at, deleted_at`.
  - `orchestration_v2_projection_runs`: `run_id, thread_id, ordinal, provider, status, requested_at, completed_at`.
  - `orchestration_v2_projection_turn_items`: `turn_item_id, thread_id, run_id, node_id, parent_item_id, ordinal, type, status, updated_at, payload_json`.
    - Native item types include `user_message`, `assistant_message`, `reasoning`, `command_execution` (`input`, `output`, `exitCode`), `file_change` (`fileName`, `diffStr`), `dynamic_tool` (`toolName`, `input`, `output`), `file_search`, `subagent` (`subagentId`, `driver`, `childThreadId`), `checkpoint` (`checkpointId`, `files`), `error`.

### 4.4 Claude Code (`~/.claude/projects/<encoded-cwd>/*.jsonl`)
- **Format**: Append-only JSONL per session UUID.
- **Key record types**:
  - `user`: `uuid, parentUuid, timestamp, cwd, sessionId, gitBranch, message.{role, content}` (content may be a prompt string or array containing `tool_result` blocks).
  - `assistant`: `uuid, parentUuid, timestamp, cwd, sessionId, message.{id, model, content: [thinking|text|tool_use], usage: {input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens}}`, `thinkingDurationMs`.
  - `custom-title`: `customTitle, sessionId`.
  - `cost-state`: `totalCostUSD, totalLinesAdded, totalLinesRemoved, modelUsage`.
  - `attachment`: hook events (`hookName, toolUseID, command, exitCode, durationMs`).

---

## 5. Shadow Snapshot Engine (`tracereel-core::snapshot`)

### Content-Addressed Storage (CAS)
- **Hash**: `BLAKE3` (256-bit hex digest), sharded `blobs/<h[0..2]>/<h[2..4]>/<hash>.zst`.
- **Compression**: `Zstd` level 3 (fast write, high ratio on source code).
- **Atomic Blob Writes**: Write to `blobs/.tmp/<uuid>`, sync, rename into place (idempotent if digest already exists).
- **Protected Scope & Ignore Rules**: Respects `.gitignore` + built-in exclusions (`.git/`, `node_modules/`, `target/`, `dist/`, `build/`, `.tracereel/`, `.env*`, files `> 10 MiB`, binary files flagged rather than merged).

### Dual Capture Mode
1. **Passive Watcher Mode**: Establishes baseline snapshot on workspace attach, then uses `notify` (`ReadDirectoryChangesW` on Windows / `FSEvents` on macOS) with 150–300ms per-path debouncing and queue-overflow full directory reconciliation.
2. **Hook / Boundary Mode** *(Phase 2)*: Agent hooks or CLI wrapper emit explicit `PreToolUse` / `PostToolUse` snapshot markers for 100% deterministic step boundaries.

---

## 6. Selective Step Undo (`tracereel-core::rollback`)

Given a target step `S` with file state `A` (immediately before `S`), `B` (immediately after `S`), and `C` (current workspace content):

$$\text{Result} = \text{merge3}(\text{base} = B,\; \text{ours} = C,\; \text{theirs} = A)$$

- **Non-overlapping edits** introduced in steps after `S` are preserved automatically.
- **Overlapping edits** produce structured conflict hunks (`ConflictHunk`) shown in Dry-Run preview; no file is silently overwritten.
- **Transaction Lifecycle**:
  1. `plan_selective_undo(...)` → pure in-memory dry-run (`RollbackPlan`) with expected `current_hash` per file.
  2. `apply_rollback_plan(...)` → persists pre-rollback backup snapshot + transaction record (`Pending`).
  3. Verifies every target file's live BLAKE3 hash still equals `expected_current_hash` (aborts on external concurrent edit).
  4. Writes merged content via same-directory temp file + atomic replace.
  5. Marks transaction `Committed` (or rolls back partially written files on I/O failure).
  6. `undo_rollback(tx_id)` restores the pre-rollback backup snapshot atomically.

---

## 7. Performance & Reliability Targets (Resume Benchmarks)

| Metric | Target |
| :--- | :--- |
| Idle watcher CPU (50k-file repo) | `< 1%` |
| Resident core memory (watcher + 10k-event session) | `< 100 MB` |
| Snapshot write latency under 1,000 events/s burst | `P95 < 500 ms` |
| CAS storage savings vs. full snapshots (continuous coding workload) | `>= 90%` |
| Timeline scrubbing frame budget (LRU snapshot cache) | `< 16 ms` (60–120fps) |
| Fault-injection test (10k random edits + mid-rollback kill) | `0 silent overwrites, 0 lost data` |
