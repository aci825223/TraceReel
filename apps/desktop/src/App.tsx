import { useCallback, useEffect, useMemo, useState } from "react";
import {
  RiBugLine,
  RiFileDownloadLine,
  RiFileEditLine,
  RiGitBranchLine,
  RiHistoryLine,
  RiPauseFill,
  RiPlayFill,
  RiPulseLine,
  RiSearchLine,
  RiSkipBackLine,
  RiSkipForwardLine,
  RiToolsLine,
  RiZoomInLine,
  RiZoomOutLine,
} from "@remixicon/react";
import { Kbd } from "@/components/base/kbd/kbd";
import { Spinner } from "@/components/base/spinner/spinner";
import { CommandPaletteModal } from "@/components/tracereel/CommandPaletteModal";
import {
  DiffWorkbench,
  type RealUndoTarget,
} from "@/components/tracereel/DiffWorkbench";
import { EventInspector } from "@/components/tracereel/EventInspector";
import { ExportHtmlModal } from "@/components/tracereel/ExportHtmlModal";
import { HoverMarqueeText } from "@/components/tracereel/HoverMarqueeText";
import { SelectiveUndoModal } from "@/components/tracereel/SelectiveUndoModal";
import {
  type AgentFilter,
  SessionSidebar,
} from "@/components/tracereel/SessionSidebar";
import { TimelineCanvas } from "@/components/tracereel/TimelineCanvas";
import { ToolbarButton } from "@/components/tracereel/ToolbarButton";
import {
  agentDotClass,
  agentLabel,
  formatCompactNumber,
  isErrorEvent,
  shortPath,
  totalTokens,
} from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import {
  discoverSessions,
  getWatchStatus,
  isTauriRuntime,
  listCapturedRevisions,
  loadSession,
  pickWorkspaceFolder,
  startWorkspaceWatch,
  stopWorkspaceWatch,
} from "@/lib/ipc";
import type {
  LoadedSessionPayload,
  RevisionWithDiff,
  TraceSessionSummary,
  WatcherStatus,
} from "@/types/trace";
import { cx } from "@/utils/cx";

const PLAYBACK_SPEEDS = [1, 2, 5] as const;

export function App() {
  const { t } = useI18n();
  const isLiveTauri = useMemo(() => isTauriRuntime(), []);

  const [sessions, setSessions] = useState<TraceSessionSummary[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(true);
  const [agentFilter, setAgentFilter] = useState<AgentFilter>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [selectedSummary, setSelectedSummary] = useState<TraceSessionSummary | null>(null);
  const [loaded, setLoaded] = useState<LoadedSessionPayload | null>(null);
  const [loadingTimeline, setLoadingTimeline] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [activeIndex, setActiveIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [speedIdx, setSpeedIdx] = useState(0);
  const [zoom, setZoom] = useState(1);

  const [undoModalOpen, setUndoModalOpen] = useState(false);
  const [undoFileHint, setUndoFileHint] = useState<string | undefined>(undefined);
  const [realUndoTarget, setRealUndoTarget] = useState<RealUndoTarget | null>(null);
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [liveTailEnabled, setLiveTailEnabled] = useState(false);

  // Live Shadow FS Watcher state
  const [diffTab, setDiffTab] = useState<"session" | "live">("session");
  const [watchPath, setWatchPath] = useState<string>("D:\\TraceReel");
  const [watchStatus, setWatchStatus] = useState<WatcherStatus | null>(null);
  const [watchError, setWatchError] = useState<string | null>(null);
  const [watchBusy, setWatchBusy] = useState(false);
  const [liveRevisions, setLiveRevisions] = useState<RevisionWithDiff[]>([]);

  const fetchSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const list = await discoverSessions(80);
      setSessions(list);
      setSelectedSummary((prev) => {
        if (prev) return prev;
        return list.find((s) => (s.event_count_hint ?? 1) > 4) ?? list[0] ?? null;
      });
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    void fetchSessions();
    void getWatchStatus().then((st) => {
      if (st) {
        setWatchStatus(st);
        setWatchPath(st.workspace_root);
      }
    });
  }, [fetchSessions]);

  const refreshLiveRevisions = useCallback(async (targetRoot: string) => {
    if (!targetRoot.trim()) return;
    try {
      const [st, revs] = await Promise.all([
        getWatchStatus(),
        listCapturedRevisions(targetRoot, 60),
      ]);
      if (st) setWatchStatus(st);
      setLiveRevisions(revs);
    } catch {
      // ignore transient poll errors
    }
  }, []);

  useEffect(() => {
    if (!watchStatus?.active && diffTab !== "live") return;
    const root = watchStatus?.workspace_root ?? watchPath;
    void refreshLiveRevisions(root);
    if (!watchStatus?.active) return;

    const timer = window.setInterval(() => {
      void refreshLiveRevisions(root);
    }, 1200);
    return () => window.clearInterval(timer);
  }, [diffTab, refreshLiveRevisions, watchPath, watchStatus?.active, watchStatus?.workspace_root]);

  const handleStartWatch = useCallback(async () => {
    setWatchBusy(true);
    setWatchError(null);
    try {
      const st = await startWorkspaceWatch(watchPath);
      setWatchStatus(st);
      setWatchPath(st.workspace_root);
      setDiffTab("live");
      await refreshLiveRevisions(st.workspace_root);
    } catch (err) {
      setWatchError(err instanceof Error ? err.message : String(err));
    } finally {
      setWatchBusy(false);
    }
  }, [refreshLiveRevisions, watchPath]);

  const handleStopWatch = useCallback(async () => {
    setWatchBusy(true);
    setWatchError(null);
    try {
      const st = await stopWorkspaceWatch();
      setWatchStatus(st);
    } catch (err) {
      setWatchError(err instanceof Error ? err.message : String(err));
    } finally {
      setWatchBusy(false);
    }
  }, []);

  useEffect(() => {
    if (!selectedSummary) return;
    let cancelled = false;
    setLoadingTimeline(true);
    setLoadError(null);
    setIsPlaying(false);
    setZoom(1);

    if (
      !watchStatus?.active &&
      selectedSummary.workspace_root &&
      selectedSummary.workspace_root.trim().length > 3
    ) {
      setWatchPath(selectedSummary.workspace_root);
    }

    loadSession(selectedSummary.agent, selectedSummary.session_id)
      .then((payload) => {
        if (cancelled) return;
        setLoaded(payload);
        const firstDelta = payload.session.events.findIndex(
          (e) => e.kind.type === "file_delta"
        );
        setActiveIndex(firstDelta >= 0 ? firstDelta : 0);
      })
      .catch((err) => {
        if (cancelled) return;
        setLoadError(err instanceof Error ? err.message : String(err));
        setLoaded(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingTimeline(false);
      });

    return () => {
      cancelled = true;
    };
  }, [selectedSummary, watchStatus?.active]);

  const events = loaded?.session.events ?? [];
  const causalGraph = loaded?.causal_graph ?? null;
  const fusionSummary = loaded?.fusion ?? null;
  const fusionWorkspace = loaded?.fusion_workspace ?? null;

  // Live Session Tail
  useEffect(() => {
    if (!liveTailEnabled || !selectedSummary) return;
    let cancelled = false;

    const pollOnce = async () => {
      try {
        const nextPayload = await loadSession(
          selectedSummary.agent,
          selectedSummary.session_id
        );
        if (cancelled) return;
        setLoaded((prev) => {
          const prevLen = prev?.session.events.length ?? 0;
          const nextLen = nextPayload.session.events.length;
          const prevLast = prev?.session.events[prevLen - 1]?.id;
          const nextLast = nextPayload.session.events[nextLen - 1]?.id;
          const prevFused = prev?.fusion?.fused_count ?? 0;
          const nextFused = nextPayload.fusion?.fused_count ?? 0;

          if (prevLen === nextLen && prevLast === nextLast && prevFused === nextFused) {
            return prev;
          }
          setActiveIndex((curIdx) =>
            curIdx >= Math.max(0, prevLen - 2) && nextLen > 0 ? nextLen - 1 : curIdx
          );
          return nextPayload;
        });
      } catch {
        // ignore transient read lock
      }
    };

    const timer = window.setInterval(() => void pollOnce(), 1800);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [liveTailEnabled, selectedSummary]);

  const startMs = useMemo(() => {
    for (const ev of events) {
      if (ev.timestamp_ms != null) return ev.timestamp_ms;
    }
    return null;
  }, [events]);

  useEffect(() => {
    if (!isPlaying || events.length <= 1) return;
    const speed = PLAYBACK_SPEEDS[speedIdx];
    const intervalMs = Math.max(60, Math.round(420 / speed));
    const timer = window.setInterval(() => {
      setActiveIndex((prev) => {
        if (prev >= events.length - 1) {
          setIsPlaying(false);
          return prev;
        }
        return prev + 1;
      });
    }, intervalMs);
    return () => window.clearInterval(timer);
  }, [events.length, isPlaying, speedIdx]);

  const jumpToNextError = useCallback(() => {
    if (events.length === 0) return;
    for (let offset = 1; offset <= events.length; offset++) {
      const idx = (activeIndex + offset) % events.length;
      if (isErrorEvent(events[idx])) {
        setActiveIndex(idx);
        return;
      }
    }
  }, [activeIndex, events]);

  const jumpToNextFileDelta = useCallback(() => {
    if (events.length === 0) return;
    for (let offset = 1; offset <= events.length; offset++) {
      const idx = (activeIndex + offset) % events.length;
      if (events[idx].kind.type === "file_delta") {
        setActiveIndex(idx);
        return;
      }
    }
  }, [activeIndex, events]);

  // Global keyboard shortcuts (including Ctrl+K Command Palette)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((v) => !v);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (undoModalOpen || exportModalOpen || commandOpen) return;

      if (e.code === "Space") {
        e.preventDefault();
        setIsPlaying((p) => !p);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        setIsPlaying(false);
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        setIsPlaying(false);
        setActiveIndex((i) => Math.min(Math.max(0, events.length - 1), i + 1));
      } else if (e.key === "e" || e.key === "E") {
        jumpToNextError();
      } else if (e.key === "f" || e.key === "F") {
        jumpToNextFileDelta();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    commandOpen,
    events.length,
    exportModalOpen,
    jumpToNextError,
    jumpToNextFileDelta,
    undoModalOpen,
  ]);

  const selectedKey = selectedSummary
    ? `${selectedSummary.agent}:${selectedSummary.session_id}`
    : null;

  const openSelectiveUndo = useCallback((fileHint?: string) => {
    setRealUndoTarget(null);
    setUndoFileHint(fileHint);
    setUndoModalOpen(true);
  }, []);

  const openRealUndo = useCallback((target: RealUndoTarget) => {
    setRealUndoTarget(target);
    setUndoFileHint(target.label);
    setUndoModalOpen(true);
  }, []);

  const openRealSingleRevUndo = useCallback(
    (target: { workspaceRoot: string; revId: string; relativePath: string }) => {
      setRealUndoTarget({
        workspaceRoot: target.workspaceRoot,
        revIds: [target.revId],
        label: target.relativePath,
      });
      setUndoFileHint(target.relativePath);
      setUndoModalOpen(true);
    },
    []
  );

  const handleSelectTimelineIndex = useCallback((idx: number) => {
    setIsPlaying(false);
    setActiveIndex(idx);
  }, []);

  const handleRefreshSessions = useCallback(() => {
    void fetchSessions();
  }, [fetchSessions]);

  const isWatching = Boolean(watchStatus?.active);

  // One-click prominent REC action: if already recording, jump straight to Live tab;
  // otherwise pop native OS folder picker & immediately start CAS live recording!
  const handleQuickRecord = useCallback(async () => {
    setDiffTab("live");
    if (watchStatus?.active) return;

    const picked = await pickWorkspaceFolder(watchPath || undefined);
    if (!picked) return;
    setWatchPath(picked);
    setWatchBusy(true);
    setWatchError(null);
    try {
      const status = await startWorkspaceWatch(picked);
      setWatchStatus(status);
      const revs = await listCapturedRevisions(picked, 80);
      setLiveRevisions(revs);
    } catch (err) {
      setWatchError(err instanceof Error ? err.message : String(err));
    } finally {
      setWatchBusy(false);
    }
  }, [watchPath, watchStatus?.active]);

  return (
    <div className="tr-shell flex h-screen w-screen overflow-hidden text-text-primary">
      {/* Dual-Rail Left Navigation (48px Tactile Icon Rail + 256px Workspace Tree) */}
      <SessionSidebar
        sessions={sessions}
        selectedKey={selectedKey}
        agentFilter={agentFilter}
        searchQuery={searchQuery}
        isLoading={loadingSessions}
        isLiveTauri={isLiveTauri}
        isWatching={isWatching}
        activeRightTab={diffTab}
        onSelectSession={setSelectedSummary}
        onAgentFilterChange={setAgentFilter}
        onSearchChange={setSearchQuery}
        onRefresh={handleRefreshSessions}
        onOpenCommandPalette={() => setCommandOpen(true)}
        onOpenExportModal={() => setExportModalOpen(true)}
        onSwitchRightTab={setDiffTab}
      />

      {/* Right Column: Global Top Chrome + Floating Elevated Tactile Workspace Sheet */}
      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Tessera-Style 46px Global Header with Centered Command Pill */}
        <header className="flex h-11.5 shrink-0 items-center justify-between gap-4 px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            {selectedSummary && (
              <span
                title={agentLabel(selectedSummary.agent)}
                className={cx(
                  "size-2 shrink-0 rounded-full",
                  agentDotClass(selectedSummary.agent)
                )}
              />
            )}
            <h1 className="min-w-0 max-w-xs text-body-2-semibold text-text-primary">
              <HoverMarqueeText text={selectedSummary?.title || t.selectSessionPrompt} />
            </h1>
            {selectedSummary && (
              <span className="hidden truncate font-code text-caption-2-regular text-text-tertiary xl:inline">
                {agentLabel(selectedSummary.agent)}
                {selectedSummary.workspace_root
                  ? ` · ${shortPath(selectedSummary.workspace_root)}`
                  : ""}
                {selectedSummary.model ? ` · ${selectedSummary.model}` : ""}
              </span>
            )}
          </div>

          {/* Centered Tactile Command Palette Trigger */}
          <button
            type="button"
            onClick={() => setCommandOpen(true)}
            className="tr-card hidden h-7.5 w-72 cursor-pointer items-center justify-between rounded-lg border border-separator-border px-2.5 text-caption-1-regular text-text-tertiary transition-colors hover:border-border-button-hover hover:text-text-secondary md:flex"
          >
            <span className="inline-flex items-center gap-1.5 truncate">
              <RiSearchLine className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{t.globalSearchPlaceholder}</span>
            </span>
            <Kbd>Ctrl K</Kbd>
          </button>

          {/* Right Global Actions — Prominent Signature REC Button */}
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              disabled={watchBusy}
              onClick={() => void handleQuickRecord()}
              className={cx(
                "inline-flex h-7.5 cursor-pointer items-center gap-2 rounded-lg px-3 text-caption-1-semibold transition-all duration-150 disabled:opacity-50",
                isWatching
                  ? "bg-status-rose-text text-text-white shadow-xs hover:opacity-90"
                  : "border border-status-rose-text/35 bg-status-rose-background/80 text-status-rose-text shadow-2xs hover:bg-status-rose-background"
              )}
            >
              <span
                className={cx(
                  "size-2 shrink-0 rounded-full",
                  isWatching
                    ? "bg-text-white animate-pulse"
                    : "bg-status-rose-text"
                )}
              />
              <span>
                {isWatching
                  ? t.recordingActive(liveRevisions.length)
                  : t.startRecording}
              </span>
            </button>

            <ToolbarButton
              tone="outline"
              icon={RiFileDownloadLine}
              disabled={!selectedSummary}
              onClick={() => setExportModalOpen(true)}
              className="tr-card"
            >
              {t.exportHtmlBtn}
            </ToolbarButton>

            <ToolbarButton
              tone="solid"
              icon={RiHistoryLine}
              onClick={() => openSelectiveUndo(causalGraph?.touched_files[0])}
            >
              {t.selectiveUndo}
            </ToolbarButton>
          </div>
        </header>

        {/* Floating Elevated Inner Workspace Sheet (Video 00:08–00:09 Tactile Surface!) */}
        <main className="tr-sheet mx-2.5 mb-2.5 flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-separator-border">
          {/* Tessera Chromatic Micro-Icon Telemetry Strip + Compact NLE Transport */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-separator-border px-3.5 py-2">
            {/* 4 Chromatic Micro-Icon KPI Tiles */}
            <div className="flex flex-wrap items-center gap-2">
              <KpiMicroPill
                icon={RiGitBranchLine}
                iconBg="bg-status-blue-background text-status-blue-text"
                label={t.kpiCausalTitle}
                value={causalGraph?.edges.length ?? 0}
                extra={
                  fusionSummary && fusionSummary.fused_count > 0
                    ? t.fusedBadge(fusionSummary.fused_count)
                    : undefined
                }
              />
              <KpiMicroPill
                icon={RiToolsLine}
                iconBg="bg-status-orange-background text-status-orange-text"
                label={t.kpiToolsTitle}
                value={causalGraph?.tool_call_count ?? 0}
                extra={
                  selectedSummary && totalTokens(selectedSummary.token_usage) > 0
                    ? formatCompactNumber(totalTokens(selectedSummary.token_usage)) + " tok"
                    : undefined
                }
              />
              <KpiMicroPill
                icon={RiBugLine}
                iconBg="bg-status-rose-background text-status-rose-text"
                label={t.kpiErrorsTitle}
                value={causalGraph?.error_count ?? 0}
                onClick={causalGraph && causalGraph.error_count > 0 ? jumpToNextError : undefined}
              />
              <KpiMicroPill
                icon={RiFileEditLine}
                iconBg="bg-status-lime-background text-status-lime-text"
                label={t.kpiFilesTitle}
                value={causalGraph?.touched_files.length ?? 0}
                onClick={
                  causalGraph && causalGraph.touched_files.length > 0
                    ? jumpToNextFileDelta
                    : undefined
                }
              />
            </div>

            {/* Integrated Compact NLE Transport Controls (REC + PLAY Iconic Pair!) */}
            <div className="flex items-center gap-1">
              <button
                type="button"
                disabled={watchBusy}
                title={isWatching ? t.stopRecording : t.startRecording}
                onClick={() => {
                  if (isWatching) {
                    void handleStopWatch();
                  } else {
                    void handleQuickRecord();
                  }
                }}
                className={cx(
                  "mr-1 inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-caption-1-semibold transition-all duration-150 disabled:opacity-50",
                  isWatching
                    ? "bg-status-rose-text text-text-white shadow-2xs hover:opacity-90"
                    : "border border-status-rose-text/30 bg-status-rose-background/70 text-status-rose-text hover:bg-status-rose-background"
                )}
              >
                <span
                  className={cx(
                    "size-2 shrink-0 rounded-full",
                    isWatching ? "bg-text-white animate-pulse" : "bg-status-rose-text"
                  )}
                />
                <span>{isWatching ? t.recActiveShort : t.recShort}</span>
              </button>

              <ToolbarButton
                iconOnly
                icon={RiSkipBackLine}
                aria-label={t.prevEvent}
                title={t.prevEvent}
                disabled={events.length === 0 || activeIndex === 0}
                onClick={() => {
                  setIsPlaying(false);
                  setActiveIndex((i) => Math.max(0, i - 1));
                }}
              />
              <ToolbarButton
                tone="solid"
                icon={isPlaying ? RiPauseFill : RiPlayFill}
                disabled={events.length <= 1}
                onClick={() => setIsPlaying((p) => !p)}
              >
                {isPlaying ? t.pause : t.play}
              </ToolbarButton>
              <ToolbarButton
                iconOnly
                icon={RiSkipForwardLine}
                aria-label={t.nextEvent}
                title={t.nextEvent}
                disabled={events.length === 0 || activeIndex >= events.length - 1}
                onClick={() => {
                  setIsPlaying(false);
                  setActiveIndex((i) => Math.min(events.length - 1, i + 1));
                }}
              />
              <ToolbarButton
                onClick={() => setSpeedIdx((i) => (i + 1) % PLAYBACK_SPEEDS.length)}
                className="font-code tabular-nums"
              >
                {PLAYBACK_SPEEDS[speedIdx]}x
              </ToolbarButton>

              <span className="mx-1 h-4 w-px bg-separator-border" aria-hidden />

              <ToolbarButton
                icon={RiPulseLine}
                active={liveTailEnabled}
                onClick={() => setLiveTailEnabled((v) => !v)}
                className={cx(liveTailEnabled && "text-status-lime-text")}
              >
                {liveTailEnabled ? t.liveTailOn : t.liveTailOff}
              </ToolbarButton>

              <span className="mx-1 h-4 w-px bg-separator-border" aria-hidden />

              <span className="font-code text-caption-2-medium text-text-secondary tabular-nums">
                {events.length > 0 ? t.frameCounter(activeIndex + 1, events.length) : t.noEvents}
              </span>

              <ToolbarButton
                iconOnly
                icon={RiZoomOutLine}
                aria-label={t.zoomOut}
                title={t.zoomOut}
                disabled={zoom <= 1}
                onClick={() => setZoom((z) => Math.max(1, Number((z / 1.4).toFixed(2))))}
              />
              <span className="w-8 text-center font-code text-caption-2-medium text-text-tertiary tabular-nums">
                {zoom.toFixed(1)}x
              </span>
              <ToolbarButton
                iconOnly
                icon={RiZoomInLine}
                aria-label={t.zoomIn}
                title={t.zoomIn}
                disabled={zoom >= 12}
                onClick={() => setZoom((z) => Math.min(12, Number((z * 1.4).toFixed(2))))}
              />
            </div>
          </div>

          {/* 120fps Precision Canvas Timeline */}
          {loadingTimeline ? (
            <div className="tr-hatch flex h-[162px] shrink-0 items-center justify-center gap-2 border-b border-separator-border text-caption-1-medium text-text-secondary">
              <Spinner size="sm" />
              <span>{t.loadingTimeline}</span>
            </div>
          ) : loadError ? (
            <div className="flex h-[162px] shrink-0 items-center justify-center border-b border-separator-border bg-status-rose-background/30 p-4 text-caption-1-medium text-status-rose-text">
              {t.loadFailed(loadError)}
            </div>
          ) : (
            <TimelineCanvas
              events={events}
              causalGraph={causalGraph}
              activeIndex={activeIndex}
              isPlaying={isPlaying}
              zoom={zoom}
              onSelectIndex={handleSelectTimelineIndex}
              onZoomChange={setZoom}
            />
          )}

          {/* Bottom 50/50 Split Workbench inside Elevated Sheet */}
          <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-separator-border lg:grid-cols-2 lg:grid-rows-1 lg:divide-x lg:divide-y-0">
            <EventInspector
              events={events}
              causalGraph={causalGraph}
              activeIndex={activeIndex}
              isPlaying={isPlaying}
              startMs={startMs}
              fusionWorkspace={fusionWorkspace}
              onSelectIndex={handleSelectTimelineIndex}
              onOpenSelectiveUndo={openSelectiveUndo}
              onOpenRealUndo={openRealSingleRevUndo}
            />

            <DiffWorkbench
              events={events}
              activeIndex={activeIndex}
              touchedFiles={causalGraph?.touched_files ?? []}
              activeTab={diffTab}
              onTabChange={setDiffTab}
              watchPath={watchPath}
              onWatchPathChange={setWatchPath}
              watchStatus={watchStatus}
              watchError={watchError}
              watchBusy={watchBusy}
              liveRevisions={liveRevisions}
              onQuickRecord={() => void handleQuickRecord()}
              onStartWatch={() => void handleStartWatch()}
              onStopWatch={() => void handleStopWatch()}
              onSelectIndex={handleSelectTimelineIndex}
              onOpenSelectiveUndo={openSelectiveUndo}
              onOpenRealUndo={openRealUndo}
            />
          </div>
        </main>
      </div>

      {/* Modals */}
      <CommandPaletteModal
        isOpen={commandOpen}
        sessions={sessions}
        onOpenChange={setCommandOpen}
        onSelectSession={setSelectedSummary}
      />

      <SelectiveUndoModal
        isOpen={undoModalOpen}
        fileHint={undoFileHint}
        realTarget={realUndoTarget}
        onOpenChange={setUndoModalOpen}
        onRealRollbackApplied={() => {
          const root = watchStatus?.workspace_root ?? watchPath;
          void refreshLiveRevisions(root);
        }}
      />

      <ExportHtmlModal
        isOpen={exportModalOpen}
        session={selectedSummary}
        onOpenChange={setExportModalOpen}
      />
    </div>
  );
}

function KpiMicroPill({
  icon: Icon,
  iconBg,
  label,
  value,
  extra,
  onClick,
}: {
  icon: typeof RiBugLine;
  iconBg: string;
  label: string;
  value: number;
  extra?: string;
  onClick?: () => void;
}) {
  const Tag = onClick ? "button" : "div";
  return (
    <Tag
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cx(
        "inline-flex items-center gap-2 rounded-xl border border-separator-border/80 bg-background-secondary-default/45 px-2.5 py-1.5 text-left transition-colors duration-150",
        onClick && "cursor-pointer hover:border-border-button-hover hover:bg-background-secondary-hover"
      )}
    >
      <span
        className={cx(
          "flex size-6 shrink-0 items-center justify-center rounded-lg",
          iconBg
        )}
      >
        <Icon className="size-3.5" aria-hidden />
      </span>
      <span className="flex items-baseline gap-1.5">
        <span className="font-code text-body-2-semibold text-text-primary tabular-nums">
          {value}
        </span>
        <span className="text-caption-2-regular text-text-tertiary">{label}</span>
        {extra && (
          <span className="font-code text-caption-2-medium text-accent-500">{extra}</span>
        )}
      </span>
    </Tag>
  );
}
