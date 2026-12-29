# TraceReel

> **Flight Recorder, Causal Timeline & Selective Step Undo for AI Coding Agents.**

TraceReel captures what autonomous coding agents actually do across your workspace—turning opaque 20-minute agent runs into a scrubbable multi-track movie timeline with **verifiable causal attribution** and **non-destructive selective step rollback**.

Instead of staring at a 40-file `git diff` after an agent breaks something on step 7 while writing good code in steps 8–12, TraceReel lets you:
1. **Scrub the causal timeline** across prompts, reasoning turns, tool calls, shell commands, token burn, and exact file deltas.
2. **Trace why every line changed** back to the triggering prompt, error, or tool call—with explicit confidence grading.
3. **Selectively undo step 7 while keeping steps 8–12**, powered by reverse 3-way merge, dry-run conflict preview, transaction logs, and one-click undo-of-undo.

---

## Priority Agent Support (Phase 1)

| Agent | Storage Source | Integration Mode | Status |
| :--- | :--- | :--- | :--- |
| **Codex** | `~/.codex/sessions/**/*.jsonl` | Native JSONL adapter + cursor tailing | P0 (Implemented in core) |
| **OpenCode** | `~/.local/share/opencode/opencode.db` | Read-only SQLite WAL adapter (`session_v2`, `session_message`, `session_part`) | P0 (Implemented in core) |
| **T3 Code / Antigravity** | `~/.t3/userdata/statev2.sqlite` | Read-only SQLite WAL adapter (`orchestration_v2_projection_*`) | P0 (Implemented in core) |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` | Native JSONL adapter + cost/usage parser | P0 (Implemented in core) |

---

## Architecture Overview

```text
TraceReel/
├── crates/
│   ├── tracereel-core/        # Pure Rust engine (zero UI dependencies)
│   │   ├── src/model.rs       # Unified TraceReel Event & Session Schema
│   │   ├── src/snapshot/      # BLAKE3 + Zstd Content-Addressed Store (CAS) + FS baseline
│   │   ├── src/adapters/      # Real local adapters: Codex, OpenCode, T3 Code/Antigravity, Claude Code
│   │   ├── src/causal/        # Causal DAG builder & confidence-graded attribution
│   │   └── src/rollback/      # Reverse 3-way merge, dry-run preview & transactional rollback
│   └── tracereel-cli/         # CLI for session discovery, replay inspection & benchmarks
└── apps/
    └── desktop/               # Tauri v2 + React + TypeScript + Canvas NLE Timeline
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the full technical design, verified local storage schemas, safety invariants, and benchmark targets.

---

## Quick Start

### Core Engine & CLI
```bash
# Discover real local sessions across Codex, OpenCode, T3 Code/Antigravity, and Claude Code
cargo run -p tracereel-cli -- discover

# Inspect a session timeline by source & session ID
cargo run -p tracereel-cli -- inspect --agent codex --limit 20

# Run core engine unit & safety tests
cargo test --workspace
```

### Desktop App (Tauri v2)
```bash
cd apps/desktop
pnpm install
pnpm tauri dev
```

---

## Open-Core Roadmap

- **Open Source Core (`tracereel-core` + local desktop)**: Local CAS shadow snapshot engine, unified multi-agent adapters, causal timeline viewer, and safe transactional selective undo.
- **Pro (Planned)**: Redacted interactive HTML/MP4 replay export for PR reviews, cross-session search, runaway token-burn circuit breaker, and multi-model side-by-side trajectory comparison.
