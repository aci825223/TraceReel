<div align="center">

# TraceReel

**Flight Recorder, 120fps Causal Timeline & Selective Step Undo for AI Coding Agents.**

*Turn chaotic 20-minute multi-agent runs into a scrubbable code movie — and surgically undo Step 7 without losing Steps 8–12.*

[English](./README.md) · [简体中文](./README.zh-CN.md) · [Open-Core Boundary](./OPEN_CORE.md) · [Architecture](./ARCHITECTURE.md)

[![Rust](https://img.shields.io/badge/Core-Rust%20%2B%20SQLite%20WAL-orange?style=flat-square)](#architecture)
[![Tauri v2](https://img.shields.io/badge/Desktop-Tauri%20v2%20%2B%20React%2019-blue?style=flat-square)](#step-by-step-usage-guide)
[![Platforms](https://img.shields.io/badge/OS-Windows%20%7C%20macOS%20%7C%20Linux-555?style=flat-square)](#1-install-or-build)
[![License: MIT](https://img.shields.io/badge/Open%20Core-MIT%20License-green?style=flat-square)](./LICENSE)

</div>

---

## What Is TraceReel?

Modern software development is shifting from single-line autocomplete to **autonomous multi-agent coding**: you hand a task to **Codex**, **Claude Code**, **OpenCode**, **Antigravity**, or **T3 Code**, step away for 15 minutes, and come back to 40 executed commands and 18 modified files.

**TraceReel** is a **local-first flight recorder, non-linear video editor (NLE) causal timeline, and surgical step-rollback workbench** built in **Rust + Tauri v2**. It reads your local agent sessions directly (zero proxy, read-only), records real-time workspace file snapshots outside `.git`, links every prompt/command/error/file edit into a scrubbable 120fps timeline, and lets you pluck out a single bad step via **Reverse 3-Way Merge** without throwing away later good work.

---

## The 4 Real Pain Points of Multi-Agent Coding Today

1. **`git diff` shows the final wreckage — zero causality**
   When an agent touches 18 files across 40 shell commands, `git diff` only shows the final +1,200 / -600 lines. You cannot see *which* prompt triggered a bad refactor, *which* failing test sent the agent into an endless retry loop, or where it burned 200k tokens doing nothing useful.
2. **The "Step 7 broke it, Steps 8–12 are gold" trap**
   Every heavy AI coding user hits this: in **Step 7**, the agent accidentally broke a core config or frame-rate routine; in **Steps 8–12**, it implemented an awesome new feature. Both `git reset` and built-in agent Rewind/Checkpoint are **all-or-nothing** — rolling back to Step 6 wipes out Steps 8–12 along with the bug.
3. **5 Agents, 5 Isolated Silos (and `.git` pollution)**
   Most builders juggle multiple tools (**Antigravity**, **T3 Code**, **Codex**, **OpenCode**, **Claude Code**). Each one stores logs in a different local format (SQLite WAL databases, JSONL rollouts, brain transcripts). Worse, naive checkpoint tools create shadow Git commits or touch your staging index, polluting your real Git history.
4. **Reviewing or sharing an AI debugging run is painful and risky**
   Pasting 3,000 lines of raw logs into a GitHub PR or issue is unreadable, while sharing raw local transcripts risks leaking `sk-` / `ghp_` / `Bearer` secrets or `C:\Users\<name>\` local paths.

---

## How TraceReel Solves Them & Core Advantages

| Capability | `git diff` / `git reset` | Built-in Agent Rewind | Cloud LLM Tracers (LangSmith / Langfuse) | **TraceReel** |
| :--- | :---: | :---: | :---: | :---: |
| Unified support for Antigravity, T3 Code, Codex, OpenCode & Claude Code | No | Single agent only | Requires SDK / proxy | **Native local read-only, zero proxy** |
| 120fps 3-track scrubbable causal timeline | No | No | Log/tree tables | **Canvas NLE + Bézier causal arcs** |
| Selective Step Undo (undo Step 7, keep Steps 8–12) | Manual `git revert` (commits only) | Full rewind only | No | **Reverse 3-way merge + conflict hunk picker** |
| Zero `.git` pollution | Mutates `.git` | Often uses shadow git | N/A | **Isolated BLAKE3 + Zstd CAS + SQLite WAL** |
| Interactive offline redacted HTML replay export | No | No | Hosted SaaS link | **100% offline single-file HTML** |
| Desktop footprint & privacy | CLI | IDE-bound | Cloud upload | **3.09 MiB Tauri v2 · 100% local** |

### Core Engineering Advantages
- **Ultra-Light Native Architecture**: Pure Rust core (`tracereel-core`) + Tauri v2 desktop studio (**3.09 MiB** Windows NSIS installer, zero Electron bloat, `< 100 MB` RAM).
- **Zero-`.git`-Pollution Real-Time Shadow Black Box**: OS-native filesystem watcher (`ReadDirectoryChangesW` on Windows / `FSEvents` on macOS / `inotify` on Linux) + **BLAKE3 + Zstd CAS** + **SQLite WAL** index. Automatically fuses live file revisions onto your running agent timeline with **honest confidence grading (`High` / `Medium` / `Low`)** — never hallucinating causal links when concurrent agents or humans edit simultaneously.
- **Historical Diff Synthesis**: Automatically reconstructs Unified Diffs from tool-call arguments (`apply_patch`, `Edit`, `MultiEdit`, `replace_file_content`, `write_file`) across historical Codex, Claude Code, OpenCode, and Antigravity sessions even if live recording wasn't turned on.
- **Transactional Safety Guarantees (Zero Silent Overwrites)**:
  - Full in-memory **Dry-Run** reverse 3-way merge preview before touching disk;
  - **Interactive Conflict Hunk Resolver** (`Keep Later` / `Revert Step` / `Keep Both`) for overlapping edits, plus atomic **multi-file batch undo**;
  - Live **BLAKE3 TOCTOU hash verification** immediately before write (aborts safely if you edited the file in your IDE concurrently);
  - Pre-rollback CAS backup + **one-click Undo-of-Undo**.
- **Deterministic Offline Redaction**: Strips `sk-`, `sk-ant-`, `sk-proj-`, `ghp_`, `github_pat_`, `AIza`, `AKIA`, `xoxb-`, JWTs, `Bearer` headers, key-value secrets, and local user home paths into a zero-CDN interactive `.html` replay.

---

## Verified Release Benchmarks (`tracereel-cli bench`)

Measured in release mode on Windows (`cargo run --release -p tracereel-cli -- bench --iterations 500`):

| Metric | Verified Result |
| :--- | :--- |
| **CAS Storage Savings** (BLAKE3 dedup + Zstd level 3) | **93.89%** (800,945 B raw → 48,950 B stored) |
| **Snapshot Write Latency** (CAS + SQLite WAL index) | **P50 = 2.01 ms** · **P95 = 2.56 ms** |
| **Selective Undo Stress Suite** (non-overlapping reverse 3-way merge) | **25 / 25 passed** |
| **TOCTOU Concurrent-Edit Guard** (abort on live hash mismatch) | **25 / 25 safely blocked** (0 silent overwrites) |
| **Lossless Undo-of-Undo** (restore from pre-rollback CAS backup) | **25 / 25 byte-identical restore** |

---

## Open-Core Classification (Open Source vs. Closed Source)

TraceReel uses an honest **Open-Core** architecture. **Every single line of code in this repository is 100% Open Source under the [MIT License](./LICENSE)** so individual developers can audit every byte that touches their workspace. See [OPEN_CORE.md](./OPEN_CORE.md) for the full policy.

| Tier | License | Included Capabilities |
| :--- | :--- | :--- |
| **TraceReel Core & Local Studio** *(This Repository)* | **Open Source (MIT)** | • `crates/tracereel-core`: Full Rust engine (5-agent read-only adapters, historical diff synthesis, BLAKE3+Zstd CAS, SQLite WAL, OS FS Watcher, Causal DAG + live attribution, Reverse 3-way merge single/multi-file undo, conflict hunk resolver, TOCTOU guard, Undo-of-Undo, deterministic redactor & standalone offline HTML export)<br>• `crates/tracereel-cli`: Full headless CLI (`discover`, `inspect`, `snapshot`, `bench`, `export`)<br>• `apps/desktop`: Complete local Tauri v2 desktop workbench (120fps timeline, `Ctrl+K` search, native folder picker, `zh-CN` / `EN`, Light/Dark mode, cross-platform installers) |
| **TraceReel Pro & Team** *(Separate Private Modules · Commercial)* | **Closed Source (Commercial)** | • **Cloud Replay Hub & GitHub PR Bot**: Encrypted hosted replay links, auto-posted interactive timeline comments on Pull Requests, team RBAC & retention<br>• **Multi-Agent Swarm Distributed Tracing & Model Eval**: Cross-worktree/cross-machine timelines, side-by-side model trajectory diffing (Codex vs. Claude vs. Gemini)<br>• **Enterprise DLP & Runaway Token Circuit Breaker**: Organization-level redaction rules, automatic loop/budget kill-switch, SSO/SAML & audit logs<br>• **TraceReel Intelligence**: AI root-cause narrator & one-click regression test generation from failed runs |

> **Commitment**: Everything an individual developer needs for local recording, debugging, selective undo, and offline HTML export will **always** stay free and MIT open source.

---

## Step-by-Step Usage Guide

### 1. Install or Build

#### Option A: Download Prebuilt Installers ([GitHub Releases](https://github.com/aci825223/TraceReel/releases))
Our GitHub Actions release pipeline builds native installers for 6 targets:
- **Windows x64 (`AMD64` — Intel & AMD 64-bit CPUs)**: `*_x64-setup.exe` / `*_x64_en-US.msi`
- **Windows ARM64** (Snapdragon X): `*_arm64-setup.exe` / `.msi`
- **macOS Apple Silicon** (M1–M4): `*_aarch64.dmg`
- **macOS Intel**: `*_x64.dmg`
- **Linux x64 / AMD64 & ARM64**: `.deb`, `.rpm`, `.AppImage`

#### Option B: Build from Source
Prerequisites: **Rust (`stable`)**, **Node.js 20+**, **pnpm**.
```bash
git clone https://github.com/aci825223/TraceReel.git
cd TraceReel

# Run all core unit & integration tests
cargo test --workspace

# Run reproducible release benchmark
cargo run --release -p tracereel-cli -- bench --iterations 500

# Launch the native Tauri v2 desktop workbench
cd apps/desktop
pnpm install
pnpm tauri dev
```

---

### 2. Four Everyday Workflows

#### Workflow 1 — Turn On the Black Box Before Letting an Agent Run
1. Click the crimson **`● Start Recording Workspace`** button in the top-right bar (or **`● REC`** directly beside Play on the timeline).
2. Pick your project directory in the native OS folder dialog. TraceReel immediately takes an isolated BLAKE3 baseline into `<project>/.tracereel/` (zero `.git` changes).
3. Toggle **`Live Tail`** on the timeline controls and let **Codex / Claude Code / OpenCode / Antigravity / T3 Code** code normally. Every file edit is captured in ~2 ms and fused live onto Track 3.

#### Workflow 2 — 15-Second Postmortem When Something Breaks
1. Press **`Ctrl+K`** (or browse the left workspace sidebar) to open any historical or active session across all 5 agents.
2. Scrub the **3-Track 120fps Canvas Timeline**:
   - **Track 1**: User prompts, reasoning, assistant responses
   - **Track 2**: Tool calls, shell commands, error spikes, and token-burn bars
   - **Track 3**: Workspace file pulses (both native and live CAS-fused)
3. Press **`E`** to jump straight to each error and trace the glowing Bézier causal arcs back to the originating prompt or edit.

#### Workflow 3 — Surgical Selective Step Undo (Undo Step 7, Keep Steps 8–12)
1. Click the offending step on Track 3 — or open the **`Live Snapshots`** tab and select multiple revisions for an atomic multi-file batch undo.
2. Click **Selective Undo** to inspect the Dry-Run reverse 3-way merge plan.
3. If later edits touched the same line, resolve each hunk interactively (**`Keep Later`** / **`Revert Step`** / **`Keep Both`**) right inside the modal.
4. Click **Confirm Write**. TraceReel verifies live BLAKE3 hashes (TOCTOU guard), backs up current files, writes atomically, and leaves a **one-click Undo Rollback** safety switch.

#### Workflow 4 — Export a Safe, Offline Interactive HTML Replay
1. Click **Export Replay** in the top bar.
2. Verify **Scrub API Keys & Secrets** and **Mask Local Paths** are enabled.
3. Save the single `.html` file and open it in any browser — or drop it into a PR review, bug report, or engineering portfolio.

---

### 3. Keyboard Shortcuts & CLI Reference

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause causal timeline playback (`1x` / `2x` / `5x`) |
| `←` / `→` | Step backward / forward one event |
| `E` | Jump to next error / failed command |
| `F` | Jump to next file change |
| `Ctrl+K` (`Cmd+K`) | Open global Command Palette (instant search across all sessions) |

```bash
# Discover sessions across all 5 local agents
cargo run -p tracereel-cli -- discover

# Inspect a session timeline & causal edges in terminal
cargo run -p tracereel-cli -- inspect --agent t3code --events 25

# Export a redacted offline interactive HTML replay via CLI
cargo run -p tracereel-cli -- export --agent t3code --output ./replay.html
```

---

## Supported Local Agents

| Agent | Local Data Source | Access Mode |
| :--- | :--- | :--- |
| **Antigravity** | `~/.gemini/antigravity/conversation_summaries.db` + `brain/*/transcript.jsonl` | Read-only SQLite + JSONL |
| **T3 Code** | `~/.t3/userdata/statev2.sqlite` (`orchestration_v2_projection_*`) | Read-only SQLite WAL |
| **Codex** | `~/.codex/sessions/**/*.jsonl` | Native JSONL + `apply_patch` Diff synth |
| **OpenCode** | `~/.local/share/opencode/opencode.db` (`session_v2`, `session_message`, `session_part`) | Read-only SQLite WAL + Diff synth |
| **Claude Code** | `~/.claude/projects/**/*.jsonl` | Native JSONL + `Edit`/`MultiEdit` Diff synth |

---

## Architecture

```text
TraceReel/
├── crates/
│   ├── tracereel-core/        # Pure Rust engine (zero UI dependencies)
│   │   ├── src/adapters/      # Antigravity, T3 Code, Codex, OpenCode, Claude Code + patch_synth
│   │   ├── src/snapshot/      # BLAKE3 + Zstd Content-Addressed Store (CAS)
│   │   ├── src/storage/       # SQLite WAL revision metadata index
│   │   ├── src/watcher/       # OS-native FS Watcher + debouncer + overflow rescan
│   │   ├── src/causal/        # Causal DAG + confidence-graded live attribution fusion
│   │   ├── src/rollback/      # Reverse 3-way merge + conflict hunk resolver + TOCTOU + Undo-of-Undo
│   │   └── src/export/        # Deterministic secret redactor + standalone HTML exporter
│   └── tracereel-cli/         # Headless CLI (discover, inspect, snapshot, bench, export)
└── apps/
    └── desktop/               # Tauri v2 + React 19 + BoardUI + 120fps Canvas NLE Workbench
```

Read [ARCHITECTURE.md](./ARCHITECTURE.md) for the complete systems specification and safety invariants.

---

## License

MIT License — see [LICENSE](./LICENSE) and [OPEN_CORE.md](./OPEN_CORE.md).
