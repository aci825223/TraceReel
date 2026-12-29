import { useCallback, useEffect, useMemo, useState } from "react";
import {
  RiBugLine,
  RiFileEditLine,
  RiGitBranchLine,
  RiHistoryLine,
  RiPauseFill,
  RiPlayFill,
  RiSkipBackLine,
  RiSkipForwardLine,
  RiZoomInLine,
  RiZoomOutLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { Kbd } from "@/components/base/kbd/kbd";
import { Spinner } from "@/components/base/spinner/spinner";
import { DiffWorkbench } from "@/components/tracereel/DiffWorkbench";
import { EventInspector } from "@/components/tracereel/EventInspector";
import { SelectiveUndoModal } from "@/components/tracereel/SelectiveUndoModal";
import {
  type AgentFilter,
  SessionSidebar,
} from "@/components/tracereel/SessionSidebar";
import { TimelineCanvas } from "@/components/tracereel/TimelineCanvas";
import {
  agentChipColor,
  agentLabel,
  formatCompactNumber,
  isErrorEvent,
  shortPath,
  totalTokens,
} from "@/lib/format";
import { useI18n } from "@/lib/i18n";
import { discoverSessions, isTauriRuntime, loadSession } from "@/lib/ipc";
import type { LoadedSessionPayload, TraceSessionSummary } from "@/types/trace";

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
  }, [fetchSessions]);

  useEffect(() => {
    if (!selectedSummary) return;
    let cancelled = false;
    setLoadingTimeline(true);
    setLoadError(null);
    setIsPlaying(false);
    setZoom(1);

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
  }, [selectedSummary]);

  const events = loaded?.session.events ?? [];
  const causalGraph = loaded?.causal_graph ?? null;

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

  const openSelectiveUndo = (fileHint?: string) => {
    setUndoFileHint(fileHint);
    setUndoModalOpen(true);
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-background-full text-text-primary">
      {/* Left Multi-Agent Session Navigator */}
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
        onRefresh={() => void fetchSessions()}
      />

      {/* Right Main Flight Recorder Stage */}
      <main className="flex min-w-0 flex-1 flex-col gap-3 overflow-hidden p-4">
        {/* Top Session Telemetry Bar */}
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-separator-border bg-background-primary-default px-4 py-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {selectedSummary && (
                <Chip variant="caption" color={agentChipColor(selectedSummary.agent)}>
                  {agentLabel(selectedSummary.agent)}
                </Chip>
              )}
              <h1 className="truncate text-headline-semibold text-text-primary">
                {selectedSummary?.title || t.selectSessionPrompt}
              </h1>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-caption-1-regular text-text-tertiary">
              <span className="font-code">
                {selectedSummary?.workspace_root
                  ? shortPath(selectedSummary.workspace_root)
                  : "—"}
              </span>
              {selectedSummary?.model && (
                <>
                  <span>·</span>
                  <span className="font-code text-text-secondary">{selectedSummary.model}</span>
                </>
              )}
              {selectedSummary && totalTokens(selectedSummary.token_usage) > 0 && (
                <>
                  <span>·</span>
                  <span className="font-code text-status-yellow-text">
                    {t.tokensLabel(formatCompactNumber(totalTokens(selectedSummary.token_usage)))}
                  </span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {causalGraph && (
              <div className="hidden items-center gap-2 xl:flex">
                <Chip variant="caption" color="soft">
                  <RiGitBranchLine className="mr-1 size-3.5" aria-hidden />
                  {t.causalEdges(causalGraph.edges.length)}
                </Chip>
                <Chip variant="caption" color="soft">
                  {t.toolsCount(causalGraph.tool_call_count)}
                </Chip>
                <Chip
                  variant="caption"
                  color={causalGraph.error_count > 0 ? "rose" : "lime"}
                >
                  {t.errorsCount(causalGraph.error_count)}
                </Chip>
                <Chip variant="caption" color="lime">
                  {t.filesCount(causalGraph.touched_files.length)}
                </Chip>
              </div>
            )}

            <Button
              variant="primary"
              size="small"
              leadingIcon={RiHistoryLine}
              onClick={() => openSelectiveUndo(causalGraph?.touched_files[0])}
            >
              {t.selectiveUndo}
            </Button>
          </div>
        </header>

        {/* NLE Transport Controls Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-separator-border bg-background-secondary-default px-3 py-2">
          <div className="flex items-center gap-1.5">
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              leadingIcon={RiSkipBackLine}
              aria-label={t.prevEvent}
              disabled={events.length === 0 || activeIndex === 0}
              onClick={() => {
                setIsPlaying(false);
                setActiveIndex((i) => Math.max(0, i - 1));
              }}
            />
            <Button
              variant="primary"
              size="xs"
              leadingIcon={isPlaying ? RiPauseFill : RiPlayFill}
              disabled={events.length <= 1}
              onClick={() => setIsPlaying((p) => !p)}
            >
              {isPlaying ? t.pause : t.play}
            </Button>
            <Button
              variant="secondary"
              size="xs"
              iconOnly
              leadingIcon={RiSkipForwardLine}
              aria-label={t.nextEvent}
              disabled={events.length === 0 || activeIndex >= events.length - 1}
              onClick={() => {
                setIsPlaying(false);
                setActiveIndex((i) => Math.min(events.length - 1, i + 1));
              }}
            />

            <Button
              variant="ghost"
              size="xs"
              onClick={() => setSpeedIdx((i) => (i + 1) % PLAYBACK_SPEEDS.length)}
            >
              {PLAYBACK_SPEEDS[speedIdx]}x
            </Button>

            <span className="mx-1 h-4 w-px bg-separator-border" aria-hidden />

            <Button
              variant="ghost"
              size="xs"
              leadingIcon={RiBugLine}
              disabled={!causalGraph || causalGraph.error_count === 0}
              onClick={jumpToNextError}
            >
              {t.nextError}
            </Button>
            <Button
              variant="ghost"
              size="xs"
              leadingIcon={RiFileEditLine}
              disabled={!causalGraph || causalGraph.touched_files.length === 0}
              onClick={jumpToNextFileDelta}
            >
              {t.nextFileEdit}
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <span className="font-code text-caption-1-medium text-text-secondary">
              {events.length > 0 ? t.frameCounter(activeIndex + 1, events.length) : t.noEvents}
            </span>
            <span className="hidden items-center gap-1 text-caption-2-regular text-text-tertiary lg:inline-flex">
              <Kbd>Space</Kbd>
              <Kbd>←</Kbd>
              <Kbd>→</Kbd>
            </span>

            <span className="mx-1 h-4 w-px bg-separator-border" aria-hidden />

            <Button
              variant="ghost"
              size="xs"
              iconOnly
              leadingIcon={RiZoomOutLine}
              aria-label={t.zoomOut}
              disabled={zoom <= 1}
              onClick={() => setZoom((z) => Math.max(1, Number((z / 1.4).toFixed(2))))}
            />
            <span className="w-10 text-center font-code text-caption-2-medium text-text-secondary">
              {zoom.toFixed(1)}x
            </span>
            <Button
              variant="ghost"
              size="xs"
              iconOnly
              leadingIcon={RiZoomInLine}
              aria-label={t.zoomIn}
              disabled={zoom >= 12}
              onClick={() => setZoom((z) => Math.min(12, Number((z * 1.4).toFixed(2))))}
            />
          </div>
        </div>

        {/* 120fps Three-Track Canvas NLE Timeline */}
        {loadingTimeline ? (
          <div className="flex h-[190px] items-center justify-center gap-2 rounded-2xl border border-separator-border bg-background-primary-default text-body-2-medium text-text-secondary">
            <Spinner size="sm" />
            <span>{t.loadingTimeline}</span>
          </div>
        ) : loadError ? (
          <div className="flex h-[190px] items-center justify-center rounded-2xl border border-separator-border bg-status-rose-background/40 p-4 text-body-2-medium text-status-rose-text">
            {t.loadFailed(loadError)}
          </div>
        ) : (
          <TimelineCanvas
            events={events}
            causalGraph={causalGraph}
            activeIndex={activeIndex}
            zoom={zoom}
            onSelectIndex={(idx) => {
              setIsPlaying(false);
              setActiveIndex(idx);
            }}
            onZoomChange={setZoom}
          />
        )}

        {/* Bottom Split Workbench: Event Inspector + Virtual Diff Viewer */}
        <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-2">
          <EventInspector
            events={events}
            causalGraph={causalGraph}
            activeIndex={activeIndex}
            startMs={startMs}
            onSelectIndex={(idx) => {
              setIsPlaying(false);
              setActiveIndex(idx);
            }}
            onOpenSelectiveUndo={openSelectiveUndo}
          />

          <DiffWorkbench
            events={events}
            activeIndex={activeIndex}
            touchedFiles={causalGraph?.touched_files ?? []}
            onSelectIndex={(idx) => {
              setIsPlaying(false);
              setActiveIndex(idx);
            }}
            onOpenSelectiveUndo={openSelectiveUndo}
          />
        </div>
      </main>

      {/* Selective Step Undo Modal */}
      <SelectiveUndoModal
        isOpen={undoModalOpen}
        fileHint={undoFileHint}
        onOpenChange={setUndoModalOpen}
      />
    </div>
  );
}
