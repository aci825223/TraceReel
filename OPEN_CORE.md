# TraceReel Open-Core Model & Licensing Boundary

TraceReel follows a transparent **Open-Core** model designed around one simple rule:

> **Everything an individual developer needs for local multi-agent recording, causal timeline debugging, selective step undo, and offline redacted HTML replay is — and will remain — 100% Open Source under the [MIT License](./LICENSE).**

Local-first safety tools touch your real source tree and local agent databases. You should always be able to audit every line of code that reads your workspace or writes a rollback.

---

## 1. Open Source — `TraceReel Core & Local Studio` (MIT License)

**100% of the code in this repository** (`github.com/aci825223/TraceReel`) is open source under the permissive **MIT License**:

| Module | Location | Scope |
| :--- | :--- | :--- |
| **Pure Rust Core Engine** | [`crates/tracereel-core`](./crates/tracereel-core) | Unified event model, zero-proxy read-only adapters for **Antigravity, T3 Code, Codex, OpenCode, Claude Code**, historical tool-call diff synthesizer (`patch_synth`), BLAKE3 + Zstd Content-Addressed Storage (CAS), SQLite WAL revision index, OS-native FS Watcher (`ReadDirectoryChangesW` / `FSEvents`), Causal DAG + confidence-graded live attribution fusion, Reverse 3-Way Merge selective undo (single & multi-file), conflict hunk parser/resolver, TOCTOU live-hash guard, Undo-of-Undo transaction recovery, and deterministic secret redactor + standalone offline HTML exporter. |
| **Headless CLI** | [`crates/tracereel-cli`](./crates/tracereel-cli) | `discover`, `inspect`, `snapshot`, `bench`, and `export` commands for terminal workflows, scripts, and reproducible performance benchmarks. |
| **Local Desktop Workbench** | [`apps/desktop`](./apps/desktop) | Native **Tauri v2 + React 19** desktop studio for Windows (`x64` / `ARM64`), macOS (`Apple Silicon` / `Intel`), and Linux (`x64` / `ARM64`): 120fps 3-track Canvas NLE timeline, virtualized event stream, Diff workbench, interactive conflict hunk resolver, `Ctrl+K` command palette, native folder picker, `zh-CN` / `EN` i18n, and Light/Dark themes. |

---

## 2. Closed Source / Commercial — `TraceReel Pro & Team` (Separate Private Modules)

To sustainably fund long-term maintenance and full-time engineering without compromising the free local product, future team, cloud, and enterprise extensions live outside this public repository under a commercial license:

| Planned Commercial Module | Target User | What It Adds on Top of Open-Core |
| :--- | :--- | :--- |
| **Cloud Replay Hub & GitHub PR Bot** | Teams & Engineering Orgs | One-click encrypted hosted replay links, automatic interactive TraceReel timeline comments on Pull Requests, workspace retention policies, and team RBAC. |
| **Multi-Agent Swarm Distributed Tracing & Model Eval** | Heavy Multi-Agent Teams | Cross-worktree and cross-machine orchestration timelines, side-by-side trajectory diffing (e.g., Codex vs. Claude Code vs. Gemini on the same task), and automated cost/failure-rate model benchmarking. |
| **Enterprise DLP & Runaway Token Circuit Breaker** | Security-Sensitive Teams | Custom organization redaction rules (internal domains, customer PII, custom secret formats), automated pause/kill-switch when an agent loops and burns budget, SSO/SAML, and compliance audit archives. |
| **TraceReel Intelligence (AI Root-Cause Copilot)** | Pro / Team | Automated natural-language root-cause summary explaining *why* a step diverged, plus one-click generation of minimal reproducible regression tests from failed agent runs. |

---

## 3. Guarantees to the Open-Source Community

1. **No Bait-and-Switch**: Existing MIT features in `tracereel-core`, `tracereel-cli`, and `apps/desktop` will never be moved behind a paywall or crippled with artificial limits (no caps on local sessions, local snapshots, or local selective undos).
2. **Zero Telemetry in Open-Core**: The open-source desktop app and CLI run 100% locally with zero mandatory sign-in and zero background phone-home.
3. **Clear Boundary**: No proprietary binaries or obfuscated blobs are ever mixed into this MIT repository.
