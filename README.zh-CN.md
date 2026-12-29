<div align="center">

# TraceReel

**AI 编程 Agent 的「飞行黑匣子 · 因果电影时间轴 · 选择性单步回滚器」。**

[English](./README.md) · [简体中文](./README.zh-CN.md) · [架构文档](./ARCHITECTURE.md)

[![Rust](https://img.shields.io/badge/Core-Rust%20%2B%20SQLite%20WAL-orange?style=flat-square)](#架构分层)
[![Tauri v2](https://img.shields.io/badge/Desktop-Tauri%20v2%20%2B%20React%2019-blue?style=flat-square)](#快速开始)
[![License: MIT](https://img.shields.io/badge/License-MIT-green?style=flat-square)](./LICENSE)

</div>

---

## 为什么需要 TraceReel？

当你把一个复杂任务交给 **Codex**、**Claude Code**、**OpenCode**、**Antigravity** 或 **T3 Code** 自主执行 15 分钟后，它跑了几十条命令、改了十几个文件——最后某处逻辑悄悄被改坏了。

传统开发工具在这里有三个硬伤：
1. **`git diff` 只能看到最终一坨结果**：你看不出**哪条提示词、哪次报错重试**导致某一行代码被改坏，也不知道 Agent 在哪里陷入死循环白烧了 20 万 Token。
2. **`git reset` 和 Agent 自带撤回都是“一刀切”**：假设 Agent **第 7 步重构改坏了核心函数，但第 8–12 步写出了非常好的新功能**，全量回退到第 6 步会把第 8–12 步的好代码一并抹掉。
3. **多 Agent 日志各自为政**：每家工具的本地数据分散在 JSONL、SQLite WAL、Brain 日志里，既无法统一回放，也缺少不污染 `.git` 的实时影子快照保护网。

---

## TraceReel 能做什么？

把 TraceReel 想象成**专门给 AI 编程 Agent 用的「剪映时间轴 + 代码时光机」**：

- **零配置接入 5 大本地 Agent**：原生只读解析 **Antigravity**、**T3 Code**、**Codex**、**OpenCode**、**Claude Code** 的真实本地会话，绝不锁库或干扰运行中的 Agent。
- **120fps 三轨因果电影时间轴**：像拖视频进度条一样拖动 **叙事与思考**、**工具与 Token 燃烧**、**工作区文件脉冲** 三条轨道，实时绘制贝塞尔因果连线，一眼定位报错重试链与文件修改源头。
- **零 `.git` 污染的实时影子快照黑匣子**：基于 OS 原生文件监听（Windows `ReadDirectoryChangesW` / macOS `FSEvents`）+ **BLAKE3 + Zstd 内容寻址存储（CAS）** + **SQLite WAL 索引**，自动记录每次文件变更的前后态，并按时间窗与路径**分级自动归因**到 Agent 时间轴上（高/中/低可信诚实标注，绝不胡乱认领）。
- **选择性单步回滚（Selective Step Undo）**：通过反向三方合并 `merge(base=第7步后, ours=当前磁盘, theirs=第7步前)`，**只撤回第 7 步的误改，自动保留第 8–12 步的新功能**；并具备三重事务安全防线：
  - 内存全量 Dry-Run 冲突预演（存在重叠行修改直接拦截，绝不静默覆盖）；
  - 写入前复核磁盘实时 **BLAKE3 哈希（TOCTOU 防并发手改）**；
  - 落盘回滚前 CAS 备份与事务日志，支持 **一键撤销本次回滚（Undo-of-Undo）**。
- **一键导出脱敏可交互单文件 HTML 回放**：自动清洗 API 密钥、Bearer Token、JWT、密码和本地 `C:\Users\<用户名>\` 路径，导出零依赖单文件 `.html`（离线双击即开），直接用于 PR Review、事故复盘或作品集演示。

---

## 与现有工具的本质区别

| 能力维度 | `git diff` / `git reset` | Agent 自带 Rewind | 云端 LLM 监控（LangSmith / Langfuse） | **TraceReel** |
| :--- | :---: | :---: | :---: | :---: |
| 统一支持 Antigravity / T3 / Codex / OpenCode / Claude | 不支持 | 仅单家 Agent | 需改代码/配代理 | **纯本地直读，零代理** |
| 120fps 多轨因果时间轴拖拽回放 | 无 | 无 | 日志/表格视图 | **三轨 Canvas + 因果弧线** |
| 局部撤回第 7 步并保留第 8–12 步 | 仅限已 commit 手动 revert | 只能整段回退 | 无 | **反向三方合并 + TOCTOU 保护** |
| 不污染项目 `.git` 历史与暂存区 | 会改动 `.git` | 多依赖 shadow git | 不涉及代码快照 | **独立 BLAKE3+Zstd CAS** |
| 一键导出离线脱敏可交互 HTML | 无 | 无 | 依赖云端链接 | **100% 离线单文件 HTML** |

---

## 实测性能与可靠性基准（`tracereel-cli bench`）

Windows Release 模式实测（`cargo run --release -p tracereel-cli -- bench --iterations 500`）：

| 压测指标 | 实测结果 |
| :--- | :--- |
| **CAS 存储空间节省率**（BLAKE3 去重 + Zstd） | **93.89%**（原始 800,945 B → 实际存储 48,950 B） |
| **高频写入快照延迟**（CAS + SQLite WAL） | **P50 = 2.01 ms** · **P95 = 2.56 ms** |
| **选择性单步回滚压测**（非重叠反向三方合并） | **25 / 25 通过** |
| **TOCTOU 并发手改拦截**（哈希不一致中止写入） | **25 / 25 安全拦截**（0 静默覆盖） |
| **一键撤销回滚（Undo-of-Undo）** | **25 / 25 无损恢复** |

---

## 架构分层

```text
TraceReel/
├── crates/
│   ├── tracereel-core/        # 纯 Rust 核心引擎（零 UI 依赖）
│   │   ├── src/adapters/      # Antigravity / T3 Code / Codex / OpenCode / Claude Code
│   │   ├── src/snapshot/      # BLAKE3 + Zstd 内容寻址存储 (CAS)
│   │   ├── src/storage/       # SQLite WAL 文件版本索引
│   │   ├── src/watcher/       # OS 原生实时监听 + 防抖 + 溢出全量对账
│   │   ├── src/causal/        # 因果 DAG 构建 + 实时快照自动归因融合
│   │   ├── src/rollback/      # 反向三方合并 + TOCTOU 校验 + 事务回滚与恢复
│   │   └── src/export/        # 确定性密钥脱敏引擎 + 单文件交互式 HTML 导出
│   └── tracereel-cli/         # 无头 CLI（discover / inspect / snapshot / bench / export）
└── apps/
    └── desktop/               # Tauri v2 + React 19 + BoardUI + 120fps Canvas 时间轴工作台
```

---

## 快速开始

```bash
# 1. 运行核心单元测试与 Release 压测
cargo test --workspace
cargo run --release -p tracereel-cli -- bench --iterations 500

# 2. 用 CLI 扫描本机 5 家 Agent 历史会话 / 导出离线回放
cargo run -p tracereel-cli -- discover
cargo run -p tracereel-cli -- export --agent t3code --output ./replay.html

# 3. 启动桌面端应用（Tauri v2）
cd apps/desktop
pnpm install
pnpm tauri dev
```
