import { memo, useEffect, useMemo, useRef, useState } from "react";
import {
  RiArrowLeftUpLine,
  RiArrowRightDownLine,
  RiHistoryLine,
  RiTerminalBoxLine,
} from "@remixicon/react";
import { HoverMarqueeText } from "@/components/tracereel/HoverMarqueeText";
import { ToolbarButton } from "@/components/tracereel/ToolbarButton";
import {
  eventHeadline,
  formatClockOffset,
  formatCompactNumber,
  formatDurationMs,
  isErrorEvent,
  shortPath,
  totalTokens,
} from "@/lib/format";
import {
  localizedConfidenceLabel,
  localizedEventBadge,
  localizedFileChangeKind,
  useI18n,
} from "@/lib/i18n";
import type { CausalGraph, EventKind, TraceEvent } from "@/types/trace";
import { cx } from "@/utils/cx";

interface EventInspectorProps {
  events: TraceEvent[];
  causalGraph: CausalGraph | null;
  activeIndex: number;
  isPlaying: boolean;
  startMs: number | null;
  fusionWorkspace?: string | null;
  onSelectIndex: (index: number) => void;
  onOpenSelectiveUndo: (fileHint?: string) => void;
  onOpenRealUndo?: (target: {
    workspaceRoot: string;
    revId: string;
    relativePath: string;
  }) => void;
}

const ROW_HEIGHT = 28;
const LIST_PAD_Y = 6;
const OVERSCAN = 14;

function eventAccentTone(kind: EventKind): { dot: string; text: string } {
  switch (kind.type) {
    case "user_prompt":
      return { dot: "bg-text-primary", text: "text-text-primary" };
    case "assistant_message":
      return { dot: "bg-status-cyan-text", text: "text-status-cyan-text" };
    case "reasoning":
      return { dot: "bg-status-purple-text", text: "text-text-tertiary" };
    case "tool_call":
      return { dot: "bg-text-tertiary", text: "text-text-secondary" };
    case "tool_result":
      return kind.is_error
        ? { dot: "bg-status-rose-text", text: "text-status-rose-text" }
        : { dot: "bg-text-tertiary", text: "text-text-tertiary" };
    case "command_execution":
      return kind.exit_code && kind.exit_code !== 0
        ? { dot: "bg-status-rose-text", text: "text-status-rose-text" }
        : { dot: "bg-status-orange-text", text: "text-status-orange-text" };
    case "file_delta":
      return kind.change_kind === "deleted"
        ? { dot: "bg-status-rose-text", text: "text-status-rose-text" }
        : { dot: "bg-status-lime-text", text: "text-status-lime-text" };
    case "token_usage":
      return { dot: "bg-status-yellow-text", text: "text-text-tertiary" };
    case "checkpoint":
    case "subagent_spawn":
      return { dot: "bg-status-purple-text", text: "text-status-purple-text" };
    case "error":
      return { dot: "bg-status-rose-text", text: "text-status-rose-text" };
    case "session_meta":
      return { dot: "bg-text-tertiary", text: "text-text-tertiary" };
  }
}

export const EventInspector = memo(function EventInspector({
  events,
  causalGraph,
  activeIndex,
  isPlaying,
  startMs,
  fusionWorkspace,
  onSelectIndex,
  onOpenSelectiveUndo,
  onOpenRealUndo,
}: EventInspectorProps) {
  const { locale, t } = useI18n();
  const activeEvent = events[activeIndex] ?? null;

  const scrollerRef = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportH, setViewportH] = useState(360);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  // Smooth rAF scroll camera controller (StrictMode-safe!)
  const targetScrollRef = useRef<number | null>(null);
  const rafScrollRef = useRef<number | null>(null);
  const userWheelPauseUntilRef = useRef<number>(0);

  const stopScrollAnim = () => {
    if (rafScrollRef.current != null) {
      window.cancelAnimationFrame(rafScrollRef.current);
      rafScrollRef.current = null;
    }
    targetScrollRef.current = null;
  };

  // Measure virtual scroller viewport height
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el) return;
    setViewportH(el.clientHeight || 360);
    const ro = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect.height;
      if (h && h > 0) setViewportH(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Reset scroll cleanly when switching sessions
  useEffect(() => {
    stopScrollAnim();
    const el = scrollerRef.current;
    if (el) {
      const target = Math.max(0, LIST_PAD_Y + activeIndex * ROW_HEIGHT - (el.clientHeight || 360) * 0.35);
      el.scrollTop = target;
      setScrollTop(target);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [causalGraph?.session_id]);

  // Smoothly keep the active row centered/framed whenever activeIndex advances
  useEffect(() => {
    const el = scrollerRef.current;
    if (!el || events.length === 0) return;

    // Only pause auto-follow when user actively wheeled AND playback is NOT running
    if (!isPlaying && performance.now() < userWheelPauseUntilRef.current) return;

    const rowTop = LIST_PAD_Y + activeIndex * ROW_HEIGHT;
    const rowBottom = rowTop + ROW_HEIGHT;
    const currentScroll = targetScrollRef.current ?? el.scrollTop;
    const viewH = el.clientHeight || viewportH;
    const viewTop = currentScroll;
    const viewBottom = viewTop + viewH;

    let desired: number | null = null;
    if (isPlaying) {
      // During playback, continuously glide camera so active row stays smoothly around ~40% height
      const ideal = rowTop - viewH * 0.4;
      if (Math.abs(ideal - currentScroll) > 10) {
        desired = ideal;
      }
    } else {
      // During manual click / arrow stepping, glide smoothly if row nears top/bottom margin
      const padTop = Math.min(72, viewH * 0.2);
      const padBottom = Math.min(84, viewH * 0.24);
      if (rowBottom > viewBottom - padBottom) {
        desired = rowTop - viewH * 0.42;
      } else if (rowTop < viewTop + padTop) {
        desired = rowTop - viewH * 0.35;
      }
    }

    if (desired == null) return;
    const maxScroll = Math.max(0, el.scrollHeight - viewH);
    targetScrollRef.current = Math.min(maxScroll, Math.max(0, desired));

    // Start single rAF glide loop if not already active
    if (rafScrollRef.current != null) return;

    let lastTime = performance.now();
    const tick = (now: number) => {
      const node = scrollerRef.current;
      const goal = targetScrollRef.current;
      if (!node || goal == null) {
        rafScrollRef.current = null;
        return;
      }
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const diff = goal - node.scrollTop;
      if (Math.abs(diff) < 0.8) {
        node.scrollTop = goal;
        targetScrollRef.current = null;
        rafScrollRef.current = null;
        return;
      }

      // Silky critically-damped glide; let native onScroll update React virtual slice
      const alpha = 1 - Math.exp(-11 * dt);
      node.scrollTop = node.scrollTop + diff * alpha;
      rafScrollRef.current = window.requestAnimationFrame(tick);
    };

    rafScrollRef.current = window.requestAnimationFrame(tick);
  }, [activeIndex, events.length, isPlaying, viewportH]);

  // StrictMode-safe cleanup: ALWAYS null out rafScrollRef.current!
  useEffect(() => {
    return () => {
      stopScrollAnim();
    };
  }, []);

  const idToIndex = useMemo(() => {
    const map = new Map<string, number>();
    events.forEach((e, idx) => map.set(e.id, idx));
    return map;
  }, [events]);

  const { upstream, downstream } = useMemo(() => {
    if (!activeEvent || !causalGraph) return { upstream: [], downstream: [] };
    const up: Array<{ idx: number; relation: string; event: TraceEvent }> = [];
    const down: Array<{ idx: number; relation: string; event: TraceEvent }> = [];

    for (const edge of causalGraph.edges) {
      if (edge.to_event_id === activeEvent.id) {
        const idx = idToIndex.get(edge.from_event_id);
        if (idx != null) up.push({ idx, relation: edge.relation, event: events[idx] });
      } else if (edge.from_event_id === activeEvent.id) {
        const idx = idToIndex.get(edge.to_event_id);
        if (idx != null) down.push({ idx, relation: edge.relation, event: events[idx] });
      }
    }
    return { upstream: up, downstream: down };
  }, [activeEvent, causalGraph, events, idToIndex]);

  // True scroll-driven virtual slice — continuously renders every visible row from #1 to #N
  const totalHeight = events.length * ROW_HEIGHT + LIST_PAD_Y * 2;
  const startIndex = Math.max(0, Math.floor((scrollTop - LIST_PAD_Y) / ROW_HEIGHT) - OVERSCAN);
  const endIndex = Math.min(
    events.length,
    Math.ceil((scrollTop + viewportH - LIST_PAD_Y) / ROW_HEIGHT) + OVERSCAN
  );

  const visibleSlice = useMemo(
    () => events.slice(startIndex, endIndex),
    [events, startIndex, endIndex]
  );

  const firstVisibleSeq = Math.min(
    events.length,
    Math.max(1, Math.floor(Math.max(0, scrollTop - LIST_PAD_Y) / ROW_HEIGHT) + 1)
  );
  const lastVisibleSeq = Math.min(
    events.length,
    Math.max(
      firstVisibleSeq,
      Math.ceil(Math.max(0, scrollTop + viewportH - LIST_PAD_Y) / ROW_HEIGHT)
    )
  );

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background-primary-default">
      {/* Fixed-Height Detail Card (h-[144px]) so playback NEVER causes vertical layout jitter! */}
      <div className="flex h-[148px] shrink-0 flex-col gap-2 overflow-hidden border-b border-separator-border bg-background-secondary-default/40 px-4 py-3">
        {activeEvent ? (
          <>
            <div className="flex shrink-0 items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 text-caption-1-medium">
                <span className="shrink-0 font-code text-text-tertiary">
                  {t.stepLabel(activeEvent.seq)}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5 text-text-primary">
                  <span
                    className={cx("size-1.5 rounded-full", eventAccentTone(activeEvent.kind).dot)}
                  />
                  {localizedEventBadge(activeEvent.kind, locale)}
                </span>
                <span className="text-text-tertiary">·</span>
                <span className="truncate text-text-secondary">
                  {localizedConfidenceLabel(activeEvent.confidence, locale)}
                </span>
                {activeEvent.timestamp_ms != null && startMs != null && (
                  <>
                    <span className="text-text-tertiary">·</span>
                    <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary">
                      {formatClockOffset(activeEvent.timestamp_ms, startMs)}
                    </span>
                  </>
                )}
              </div>

              {activeEvent.kind.type === "file_delta" && (
                <ToolbarButton
                  tone={activeEvent.id.startsWith("cas-rev:") ? "solid" : "outline"}
                  icon={RiHistoryLine}
                  onClick={() => {
                    if (activeEvent.kind.type !== "file_delta") return;
                    if (
                      activeEvent.id.startsWith("cas-rev:") &&
                      fusionWorkspace &&
                      onOpenRealUndo
                    ) {
                      onOpenRealUndo({
                        workspaceRoot: fusionWorkspace,
                        revId: activeEvent.id.slice("cas-rev:".length),
                        relativePath: activeEvent.kind.path,
                      });
                    } else {
                      onOpenSelectiveUndo(activeEvent.kind.path);
                    }
                  }}
                >
                  {activeEvent.id.startsWith("cas-rev:")
                    ? t.realUndoThisRevision
                    : t.selectiveUndoStep}
                </ToolbarButton>
              )}
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto">
              <EventPayloadDetail event={activeEvent} />
            </div>

            {(upstream.length > 0 || downstream.length > 0) && (
              <div className="flex shrink-0 items-center gap-1.5 overflow-x-auto">
                {upstream.slice(0, 3).map((u) => (
                  <button
                    key={`up-${u.idx}-${u.relation}`}
                    type="button"
                    onClick={() => onSelectIndex(u.idx)}
                    className="inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-separator-border bg-background-primary-default px-1.5 text-caption-2-medium text-text-secondary transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary"
                  >
                    <RiArrowLeftUpLine className="size-3 text-text-tertiary" aria-hidden />
                    <span>{t.causedBy(u.event.seq)}</span>
                  </button>
                ))}
                {downstream.slice(0, 4).map((d) => (
                  <button
                    key={`dn-${d.idx}-${d.relation}`}
                    type="button"
                    onClick={() => onSelectIndex(d.idx)}
                    className="inline-flex h-5.5 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-separator-border bg-background-primary-default px-1.5 text-caption-2-medium text-text-secondary transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary"
                  >
                    <RiArrowRightDownLine className="size-3 text-status-lime-text" aria-hidden />
                    <span>{t.triggered(d.event.seq)}</span>
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          <div className="flex h-full items-center text-body-2-regular text-text-tertiary">
            {t.selectSessionInspector}
          </div>
        )}
      </div>

      {/* Dense DevTools Stream Header */}
      <div className="flex h-9 shrink-0 items-center justify-between border-b border-separator-border px-4">
        <span className="text-caption-1-semibold text-text-secondary">
          {t.causalEventStream}
        </span>
        <div className="flex items-center gap-2 font-code text-caption-2-regular text-text-tertiary tabular-nums">
          {events.length > 0 && (
            <span>{t.showingRange(firstVisibleSeq, lastVisibleSeq)}</span>
          )}
          <span>/ {events.length}</span>
        </div>
      </div>

      {/* True Scroll-Driven Virtual List + Silky Gliding Selection Highlight */}
      <div
        ref={scrollerRef}
        onScroll={(e) => {
          setScrollTop(e.currentTarget.scrollTop);
        }}
        onWheel={() => {
          stopScrollAnim();
          userWheelPauseUntilRef.current = performance.now() + 1400;
        }}
        onPointerDown={() => {
          stopScrollAnim();
        }}
        className="relative min-h-0 flex-1 overflow-y-auto"
      >
        <div className="relative w-full" style={{ height: totalHeight }}>
          {/* GPU-composited sliding selection highlight */}
          {events.length > 0 && (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-2 top-0 rounded-md bg-background-tertiary-default ring-1 ring-inset ring-separator-border/80 will-change-transform"
              style={{
                height: ROW_HEIGHT,
                transform: `translate3d(0, ${LIST_PAD_Y + activeIndex * ROW_HEIGHT}px, 0)`,
                transition: "transform 280ms cubic-bezier(0.22, 1, 0.36, 1)",
              }}
            >
              <span className="absolute inset-y-1.5 left-0.5 w-0.5 rounded-full bg-text-primary" />
            </div>
          )}

          {/* Virtualized Rows */}
          {visibleSlice.map((ev, offset) => {
            const idx = startIndex + offset;
            const isSelected = idx === activeIndex;
            const hasError = isErrorEvent(ev);
            const tone = eventAccentTone(ev.kind);

            return (
              <button
                key={`${ev.id}-${ev.seq}`}
                type="button"
                onClick={() => onSelectIndex(idx)}
                onPointerEnter={() => setHoveredIdx(idx)}
                onPointerLeave={() =>
                  setHoveredIdx((prev) => (prev === idx ? null : prev))
                }
                style={{
                  height: ROW_HEIGHT,
                  transform: `translate3d(0, ${LIST_PAD_Y + idx * ROW_HEIGHT}px, 0)`,
                }}
                className={cx(
                  "absolute inset-x-2 top-0 flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left transition-colors duration-150",
                  "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  isSelected
                    ? "text-text-primary"
                    : "hover:bg-background-secondary-hover/70"
                )}
              >
                <span
                  className={cx(
                    "w-9 shrink-0 font-code text-caption-2-regular tabular-nums transition-colors duration-150",
                    isSelected ? "font-medium text-text-primary" : "text-text-tertiary"
                  )}
                >
                  #{ev.seq}
                </span>
                <span className="flex w-[4.25rem] shrink-0 items-center gap-1.5">
                  <span className={cx("size-1.5 shrink-0 rounded-full", tone.dot)} aria-hidden />
                  <span className={cx("whitespace-nowrap text-caption-2-medium", tone.text)}>
                    {localizedEventBadge(ev.kind, locale)}
                  </span>
                </span>
                <HoverMarqueeText
                  text={eventHeadline(ev)}
                  hovered={hoveredIdx === idx}
                  speedPxPerSec={68}
                  className={cx(
                    "flex-1 text-caption-1-regular transition-colors duration-150",
                    hasError
                      ? "text-status-rose-text"
                      : isSelected
                        ? "font-medium text-text-primary"
                        : "text-text-primary/85"
                  )}
                />
                <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary tabular-nums">
                  {formatClockOffset(ev.timestamp_ms, startMs)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
});

function EventPayloadDetail({ event }: { event: TraceEvent }) {
  const { locale, t } = useI18n();
  const k = event.kind;
  switch (k.type) {
    case "user_prompt":
    case "assistant_message":
      return (
        <p className="whitespace-pre-wrap text-caption-1-regular leading-5 text-text-primary">
          {k.text_preview}
        </p>
      );
    case "reasoning":
      return (
        <div className="rounded-md border border-separator-border bg-background-primary-default px-2.5 py-1.5">
          <div className="flex items-center justify-between text-caption-2-medium text-text-tertiary">
            <span>{t.reasoningTrace}</span>
            <span className="font-code">{formatDurationMs(k.duration_ms)}</span>
          </div>
          <p className="mt-0.5 whitespace-pre-wrap text-caption-1-regular text-text-secondary">
            {k.summary_preview || t.encryptedReasoning}
          </p>
        </div>
      );
    case "tool_call":
      return (
        <div className="flex flex-col gap-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-code text-caption-1-semibold text-text-primary">
              {k.tool_name}
            </span>
            {k.target_paths.map((p) => (
              <span
                key={p}
                className="rounded-sm border border-separator-border bg-background-primary-default px-1.5 py-0.5 font-code text-caption-2-regular text-text-secondary"
              >
                {shortPath(p)}
              </span>
            ))}
          </div>
          {k.arguments_preview && (
            <pre className="overflow-auto rounded-md border border-separator-border bg-background-full p-1.5 font-code text-caption-2-regular text-text-secondary">
              {k.arguments_preview}
            </pre>
          )}
        </div>
      );
    case "tool_result":
      return (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2 text-caption-2-medium text-text-secondary">
            <span>{k.tool_name ?? "tool"}</span>
            <span>·</span>
            <span className="font-code">{formatDurationMs(k.duration_ms)}</span>
          </div>
          {k.output_preview && (
            <pre className="overflow-auto rounded-md border border-separator-border bg-background-full p-1.5 font-code text-caption-2-regular text-text-secondary">
              {k.output_preview}
            </pre>
          )}
        </div>
      );
    case "command_execution":
      return (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2 rounded-md border border-separator-border bg-background-full px-2 py-1 font-code text-caption-1-regular text-text-primary">
            <RiTerminalBoxLine
              className="size-3.5 shrink-0 text-foreground-icon-secondary"
              aria-hidden
            />
            <HoverMarqueeText
              text={k.command}
              speedPxPerSec={76}
              className="flex-1"
            />
            {k.exit_code != null && (
              <span
                className={cx(
                  "shrink-0 text-caption-2-medium",
                  k.exit_code === 0 ? "text-status-lime-text" : "text-status-rose-text"
                )}
              >
                {t.exitCode(k.exit_code)}
              </span>
            )}
          </div>
          {k.output_preview && (
            <pre className="overflow-auto rounded-md border border-separator-border bg-background-full p-1.5 font-code text-caption-2-regular text-text-secondary">
              {k.output_preview}
            </pre>
          )}
        </div>
      );
    case "file_delta":
      return (
        <p className="font-code text-caption-1-medium text-text-primary">
          {localizedFileChangeKind(k.change_kind, locale)} · {shortPath(k.path)}
        </p>
      );
    case "token_usage":
      return (
        <div className="flex flex-wrap gap-3 font-code text-caption-2-regular text-text-secondary">
          <span>
            {t.tokenTotal}: {formatCompactNumber(totalTokens(k.usage))}
          </span>
          <span>
            {t.tokenIn}: {formatCompactNumber(k.usage.input_tokens)}
          </span>
          <span>
            {t.tokenOut}: {formatCompactNumber(k.usage.output_tokens)}
          </span>
          {k.usage.reasoning_tokens > 0 && (
            <span>
              {t.tokenThink}: {formatCompactNumber(k.usage.reasoning_tokens)}
            </span>
          )}
          {k.usage.cache_read_tokens > 0 && (
            <span>
              {t.tokenCache}: {formatCompactNumber(k.usage.cache_read_tokens)}
            </span>
          )}
        </div>
      );
    case "error":
      return (
        <p className="rounded-md border border-status-rose-text/25 bg-status-rose-background/40 px-2.5 py-1.5 font-code text-caption-1-regular text-status-rose-text">
          {k.code ? `[${k.code}] ` : ""}
          {k.message}
        </p>
      );
    default:
      return (
        <p className="text-caption-1-regular text-text-secondary">{eventHeadline(event)}</p>
      );
  }
}
