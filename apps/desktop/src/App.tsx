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
  RiRecordCircleLine,
  RiSkipBackLine,
  RiSkipForwardLine,
  RiZoomInLine,
  RiZoomOutLine,
} from "@remixicon/react";
import { Kbd } from "@/components/base/kbd/kbd";
import { Spinner } from "@/components/base/spinner/spinner";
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

  // Refresh live captured revisions while watcher is active or when viewing Live tab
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

    // Pre-fill watchPath with a real subfolder workspace when not actively watching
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

  // Live Session Tail (auto-refresh active session + fused CAS revisions every 1.8s without flicker)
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
          // If user was parked at the tail, follow new events smoothly
          setActiveIndex((curIdx) =>
            curIdx >= Math.max(0, prevLen - 2) && nextLen > 0 ? nextLen - 1 : curIdx
          );
          return nextPayload;
        });
      } catch {
        // ignore transient read lock during live write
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

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (undoModalOpen) return;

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
  }, [events.length, jumpToNextError, jumpToNextFileDelta, undoModalOpen]);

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
    setUndoFileHint(target.relativePath);
    setUndoModalOpen(true);
  }, []);

  const handleSelectTimelineIndex = useCallback((idx: number) => {
    setIsPlaying(false);
    setActiveIndex(idx);
  }, []);

  const handleRefreshSessions = useCallback(() => {
    void fetchSessions();
  }, [fetchSessions]);

  const isWatching = Boolean(watchStatus?.active);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background-full text-text-primary">
      {/* Left T3/Orca Workspace Session Navigator */}
      <SessionSidebar
        sessions={sessions}
        selectedKey={selectedKey}
        agentFilter={agentFilter}
        searchQuery={searchQuery}
        isLoading={loadingSessions}
        isLiveTauri={isLiveTauri}
        onSelectSession={setSelectedSummary}
        onAgentFilterChange={setAgentFilter}
        onSearchChange={setSearchQuery}
        onRefresh={handleRefreshSessions}
      />

      {/* Right Edge-to-Edge Studio Workbench */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden bg-background-primary-default">
        {/* 44px Unified Titlebar / Session Telemetry Strip */}
        <header className="flex h-11 shrink-0 items-center justify-between gap-4 border-b border-separator-border px-4">
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            {selectedSummary && (
              <span
                title={agentLabel(selectedSummary.agent)}
                className={cx(
                  "size-2 shrink-0 rounded-full",
                  agentDotClass(selectedSummary.agent)
                )}
              />
            )}
            <h1 className="min-w-0 max-w-md text-body-2-semibold text-text-primary">
              <HoverMarqueeText text={selectedSummary?.title || t.selectSessionPrompt} />
            </h1>
            {selectedSummary && (
              <span className="hidden truncate font-code text-caption-2-regular text-text-tertiary md:inline">
                {agentLabel(selectedSummary.agent)}
                {selectedSummary.workspace_root
                  ? ` · ${shortPath(selectedSummary.workspace_root)}`
                  : ""}
                {selectedSummary.model ? ` · ${selectedSummary.model}` : ""}
              </span>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {causalGraph && (
              <div className="mr-1 hidden items-center gap-3 font-code text-caption-2-regular text-text-secondary tabular-nums xl:flex">
                <span className="inline-flex items-center gap-1">
                  <RiGitBranchLine className="size-3.5 text-text-tertiary" aria-hidden />
                  {t.causalEdges(causalGraph.edges.length)}
                </span>
                <span>{t.toolsCount(causalGraph.tool_call_count)}</span>
                <span
                  className={
                    causalGraph.error_count > 0 ? "text-status-rose-text" : "text-text-tertiary"
                  }
                >
                  {t.errorsCount(causalGraph.error_count)}
                </span>
                <span className="text-status-lime-text">
                  {t.filesCount(causalGraph.touched_files.length)}
                </span>
                {fusionSummary && fusionSummary.fused_count > 0 && (
                  <span className="text-status-purple-text">
                    {t.fusedBadge(fusionSummary.fused_count)}
                  </span>
                )}
                {selectedSummary && totalTokens(selectedSummary.token_usage) > 0 && (
                  <span className="text-text-tertiary">
                    {t.tokensLabel(formatCompactNumber(totalTokens(selectedSummary.token_usage)))}
                  </span>
                )}
              </div>
            )}

            <ToolbarButton
              tone="outline"
              icon={RiRecordCircleLine}
              onClick={() => setDiffTab("live")}
              className={cx(
                isWatching && "border-status-rose-text/40 text-status-rose-text"
              )}
            >
              {isWatching
                ? t.recordingActive(liveRevisions.length)
                : t.startRecording}
            </ToolbarButton>

            <ToolbarButton
              tone="outline"
              icon={RiFileDownloadLine}
              disabled={!selectedSummary}
              onClick={() => setExportModalOpen(true)}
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

        {/* 38px Strictly Uniform Monochrome NLE Transport Strip */}
        <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-separator-border bg-background-secondary-default/40 px-3">
          <div className="flex items-center gap-1">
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

            <span className="mx-1.5 h-4 w-px bg-separator-border" aria-hidden />

            <ToolbarButton
              icon={RiBugLine}
              disabled={!causalGraph || causalGraph.error_count === 0}
              onClick={jumpToNextError}
            >
              {t.nextError}
            </ToolbarButton>
            <ToolbarButton
              icon={RiFileEditLine}
              disabled={!causalGraph || causalGraph.touched_files.length === 0}
              onClick={jumpToNextFileDelta}
            >
              {t.nextFileEdit}
            </ToolbarButton>

            <span className="mx-1.5 h-4 w-px bg-separator-border" aria-hidden />

            <ToolbarButton
              icon={RiPulseLine}
              active={liveTailEnabled}
              onClick={() => setLiveTailEnabled((v) => !v)}
              className={cx(liveTailEnabled && "text-status-lime-text")}
            >
              {liveTailEnabled ? t.liveTailOn : t.liveTailOff}
            </ToolbarButton>
          </div>

          <div className="flex items-center gap-1.5">
            <span className="font-code text-caption-1-medium text-text-secondary tabular-nums">
              {events.length > 0 ? t.frameCounter(activeIndex + 1, events.length) : t.noEvents}
            </span>
            <span className="hidden items-center gap-1 pl-1 text-caption-2-regular text-text-tertiary lg:inline-flex">
              <Kbd>Space</Kbd>
              <Kbd>←</Kbd>
              <Kbd>→</Kbd>
            </span>

            <span className="mx-1.5 h-4 w-px bg-separator-border" aria-hidden />

            <ToolbarButton
              iconOnly
              icon={RiZoomOutLine}
              aria-label={t.zoomOut}
              title={t.zoomOut}
              disabled={zoom <= 1}
              onClick={() => setZoom((z) => Math.max(1, Number((z / 1.4).toFixed(2))))}
            />
            <span className="w-9 text-center font-code text-caption-2-medium text-text-secondary tabular-nums">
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

        {/* Edge-to-Edge Precision Canvas Timeline */}
        {loadingTimeline ? (
          <div className="flex h-[162px] shrink-0 items-center justify-center gap-2 border-b border-separator-border bg-background-full text-caption-1-medium text-text-secondary">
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

        {/* Bottom 50/50 Hairline Split Workbench */}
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
            onOpenRealUndo={openRealUndo}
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
            onStartWatch={() => void handleStartWatch()}
            onStopWatch={() => void handleStopWatch()}
            onSelectIndex={handleSelectTimelineIndex}
            onOpenSelectiveUndo={openSelectiveUndo}
            onOpenRealUndo={openRealUndo}
          />
        </div>
      </main>

      {/* Selective Step Undo Modal (Supports BOTH Real Workspace & Sandbox Demo) */}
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

      {/* Redacted Standalone Interactive HTML Export Modal */}
      <ExportHtmlModal
        isOpen={exportModalOpen}
        session={selectedSummary}
        onOpenChange={setExportModalOpen}
      />
    </div>
  );
}
