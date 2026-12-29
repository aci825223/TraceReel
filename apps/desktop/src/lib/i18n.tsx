import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import type { AttributionConfidence, EventKind } from "@/types/trace";

export type Locale = "zh" | "en";

const LOCALE_STORAGE_KEY = "tracereel:locale";

const DICTIONARY = {
  zh: {
    // Sidebar
    searchPlaceholder: "搜索会话、工作区、模型...",
    filterAll: "全部",
    noSessionsFound: "未找到匹配的会话",
    noSessionsHint: "尝试切换 Agent 来源或清空搜索关键词。",
    untitledThread: "（未命名会话）",
    unscopedWorkspace: "未关联工作区",
    threadsCount: (shown: number, total: number) => `${shown} / ${total} 条会话`,
    agentsConnected: (n: number) => `已接入 ${n} 家 Agent`,
    refreshSessions: "刷新本地会话",
    switchLanguage: "切换中英文 (中 / EN)",
    langButtonLabel: "中",

    // Top Header
    selectSessionPrompt: "请选择一条 Agent 会话",
    causalEdges: (n: number) => `${n} 条因果边`,
    toolsCount: (n: number) => `${n} 次工具`,
    errorsCount: (n: number) => `${n} 个报错`,
    filesCount: (n: number) => `${n} 个文件`,
    tokensLabel: (v: string) => `${v} tokens`,
    selectiveUndo: "选择性回滚",

    // Transport bar
    prevEvent: "上一事件",
    nextEvent: "下一事件",
    play: "播放",
    pause: "暂停",
    nextError: "下一报错",
    nextFileEdit: "下一改动",
    liveTailOn: "实时跟随中",
    liveTailOff: "实时跟随",
    fusedBadge: (n: number) => `+${n} 快照已归因`,
    exportHtmlBtn: "导出回放",
    exportModalTitle: "导出脱敏可交互 HTML 回放报告",
    exportModalDesc:
      "生成零依赖单文件 HTML（离线可双击打开，适合 PR Review、作品集或社交媒体演示），自动清洗本地密钥与用户名路径。",
    optRedactSecrets: "自动脱敏 API 密钥 / Token / 密码",
    optMaskPaths: "隐藏本机用户名目录路径（C:\\Users\\... → ~/）",
    exportNowBtn: "立即生成单文件 HTML",
    exportingLabel: "正在脱敏并打包交互式时间轴 HTML…",
    exportDoneTitle: "单文件回放已生成",
    exportStatsSummary: (bytes: string, events: number, secrets: number, paths: number) =>
      `${bytes} · ${events} 个事件 · 已脱敏 ${secrets} 处密钥 · 已掩码 ${paths} 处路径`,
    openInBrowserBtn: "在浏览器打开预览",
    frameCounter: (cur: number, total: number) => `帧 ${cur} / ${total}`,
    noEvents: "暂无事件",
    zoomOut: "缩小时间轴",
    zoomIn: "放大时间轴",
    loadingTimeline: "正在加载因果时间轴并构建归因 DAG…",
    loadFailed: (err: string) => `加载会话失败：${err}`,

    // Canvas Timeline
    timelineHeader: "时间轴",
    trackNarrative: "叙事与思考",
    trackTools: "工具与 Token",
    trackFiles: "工作区文件",

    // Event Inspector
    stepLabel: (seq: number) => `步骤 #${seq}`,
    selectiveUndoStep: "选择性撤回此步",
    causedBy: (seq: number) => `触发源 #${seq}`,
    triggered: (seq: number) => `引发 #${seq}`,
    selectSessionInspector: "选择一条会话以检视因果事件流。",
    causalEventStream: "因果事件流",
    showingRange: (start: number, end: number) => `显示 #${start}–#${end}`,
    reasoningTrace: "推理思考过程",
    encryptedReasoning: "（加密推理内容）",
    exitCode: (code: number) => `退出码 ${code}`,
    tokenTotal: "总计",
    tokenIn: "输入",
    tokenOut: "输出",
    tokenThink: "思考",
    tokenCache: "缓存命中",

    // Diff Workbench
    diffDefaultTitle: "工作区 Diff 与文件脉冲",
    tabSessionDiff: "会话 Diff",
    tabLiveCaptures: (n: number) => `实时快照 (${n})`,
    pickFolderBtn: "选目录",
    batchUndoBtn: (n: number) => `批量回滚 (${n})`,
    globalSearchPlaceholder: "搜索全部会话、模型或工作区...",
    commandPaletteTitle: "快速跳转与全局搜索",
    railTimeline: "因果时间轴",
    railRecorder: "实时黑匣子",
    railSearch: "全局搜索 (Ctrl+K)",
    railExport: "导出回放 HTML",
    kpiCausalTitle: "因果归因边",
    kpiToolsTitle: "工具与命令",
    kpiErrorsTitle: "报错追踪",
    kpiFilesTitle: "变更文件",
    conflictHunkTitle: (line: number) => `冲突块 · 第 ${line} 行`,
    choiceKeepOurs: "保留后续改动",
    choiceTakeTheirs: "撤回该步",
    choiceKeepBoth: "两者保留",
    applyResolvedRollback: "按所选方案写入磁盘",
    oursLabel: "当前工作区（后续改动）",
    theirsLabel: "撤回目标（该步之前）",
    startRecording: "开始录制工作区",
    stopRecording: "停止录制",
    recordingActive: (n: number) => `录制中 · ${n} 快照`,
    recShort: "录制",
    recActiveShort: "录制中",
    watchPathPlaceholder: "选择要实时录制的项目目录（如 D:\\TraceReel）",
    watchStartBtn: "开始录制",
    watchStopBtn: "停止录制",
    watchBaselineSummary: (files: number, revs: number) =>
      `基线 ${files} 个文件 · 已捕获 ${revs} 次变更`,
    noLiveRevisionsYet: "尚未捕获实时文件改动",
    noLiveRevisionsHint:
      "点击「选目录」并开始录制后，任何 Agent 或编辑器保存文件都会自动写入本地增量快照，永不漏抓 Diff，且支持一键真盘局部回滚。",
    realUndoThisRevision: "真实选择性回滚此步",
    realModalTitle: "真实工作区选择性回滚 — 反向三方合并",
    realModalDesc:
      "直接基于本地 CAS 快照计算反向三方合并，提交后将原子替换磁盘文件，并保留回滚前备份支持一键恢复。",
    applyRealRollback: "确认写入磁盘（事务保护）",
    realRollbackSuccess: "已安全写入工作区，后续非重叠改动已完好保留。",
    realUndoRestored: "已从 CAS 备份无损还原回滚前的文件状态。",
    selectiveUndoDryRun: "选择性回滚预演",
    filesStripLabel: "变更文件",
    truncatedDiffLines: (n: number) => `已折叠剩余 ${n} 行 Diff 以保持 120fps 拖动流畅度。`,
    noInlineDiffTitle: "当前会话暂无文件代码改动记录",
    noPatchTextTitle: (file: string) => `${file} 未记录本次代码差异`,
    noInlineDiffHint:
      "部分 Agent 在整文件覆写时只记录了文件名，未在日志里保存逐行补丁。开启「开始录制工作区」后，TraceReel 会在磁盘层自动抓取每一次改动，以后永不漏抓。",
    jumpNearestDiffBtn: (file: string) => `查看最近有 Diff 的改动（${file}）`,
    startLiveRecordCta: "开启工作区实时录制",
    testMergeEngineBtn: "体验沙盒局部回滚演示 →",

    // Selective Undo Modal
    modalTitle: "选择性单步回滚 — 反向三方合并预演",
    modalDesc:
      "通过 tracereel-core 在隔离 CAS 事务中计算 merge(base=第7步后, ours=当前工作区, theirs=第7步前)。",
    scenarioClean: "无冲突局部回滚（保留第 8–12 步）",
    scenarioConflict: "重叠行冲突安全拦截",
    rerunEngine: "重新运行引擎",
    runningMerge: "正在运行 Rust 反向三方合并与 BLAKE3 哈希校验…",
    statusConflictBlocked: "冲突已拦截",
    statusCleanMerge: "可安全三方合并",
    conflictMarkersTitle: "冲突标记预览（已禁止自动写入）",
    dryRunPatchTitle: "预演补丁（当前状态 → 局部回滚后）",
    restoredUndoOfUndoTitle: "一键撤销回滚后（无损恢复）",
    resultingFileTitle: "回滚后的工作区文件内容",
    chipCommitted: "事务已提交",
    chipRestored: "已无损恢复",
    proofToctou: "TOCTOU BLAKE3 并发哈希校验通过",
    proofCasBackup: "回滚前 CAS 影子快照已落盘",
    proofUndoOfUndo: "一键撤销回滚（Undo-of-Undo）已验证",
    close: "关闭",
    applySelectiveUndo: "执行局部回滚（沙箱）",
    undoThisRollback: "一键撤销本次回滚",
    semanticWarningFallback:
      "反向三方合并可自动保留后续非重叠文本改动，但后续代码仍可能引用被撤回步骤中定义的符号；回滚后建议运行测试或类型检查。",
    conflictWarningFallback:
      "该步骤之后存在重叠行修改，请先人工确认冲突块后再执行回滚。",

    // Relative time
    relSec: (n: number) => `${n}秒前`,
    relMin: (n: number) => `${n}分钟前`,
    relHr: (n: number) => `${n}小时前`,
    relDay: (n: number) => `${n}天前`,
    relMo: (n: number) => `${n}个月前`,
  },
  en: {
    // Sidebar
    searchPlaceholder: "Filter threads, workspace, model...",
    filterAll: "All",
    noSessionsFound: "No sessions found",
    noSessionsHint: "Try switching agent source or clearing search.",
    untitledThread: "(untitled thread)",
    unscopedWorkspace: "Unscoped",
    threadsCount: (shown: number, total: number) => `${shown} / ${total} threads`,
    agentsConnected: (n: number) => `${n} agents connected`,
    refreshSessions: "Refresh local sessions",
    switchLanguage: "Switch language (中 / EN)",
    langButtonLabel: "EN",

    // Top Header
    selectSessionPrompt: "Select an Agent Session",
    causalEdges: (n: number) => `${n} causal edges`,
    toolsCount: (n: number) => `${n} tools`,
    errorsCount: (n: number) => `${n} errors`,
    filesCount: (n: number) => `${n} files`,
    tokensLabel: (v: string) => `${v} tokens`,
    selectiveUndo: "Selective Undo",

    // Transport bar
    prevEvent: "Previous event",
    nextEvent: "Next event",
    play: "Play",
    pause: "Pause",
    nextError: "Next Error",
    nextFileEdit: "Next File Edit",
    liveTailOn: "Live Tail ON",
    liveTailOff: "Live Tail",
    fusedBadge: (n: number) => `+${n} fused`,
    exportHtmlBtn: "Export HTML",
    exportModalTitle: "Export Redacted Interactive HTML Replay",
    exportModalDesc:
      "Generates a self-contained single-file HTML timeline for PR reviews, portfolios, or demos—automatically scrubbing secrets and local home paths.",
    optRedactSecrets: "Scrub API keys, Bearer tokens, JWTs & passwords",
    optMaskPaths: "Mask local user home directories (C:\\Users\\... → ~/)",
    exportNowBtn: "Generate Standalone HTML",
    exportingLabel: "Redacting secrets and bundling interactive replay…",
    exportDoneTitle: "Interactive HTML Replay Exported",
    exportStatsSummary: (bytes: string, events: number, secrets: number, paths: number) =>
      `${bytes} · ${events} events · ${secrets} secrets scrubbed · ${paths} paths masked`,
    openInBrowserBtn: "Open in Browser",
    frameCounter: (cur: number, total: number) => `Frame ${cur} / ${total}`,
    noEvents: "No events",
    zoomOut: "Zoom out timeline",
    zoomIn: "Zoom in timeline",
    loadingTimeline: "Loading causal timeline & building attribution DAG…",
    loadFailed: (err: string) => `Failed to load session: ${err}`,

    // Canvas Timeline
    timelineHeader: "TIMELINE",
    trackNarrative: "Narrative & Think",
    trackTools: "Tools & Tokens",
    trackFiles: "Workspace Files",

    // Event Inspector
    stepLabel: (seq: number) => `Step #${seq}`,
    selectiveUndoStep: "Selective Undo Step",
    causedBy: (seq: number) => `Caused by #${seq}`,
    triggered: (seq: number) => `Triggered #${seq}`,
    selectSessionInspector: "Select a session to inspect its causal event stream.",
    causalEventStream: "Causal Event Stream",
    showingRange: (start: number, end: number) => `Showing #${start}–#${end}`,
    reasoningTrace: "Reasoning trace",
    encryptedReasoning: "(encrypted reasoning)",
    exitCode: (code: number) => `exit ${code}`,
    tokenTotal: "Total",
    tokenIn: "In",
    tokenOut: "Out",
    tokenThink: "Think",
    tokenCache: "Cache",

    // Diff Workbench
    diffDefaultTitle: "Workspace Diff & File Pulses",
    tabSessionDiff: "Session Diff",
    tabLiveCaptures: (n: number) => `Live Snapshots (${n})`,
    pickFolderBtn: "Browse",
    batchUndoBtn: (n: number) => `Batch Undo (${n})`,
    globalSearchPlaceholder: "Search all sessions, models, or workspaces...",
    commandPaletteTitle: "Quick Jump & Global Search",
    railTimeline: "Causal Timeline",
    railRecorder: "Live Recorder",
    railSearch: "Global Search (Ctrl+K)",
    railExport: "Export HTML Replay",
    kpiCausalTitle: "Causal Edges",
    kpiToolsTitle: "Tool & Shell Calls",
    kpiErrorsTitle: "Error Trace",
    kpiFilesTitle: "Touched Files",
    conflictHunkTitle: (line: number) => `Conflict Hunk · Line ${line}`,
    choiceKeepOurs: "Keep Later Edits",
    choiceTakeTheirs: "Revert Step",
    choiceKeepBoth: "Keep Both",
    applyResolvedRollback: "Apply Resolved Plan",
    oursLabel: "Current Workspace (Later Edits)",
    theirsLabel: "Before Target Step (Revert)",
    startRecording: "Record Workspace",
    stopRecording: "Stop Recording",
    recordingActive: (n: number) => `REC · ${n} snaps`,
    recShort: "REC",
    recActiveShort: "REC",
    watchPathPlaceholder: "Select project folder to record (e.g. D:\\TraceReel)",
    watchStartBtn: "Start Recording",
    watchStopBtn: "Stop Recording",
    watchBaselineSummary: (files: number, revs: number) =>
      `${files} baseline files · ${revs} captured edits`,
    noLiveRevisionsYet: "No live file changes captured yet",
    noLiveRevisionsHint:
      "Browse for a project folder and start recording. Every save by any AI agent or your editor is captured into local incremental snapshots with real disk Selective Undo.",
    realUndoThisRevision: "Real Selective Undo",
    realModalTitle: "Live Workspace Selective Undo — Reverse 3-Way Merge",
    realModalDesc:
      "Computes reverse 3-way merge from real CAS snapshots, verifies live BLAKE3 hashes against TOCTOU races, and supports one-click Undo-of-Undo.",
    applyRealRollback: "Apply to Workspace (Transactional)",
    realRollbackSuccess:
      "Applied atomically to disk while preserving later non-overlapping edits.",
    realUndoRestored: "Restored exact pre-rollback state losslessly from CAS backup.",
    selectiveUndoDryRun: "Selective Undo Dry-Run",
    filesStripLabel: "Files",
    truncatedDiffLines: (n: number) =>
      `Truncated ${n} additional diff lines to maintain 120fps scrubbing budget.`,
    noInlineDiffTitle: "No file diffs recorded in this session",
    noPatchTextTitle: (file: string) => `No diff text logged for ${file}`,
    noInlineDiffHint:
      "When an agent overwrites a full file, some logs only record the filename without line-by-line patch text. Turn on Record Workspace to capture every disk edit automatically.",
    jumpNearestDiffBtn: (file: string) => `Jump to Nearest Diff (${file})`,
    startLiveRecordCta: "Start Workspace Recording",
    testMergeEngineBtn: "Or try sandbox selective-undo demo →",

    // Selective Undo Modal
    modalTitle: "Selective Step Undo — Reverse 3-Way Merge Dry-Run",
    modalDesc:
      "Computes merge(base=After Step 7, ours=Current Workspace, theirs=Before Step 7) via tracereel-core in an isolated CAS transaction.",
    scenarioClean: "Clean Selective Undo (Keep Steps 8–12)",
    scenarioConflict: "Overlapping Conflict Guard",
    rerunEngine: "Re-run Engine",
    runningMerge: "Running Rust reverse 3-way merge & BLAKE3 verification…",
    statusConflictBlocked: "CONFLICT BLOCKED",
    statusCleanMerge: "CLEAN 3-WAY MERGE",
    conflictMarkersTitle: "Conflict Markers (Apply Blocked)",
    dryRunPatchTitle: "Dry-Run Patch (Current → Selective Undo)",
    restoredUndoOfUndoTitle: "Restored After Undo-of-Undo",
    resultingFileTitle: "Resulting Workspace File",
    chipCommitted: "Committed",
    chipRestored: "Restored Losslessly",
    proofToctou: "TOCTOU BLAKE3 hash verified",
    proofCasBackup: "CAS pre-rollback backup persisted",
    proofUndoOfUndo: "One-click Undo-of-Undo verified",
    close: "Close",
    applySelectiveUndo: "Apply Selective Undo (Sandbox)",
    undoThisRollback: "Undo This Rollback",
    semanticWarningFallback:
      "Reverse 3-way merge preserves non-overlapping text edits, but later code may still reference symbols introduced in the undone step. Run tests or typecheck after rollback.",
    conflictWarningFallback:
      "Overlapping edits occurred after this step; resolve conflict hunks before applying.",

    // Relative time
    relSec: (n: number) => `${n}s`,
    relMin: (n: number) => `${n}m`,
    relHr: (n: number) => `${n}h`,
    relDay: (n: number) => `${n}d`,
    relMo: (n: number) => `${n}mo`,
  },
} as const;

export type I18nStrings = (typeof DICTIONARY)[Locale];

interface I18nContextValue {
  locale: Locale;
  setLocale: (next: Locale) => void;
  toggleLocale: () => void;
  t: I18nStrings;
}

const I18nContext = createContext<I18nContextValue | null>(null);

function detectInitialLocale(): Locale {
  if (typeof window === "undefined") return "zh";
  const saved = window.localStorage.getItem(LOCALE_STORAGE_KEY);
  if (saved === "zh" || saved === "en") return saved;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(detectInitialLocale);

  const setLocale = (next: Locale) => {
    setLocaleState(next);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
      document.documentElement.lang = next === "zh" ? "zh-CN" : "en";
    }
  };

  useEffect(() => {
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);

  const toggleLocale = () => setLocale(locale === "zh" ? "en" : "zh");

  return (
    <I18nContext.Provider value={{ locale, setLocale, toggleLocale, t: DICTIONARY[locale] }}>
      {children}
    </I18nContext.Provider>
  );
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n must be used inside <I18nProvider>");
  return ctx;
}

export function localizedConfidenceLabel(
  confidence: AttributionConfidence,
  locale: Locale
): string {
  if (locale === "zh") {
    switch (confidence) {
      case "high":
        return "高可信";
      case "medium":
        return "中可信";
      case "low":
        return "低可信 / 存疑";
    }
  }
  switch (confidence) {
    case "high":
      return "High confidence";
    case "medium":
      return "Medium confidence";
    case "low":
      return "Ambiguous / Low";
  }
}

export function localizedEventBadge(kind: EventKind, locale: Locale): string {
  if (locale === "zh") {
    switch (kind.type) {
      case "session_meta":
        return "元数据";
      case "user_prompt":
        return "提示词";
      case "assistant_message":
        return "回复";
      case "reasoning":
        return "思考";
      case "tool_call":
        return "工具";
      case "tool_result":
        return kind.is_error ? "工具报错" : "结果";
      case "command_execution":
        return kind.exit_code && kind.exit_code !== 0 ? "命令报错" : "终端";
      case "file_delta":
        return "文件";
      case "token_usage":
        return "Token";
      case "checkpoint":
        return "检查点";
      case "subagent_spawn":
        return "子代理";
      case "error":
        return "报错";
    }
  }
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

export function localizedFileChangeKind(changeKind: string, locale: Locale): string {
  if (locale === "zh") {
    switch (changeKind) {
      case "created":
        return "新增";
      case "modified":
        return "修改";
      case "deleted":
        return "删除";
      case "renamed":
        return "重命名";
    }
  }
  return changeKind;
}
