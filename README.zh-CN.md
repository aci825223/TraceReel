<div align="center">

# TraceReel

**AI 编程 Agent 的「飞行黑匣子 · 120fps 因果电影时间轴 · 选择性单步回滚器」。**

*把混乱的 20 分钟多 Agent 自动编程过程拍成一部可拖进度条的代码电影——只撤回第 7 步的误改，完好保留第 8–12 步的新功能。*

[English](./README.md) · [简体中文](./README.zh-CN.md) · [开源与商业边界](./OPEN_CORE.md) · [系统架构文档](./ARCHITECTURE.md)

[![Rust](https://img.shields.io/badge/Core-Rust%20%2B%20SQLite%20WAL-orange?style=flat-square)](#架构分层)
[![Tauri v2](https://img.shields.io/badge/Desktop-Tauri%20v2%20%2B%20React%2019-blue?style=flat-square)](#保姆级使用指南)
[![Platforms](https://img.shields.io/badge/OS-Windows%20%7C%20macOS%20%7C%20Linux-555?style=flat-square)](#1-下载安装或源码编译)
[![License: MIT](https://img.shields.io/badge/Open%20Core-MIT%20License-green?style=flat-square)](./LICENSE)

</div>

---

## TraceReel 是什么？有什么用？

现在写代码早已从“单行补全”进入了**多 Agent 长时间自主编程**时代：你把需求丢给 **Codex**、**Claude Code**、**OpenCode**、**Antigravity** 或 **T3 Code**，去倒杯水 15 分钟回来，Agent 已经执行了 40 条命令、改动了 18 个文件——然后发现某处逻辑悄悄坏掉了。

**TraceReel** 是用 **Rust + Tauri v2** 打造的本地优先 **Agent 飞行黑匣子 + 剪映式三轨因果时间轴 + 代码手术刀回滚工作台**。它零配置直读本机 5 大主流 Agent 真实会话，在不污染 `.git` 的前提下用底层文件系统黑匣子自动抓拍每一步改动，把整场 AI 协作画成可拖拽的 120fps 因果电影，并支持通过**反向三方合并**精准抽掉走偏的那一步。

---

## 现如今多 Agent 协作开发的 4 大真实痛点

1. **`git diff` 只给看最终一坨结果，完全看不出“因果”**
   Agent 连续跑完 15 分钟后，留下一份 +1200 / -600 行的巨大 Diff。你根本不知道是**哪句话、哪次报错重试**把第 42 行改坏的，也看不出 Agent 在哪个环节卡进死循环白烧了 20 万 Token。
2. **最让人崩溃的经典难题：“第 7 步改坏了，但第 8–12 步写得很棒”**
   不管是 `git reset` 还是 Cursor / Claude Code 自带的 Rewind/Checkpoint，本质都是**全量一刀切回退**——退回到第 6 步，第 8–12 步辛苦写出来的新功能也会跟着一起蒸发，你只能含泪手动挑代码。
3. **同时用 5 家 Agent，日志各自为政，且传统快照工具污染 `.git`**
   如今重度 AI 开发者电脑上往往同时装着 Antigravity、T3 Code、Codex、OpenCode、Claude Code，各自把记录埋在 SQLite WAL、JSONL、Brain 目录里，无法统一复盘；而很多“自动备份脚本”往项目里塞 shadow commit，直接把真正的 Git 历史弄脏。
4. **想把复杂排错过程发给队友做 PR Review 或放进作品集，又难看又怕泄密**
   贴几千行原始终端日志没人看得下去，直接发本地会话记录又可能把自己的 `sk-` / `ghp_` / `Bearer` API Key 或 `C:\Users\<用户名>\` 路径全泄露出去。

---

## TraceReel 解决什么问题？核心优势在哪？

| 能力维度 | `git diff` / `git reset` | Agent 自带 Rewind | 云端 LLM 监控（LangSmith / Langfuse） | **TraceReel** |
| :--- | :---: | :---: | :---: | :---: |
| 统一接入 Antigravity / T3 / Codex / OpenCode / Claude | 不支持 | 仅单家 Agent | 需改代码 / 挂代理 | **纯本地只读直连，零代理** |
| 120fps 多轨因果时间轴拖拽回放 | 无 | 无 | 静态日志/树表 | **三轨 Canvas + 贝塞尔因果弧线** |
| 局部撤回第 7 步并保留第 8–12 步 | 仅限已 commit 手动 revert | 只能整段回退 | 无 | **反向三方合并 + 冲突逐块点选** |
| 不污染项目 `.git` 历史与暂存区 | 会修改 `.git` | 常依赖 shadow git | 不涉及本地文件 | **独立 BLAKE3 + Zstd CAS + SQLite WAL** |
| 一键导出离线脱敏可交互 HTML | 无 | 无 | 依赖云端链接 | **100% 离线单文件 HTML** |
| 安装包体积与隐私性 | 命令行 | 绑定 IDE | 上传云端 | **3.09 MiB 原生客户端 · 100% 本地** |

### 五大硬核技术优势
- **纯 Rust 引擎 + Tauri v2 轻量原生**：Windows 安装包仅 **3.09 MiB**（彻底告别百兆 Electron 卡顿），常驻内存 `< 100 MB`，Canvas 时间轴零重排 120fps 顺滑跟手。
- **零 `.git` 污染的实时影子快照黑匣子**：基于系统原生文件监听（Windows `ReadDirectoryChangesW` / macOS `FSEvents` / Linux `inotify`）+ **BLAKE3 内容寻址去重 + Zstd 压缩** + **SQLite WAL 索引**，写入延迟低至 **2ms**，并按时间窗与路径**诚实分级自动归因（高 / 中 / 低可信）**，绝不在并发编辑时胡乱强行认领。
- **历史会话自动补丁还原**：哪怕之前没开实时录制，也能自动从 Codex / Claude Code / OpenCode / Antigravity 工具参数（`apply_patch`、`Edit`、`MultiEdit`、`replace_file_content`、`write_file`）中逆向合成标准 Unified Diff。
- **三重事务级安全防线（绝不静默覆盖用户代码）**：
  - 写入前先在内存执行全量 **Dry-Run 反向三方合并**；
  - 遇到与后续代码改到同一行的真冲突，直接在弹窗里**逐块可视化点选**（`保留后续修改` / `撤回目标步骤` / `两者都保留`），并支持**多文件原子批量回滚**；
  - 落盘瞬间复核磁盘实时 **BLAKE3 哈希（TOCTOU 防并发手改）**，外加回滚前备份与**一键撤销本次回滚（Undo-of-Undo）**。
- **确定性本地脱敏 + 离线可交互 HTML 导出**：自动清洗常见 API Key、JWT、Bearer Token、密码和本地用户路径，导出的单个 `.html` 零外部 CDN，断网双击即可在浏览器拖时间轴复盘。

---

## 实测性能与安全压测成绩（`tracereel-cli bench`）

Windows Release 模式实测（`cargo run --release -p tracereel-cli -- bench --iterations 500`）：

| 压测指标 | 实测结果 |
| :--- | :--- |
| **CAS 存储空间节省率**（BLAKE3 去重 + Zstd Level 3） | **93.89%**（原始 800,945 B → 实际存储 48,950 B） |
| **高频快照写入延迟**（CAS + SQLite WAL 索引） | **P50 = 2.01 ms** · **P95 = 2.56 ms** |
| **选择性单步回滚压测**（非重叠反向三方合并） | **25 / 25 通过** |
| **TOCTOU 并发手改拦截**（磁盘哈希不一致安全中止） | **25 / 25 安全拦截**（0 静默覆盖） |
| **一键撤销回滚（Undo-of-Undo）** | **25 / 25 字节级无损恢复** |

---

## 开源与闭源边界划分（Open-Core 架构）

TraceReel 采用清晰透明的 **Open-Core（开放核心）** 模式：**当前公开仓库中的全部本地核心引擎、CLI 与桌面工作台 100% 以 MIT 协议开源**，因为会碰你真实代码库的工具必须完全可审计、可信赖。详细条款见 [OPEN_CORE.md](./OPEN_CORE.md)。

| 版本层级 | 许可方式 | 包含范围 |
| :--- | :--- | :--- |
| **TraceReel Core & Local Studio** *（本仓库全部代码）* | **100% 开源（MIT）** | • `crates/tracereel-core`：纯 Rust 核心引擎（5 家 Agent 只读适配器、历史 Diff 逆向合成、BLAKE3+Zstd CAS、SQLite WAL、OS 原生实时监听、因果 DAG 与分级自动归因、单/多文件反向三方合并回滚、冲突块解析器、TOCTOU 校验、Undo-of-Undo、确定性脱敏与单文件离线 HTML 导出）<br>• `crates/tracereel-cli`：无头命令行工具（`discover` / `inspect` / `snapshot` / `bench` / `export`）<br>• `apps/desktop`：个人本地全功能 Tauri v2 桌面端（120fps 三轨时间轴、`Ctrl+K` 全局搜索、原生选目录、中英双语、浅/深色主题、全平台本地安装包） |
| **TraceReel Pro & Team** *（独立私有商业模块 · 规划中）* | **闭源商业化** | • **Cloud Replay Hub & GitHub PR Bot**：一键加密云端分享短链、PR 下自动挂可交互时间轴评论、团队权限与留存策略<br>• **Multi-Agent Swarm 分布式追踪与模型评测**：跨 Worktree / 跨机协同时间轴、同任务多模型轨迹对比（如 Codex vs Claude vs Gemini 成本与翻车率评测）<br>• **企业级 DLP 与死循环烧 Token 熔断器**：自定义企业脱敏规则（内网域名/业务 PII）、Agent 陷入死循环自动挂起告警、SSO/SAML 合规审计归档<br>• **TraceReel Intelligence（AI 根因诊断）**：自动总结“第 7 步为何走偏”并一键生成最小可复现回归测试 |

> **开源承诺**：个人开发者日常本地录制、排错、选择性回滚和离线 HTML 分享所需的全部能力，永久保持 MIT 免费开源，绝不设会话数量或快照次数阉割。

---

## 保姆级使用指南

### 1. 下载安装或源码编译

#### 方式一：直接下载全平台安装包（[GitHub Releases](https://github.com/aci825223/TraceReel/releases)）
仓库已配置 6 端自动云打包流水线：
- **Windows x64（`AMD64` · Intel 与 AMD 锐龙 64 位通用）**：`*_x64-setup.exe` / `*_x64_en-US.msi`
- **Windows ARM64**（骁龙 X 等 ARM 本）：`*_arm64-setup.exe` / `.msi`
- **macOS Apple Silicon**（M1–M4）：`*_aarch64.dmg`
- **macOS Intel**：`*_x64.dmg`
- **Linux x64 / AMD64 & ARM64**：`.deb`、`.rpm`、`.AppImage`

#### 方式二：本地源码编译运行
环境要求：**Rust (`stable`)**、**Node.js 20+**、**pnpm**。
```bash
git clone https://github.com/aci825223/TraceReel.git
cd TraceReel

# 1. 运行全量单元测试
cargo test --workspace

# 2. 运行 Release 性能与安全基准压测
cargo run --release -p tracereel-cli -- bench --iterations 500

# 3. 启动 Tauri v2 桌面工作台
cd apps/desktop
pnpm install
pnpm tauri dev
```

---

### 2. 日常 4 大核心使用场景

#### 场景 1：开工前一键开启「防翻车黑匣子」
1. 点击右上角醒目的绯红色 **「● 开始录制工作区」** 按钮（或时间轴播放键左侧的 **「● 录制」**）。
2. 在系统原生弹窗中选中你的项目文件夹，TraceReel 会立刻在 `<项目>/.tracereel/` 下拍一张纯净的 BLAKE3 基线快照（全程零触碰 `.git`）。
3. 打开播控栏的 **「实时跟随」**，然后放心地让 Codex / Claude Code / OpenCode / Antigravity / T3 Code 干活——每一次磁盘修改都会在 ~2ms 内落盘并自动融合到轨道 3 上。

#### 场景 2：Agent 改挂项目后，15 秒精准破案
1. 按 **`Ctrl+K`** 瞬时搜索或从左侧会话树切到任意一家 Agent 的会话。
2. 拖动 **120fps 三轨电影时间轴**：
   - **轨道 1（叙事与思考）**：用户指令、推理过程、回复节点
   - **轨道 2（工具与 Token）**：工具调用、终端命令、红色报错尖峰与黄色 Token 燃烧柱
   - **轨道 3（工作区文件）**：原生文件修改与实时黑匣子捕获快照
3. 连按 **`E`** 键直跳每个报错点，顺着发光的贝塞尔因果弧线一眼看清是谁触发的连锁翻车。

#### 场景 3：手术刀级「选择性单步 / 多文件批量回滚」
1. 点击轨道 3 中改坏的那一步（或在右侧 **「实时快照」** 标签页勾选多条修订做原子批量回滚）。
2. 点击 **「真实选择性回滚此步」**，预览内存 Dry-Run 反向三方合并结果。
3. 若后续步骤恰好改到了同一行，弹窗会并排列出冲突块，逐块点击 **`保留后续修改` / `撤回目标步骤` / `两者都保留`** 即可。
4. 确认写入后（带 TOCTOU 并发哈希保护），哪怕后悔也能点击 **「一键撤销本次回滚」** 原样无损恢复。

#### 场景 4：一键导出脱敏可交互 HTML 回放
1. 点击右上角 **「导出回放」**。
2. 保持“密钥脱敏”和“路径掩码”开启，保存到本地即得到一个**零外部依赖的单文件 `.html`**，发给同事 Review、贴进 Issue 或写进简历作品集，浏览器双击直接拖时间轴观看。

---

### 3. 快捷键与 CLI 速查

| 快捷键 | 功能 |
| :--- | :--- |
| `Space` | 播放 / 暂停因果时间轴（支持 `1x` / `2x` / `5x` 倍速） |
| `←` / `→` | 逐事件前后单步微调 |
| `E` | 跳转到下一个报错 / 失败命令 |
| `F` | 跳转到下一次文件改动 |
| `Ctrl+K`（macOS `Cmd+K`） | 唤起全局命令面板，瞬时检索全部本地会话 |

```bash
# 扫描本机 5 家 Agent 全部会话
cargo run -p tracereel-cli -- discover

# 终端查看会话时间轴与因果边
cargo run -p tracereel-cli -- inspect --agent t3code --events 25

# 命令行一键导出脱敏离线交互回放
cargo run -p tracereel-cli -- export --agent t3code --output ./replay.html
```

---

## 架构分层

```text
TraceReel/
├── crates/
│   ├── tracereel-core/        # 纯 Rust 核心引擎（零 UI 依赖）
│   │   ├── src/adapters/      # Antigravity / T3 Code / Codex / OpenCode / Claude Code + 历史 Diff 合成
│   │   ├── src/snapshot/      # BLAKE3 + Zstd 内容寻址存储 (CAS)
│   │   ├── src/storage/       # SQLite WAL 文件版本索引
│   │   ├── src/watcher/       # OS 原生实时监听 + 防抖 + 溢出全量对账
│   │   ├── src/causal/        # 因果 DAG 构建 + 实时快照分级自动归因融合
│   │   ├── src/rollback/      # 反向三方合并 + 冲突块解析 + TOCTOU 校验 + Undo-of-Undo
│   │   └── src/export/        # 确定性密钥脱敏引擎 + 单文件交互式 HTML 导出
│   └── tracereel-cli/         # 无头 CLI（discover / inspect / snapshot / bench / export）
└── apps/
    └── desktop/               # Tauri v2 + React 19 + BoardUI + 120fps Canvas 时间轴工作台
```

---

## 开源协议

MIT License —— 详见 [LICENSE](./LICENSE) 与 [OPEN_CORE.md](./OPEN_CORE.md)。
