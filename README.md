<div align="center">

# TraceReel

**Flight Recorder, Causal Timeline & Selective Step Undo for AI Coding Agents.**

[English](./README.md) · [简体中文](./README.zh-CN.md) · [Architecture](./ARCHITECTURE.md)

[![Rust](https://img.shields.io/badge/Core-Rust%20%2B%20SQLite%20WAL-orange?style=flat-square)](#architecture)
[![Tauri v2](https://img.shields.io/badge/Desktop-Tauri%20v2%20%2B%20React%2019-blue?style=flat-square)](#quick-start)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](./LICENSE)

</div>

---

## The Problem

You hand a complex task to **Codex**, **Claude Code**, **OpenCode**, **Antigravity**, or **T3 Code**. Fifteen minutes later, the agent has executed 40 commands and modified 18 files—and something subtly broke.

Now you face three painful limits of traditional tools:
1. **`git diff` only shows the final mess**—not *which* prompt, error, or tool call caused line 42 to change, or where the agent spiraled into a retry loop burning 200k tokens.
2. **`git reset` / Agent Rewind is all-or-nothing**—if the agent made a bad refactor in **Step 7** but wrote great code in **Steps 8–12**, rolling back to Step 6 wipes out Steps 8–12 too.
3. **Every AI agent stores logs in a different local silo** (JSONL rollouts, SQLite WAL databases, brain transcripts) with no unified timeline and no `.git`-free shadow snapshot safety net.

---

## What TraceReel Does

TraceReel acts as a **local flight recorder + non-linear video editor (NLE)** for your AI coding agents:

- **Unified 5-Agent Ingestion (Zero Setup)**: Reads real local sessions out of the box from **Antigravity**, **T3 Code**, **Codex**, **OpenCode**, and **Claude Code** (strictly read-only on live SQLite WAL stores).
- **120fps 3-Track Causal Timeline**: Scrub through **Narrative & Thinking**, **Tools & Token Burn**, and **Workspace Files** with Bézier causal arcs linking prompts, errors, retries, and exact file deltas.
- **Zero-`.git`-Pollution Shadow Snapshot Engine**: OS-native filesystem watcher (`ReadDirectoryChangesW` / `FSEvents`) + **BLAKE3 + Zstd Content-Addressed Storage (CAS)** + **SQLite WAL** index captures before/after states automatically and fuses them onto live agent timelines with honest confidence grading (`High` / `Medium` / `Low`).
- **Selective Step Undo (Reverse 3-Way Merge)**: Revert **Step 7** while keeping **Steps 8–12** intact via `merge(base = After S7, ours = Current Disk, theirs = Before S7)`, guarded by:
  - Full in-memory Dry-Run conflict detection (never silently overwrites overlapping edits);
  - Live BLAKE3 **TOCTOU** hash verification before write (aborts safely if you edited the file concurrently);
  - Pre-rollback CAS backup + transaction log + **one-click Undo-of-Undo**.
- **One-Click Redacted Interactive HTML Replay**: Export any session into a 100% offline, single-file interactive timeline HTML (auto-scrubbing API keys, Bearer tokens, JWTs, passwords, and local `C:\Users\<name>\` paths) for PR reviews, debugging postmortems, or portfolio demos.

---

## How TraceReel Compares

| Capability | `git diff` / `git reset` | Agent Built-in Rewind | LLM Cloud Tracers (LangSmith / Langfuse) | **TraceReel** |
| :--- | :---: | :---: | :---: | :---: |
| Works across Codex + Claude Code + OpenCode + Antigravity + T3 Code | No | Single agent only | Needs SDK / proxy | **Native local, zero proxy** |
| Scrubbable NLE multi-track causal timeline | No | No | Log/tree tables | **120fps Canvas + causal arcs** |
| Selective Step Undo (revert Step 7, keep Steps 8–12) | Manual `git revert` (commits only) | Full-state rewind only | No | **Reverse 3-way merge + TOCTOU guard** |
| Never pollutes `.git` history or staging index | Mutates `.git` | Often uses shadow git | N/A | **Isolated BLAKE3+Zstd CAS** |
| Offline single-file redacted HTML replay export | No | No | Hosted SaaS link | **One-click offline HTML** |

---

## Verified Benchmarks (`tracereel-cli bench`)

Measured in release mode on Windows (`cargo run --release -p tracereel-cli -- bench --iterations 500`):

| Metric | Measured Result |
| :--- | :--- |
| **CAS Storage Savings** (BLAKE3 dedup + Zstd level 3) | **93.89%** (800,945 B raw → 48,950 B stored) |
| **Snapshot Write Latency** (CAS + SQLite WAL index) | **P50 = 2.01 ms** · **P95 = 2.56 ms** |
| **Selective Undo Stress Suite** (non-overlapping reverse 3-way merge) | **25 / 25 passed** |
| **TOCTOU Concurrent-Edit Guard** (abort on live hash mismatch) | **25 / 25 blocked safely** (0 silent overwrites) |
| **Lossless Undo-of-Undo** (restore from pre-rollback CAS backup) | **25 / 25 restored identically** |

---

## Supported Agents (Phase 1)

| Agent | Local Data Source | Mode |
| :--- | :--- | :--- |
| **Antigravity** | `~/.gemini/antigravity/conversation_summaries.db` + `brain/*/transcript.jsonl` | Read-only SQLite + JSONL |
| **T3 Code** | `~/.t3/userdata/statev2.sqlite` (`orchestration_v2_projection_*`) | Read-only SQLite WAL |
| **Codex** | `~/.codex/sessions/**/*.jsonl` | Native JSONL parser |
| **OpenCode** | `~/.local/share/opencode/opencode.db` (`session_v2`, `session_message`, `session_part`) | Read-only SQLite WAL |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` | Native JSONL parser |

---

## Architecture

```text
TraceReel/
├── crates/
│   ├── tracereel-core/        # Pure Rust engine (zero UI dependencies)
│   │   ├── src/adapters/      # Antigravity, T3 Code, Codex, OpenCode, Claude Code
│   │   ├── src/snapshot/      # BLAKE3 + Zstd Content-Addressed Store (CAS)
│   │   ├── src/storage/       # SQLite WAL revision metadata index
│   │   ├── src/watcher/       # OS-native FS Watcher + debouncer + overflow rescan
│   │   ├── src/causal/        # Causal DAG + live revision auto-attribution fusion
│   │   ├── src/rollback/      # Reverse 3-way merge + TOCTOU guard + Undo-of-Undo
│   │   └── src/export/        # Deterministic secret redactor + standalone HTML exporter
│   └── tracereel-cli/         # Headless CLI (discover, inspect, snapshot, bench, export)
└── apps/
    └── desktop/               # Tauri v2 + React 19 + BoardUI + 120fps Canvas NLE Workbench
```

Read [ARCHITECTURE.md](./ARCHITECTURE.md) for the full systems design and safety invariants.

---

## Quick Start

### Prerequisites
- **Rust** (`stable` toolchain via `rustup`)
- **Node.js** + **pnpm**

### 1. Run Core Tests & Benchmarks
```bash
cargo test --workspace
cargo run --release -p tracereel-cli -- bench --iterations 500
```

### 2. Discover & Inspect Your Local Agent Sessions via CLI
```bash
# Discover sessions across all 5 supported local agents
cargo run -p tracereel-cli -- discover

# Inspect a session timeline & causal graph
cargo run -p tracereel-cli -- inspect --agent antigravity --events 20

# Export a redacted offline interactive HTML replay
cargo run -p tracereel-cli -- export --agent t3code --output ./replay.html
```

### 3. Launch the Desktop App (Tauri v2)
```bash
cd apps/desktop
pnpm install
pnpm tauri dev
```

---

## Roadmap (Open-Core)

- [x] Multi-agent native ingestion (**Antigravity, T3 Code, Codex, OpenCode, Claude Code**)
- [x] 120fps 3-track Canvas NLE timeline + true virtualized event stream + zh/en i18n
- [x] OS-native Shadow FS Watcher + BLAKE3/Zstd CAS + SQLite WAL index
- [x] Live CAS revision auto-attribution fusion + Session Live Tail
- [x] Reverse 3-way merge Selective Step Undo + TOCTOU guard + Undo-of-Undo
- [x] One-click redacted standalone interactive HTML replay export
- [ ] Pre/Post Tool-Use Agent Hook wrappers for deterministic hard snapshot boundaries
- [ ] Cross-session global search & runaway token-burn circuit breaker
- [ ] Side-by-side multi-model trajectory diffing (e.g., Codex vs. Claude Code on the same task)
