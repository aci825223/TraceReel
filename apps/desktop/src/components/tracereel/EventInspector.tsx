import { useEffect, useMemo, useRef } from "react";
import {
  RiArrowLeftUpLine,
  RiArrowRightDownLine,
  RiHistoryLine,
  RiTerminalBoxLine,
} from "@remixicon/react";
import { Chip } from "@/components/base/badges/chip";
import { Counter } from "@/components/base/badges/counter";
import { Button } from "@/components/base/buttons/button";
import {
  confidenceChipColor,
  eventChipColor,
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
import type { CausalGraph, TraceEvent } from "@/types/trace";
import { cx } from "@/utils/cx";

interface EventInspectorProps {
  events: TraceEvent[];
  causalGraph: CausalGraph | null;
  activeIndex: number;
  startMs: number | null;
  onSelectIndex: (index: number) => void;
  onOpenSelectiveUndo: (fileHint?: string) => void;
}

export function EventInspector({
  events,
  causalGraph,
  activeIndex,
  startMs,
  onSelectIndex,
  onOpenSelectiveUndo,
}: EventInspectorProps) {
  const { locale, t } = useI18n();
  const activeEvent = events[activeIndex] ?? null;
  const activeRowRef = useRef<HTMLButtonElement>(null);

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

  useEffect(() => {
    activeRowRef.current?.scrollIntoView({ block: "nearest", behavior: "auto" });
  }, [activeIndex]);

  const windowRange = useMemo(() => {
    const WINDOW = 140;
    if (events.length <= WINDOW) return { start: 0, end: events.length };
    const half = Math.floor(WINDOW / 2);
    const start = Math.max(0, Math.min(events.length - WINDOW, activeIndex - half));
    return { start, end: start + WINDOW };
  }, [activeIndex, events.length]);

  const visibleEvents = useMemo(
    () => events.slice(windowRange.start, windowRange.end),
    [events, windowRange]
  );

  return (
    <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default">
      {/* Selected Step Detail Header */}
      {activeEvent ? (
        <div className="flex flex-col gap-2.5 border-b border-separator-border bg-background-secondary-default/60 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-code text-caption-1-semibold text-text-tertiary">
                {t.stepLabel(activeEvent.seq)}
              </span>
              <Chip variant="caption" color={eventChipColor(activeEvent.kind)}>
                {localizedEventBadge(activeEvent.kind, locale)}
              </Chip>
              <Chip variant="caption" color={confidenceChipColor(activeEvent.confidence)}>
                {localizedConfidenceLabel(activeEvent.confidence, locale)}
              </Chip>
              {activeEvent.timestamp_ms != null && startMs != null && (
                <span className="font-code text-caption-2-regular text-text-tertiary">
                  {formatClockOffset(activeEvent.timestamp_ms, startMs)}
                </span>
              )}
            </div>

            {activeEvent.kind.type === "file_delta" && (
              <Button
                variant="secondary"
                size="xs"
                leadingIcon={RiHistoryLine}
                onClick={() =>
                  onOpenSelectiveUndo(
                    activeEvent.kind.type === "file_delta" ? activeEvent.kind.path : undefined
                  )
                }
              >
                {t.selectiveUndoStep}
              </Button>
            )}
          </div>

          <EventPayloadDetail event={activeEvent} />

          {/* Causal Attribution Links */}
          {(upstream.length > 0 || downstream.length > 0) && (
            <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
              {upstream.slice(0, 3).map((u) => (
                <button
                  key={`up-${u.idx}-${u.relation}`}
                  type="button"
                  onClick={() => onSelectIndex(u.idx)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border-button-default bg-background-primary-default px-2 py-0.5 text-caption-2-medium text-text-secondary transition-colors duration-150 hover:bg-background-primary-hover hover:text-text-primary"
                >
                  <RiArrowLeftUpLine className="size-3 text-accent-500" aria-hidden />
                  <span>{t.causedBy(u.event.seq)}</span>
                </button>
              ))}
              {downstream.slice(0, 4).map((d) => (
                <button
                  key={`dn-${d.idx}-${d.relation}`}
                  type="button"
                  onClick={() => onSelectIndex(d.idx)}
                  className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-border-button-default bg-background-primary-default px-2 py-0.5 text-caption-2-medium text-text-secondary transition-colors duration-150 hover:bg-background-primary-hover hover:text-text-primary"
                >
                  <RiArrowRightDownLine className="size-3 text-status-lime-text" aria-hidden />
                  <span>{t.triggered(d.event.seq)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="border-b border-separator-border p-4 text-body-2-regular text-text-tertiary">
          {t.selectSessionInspector}
        </div>
      )}

      {/* Event Stream Header */}
      <div className="flex items-center justify-between border-b border-separator-border px-3.5 py-2">
        <span className="text-caption-1-semibold text-text-secondary">
          {t.causalEventStream}
        </span>
        <div className="flex items-center gap-1.5">
          {events.length > visibleEvents.length && (
            <span className="font-code text-caption-2-regular text-text-tertiary">
              {t.showingRange(windowRange.start + 1, windowRange.end)}
            </span>
          )}
          <Counter>{events.length}</Counter>
        </div>
      </div>

      {/* Scrollable Synced Event List */}
      <div className="flex-1 overflow-y-auto p-1.5">
        <div className="flex flex-col gap-0.5">
          {visibleEvents.map((ev, offset) => {
            const idx = windowRange.start + offset;
            const isSelected = idx === activeIndex;
            const hasError = isErrorEvent(ev);

            return (
              <button
                key={`${ev.id}-${ev.seq}`}
                ref={isSelected ? activeRowRef : undefined}
                type="button"
                onClick={() => onSelectIndex(idx)}
                className={cx(
                  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-left transition-colors duration-150",
                  "outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring",
                  isSelected
                    ? "bg-accent-500/12 text-text-primary ring-1 ring-inset ring-accent-500/35"
                    : "hover:bg-background-secondary-hover"
                )}
              >
                <span className="w-10 shrink-0 font-code text-caption-2-semibold text-text-tertiary">
                  #{ev.seq}
                </span>
                <Chip variant="caption" color={eventChipColor(ev.kind)}>
                  {localizedEventBadge(ev.kind, locale)}
                </Chip>
                <span
                  className={cx(
                    "min-w-0 flex-1 truncate text-caption-1-regular",
                    hasError ? "text-status-rose-text" : "text-text-primary"
                  )}
                >
                  {eventHeadline(ev)}
                </span>
                <span className="shrink-0 font-code text-caption-2-regular text-text-tertiary">
                  {formatClockOffset(ev.timestamp_ms, startMs)}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}

function EventPayloadDetail({ event }: { event: TraceEvent }) {
  const { locale, t } = useI18n();
  const k = event.kind;
  switch (k.type) {
    case "user_prompt":
    case "assistant_message":
      return (
        <p className="max-h-24 overflow-y-auto whitespace-pre-wrap text-body-2-regular text-text-primary">
          {k.text_preview}
        </p>
      );
    case "reasoning":
      return (
        <div className="rounded-xl border border-separator-border bg-background-primary-default p-2.5">
          <div className="flex items-center justify-between text-caption-2-medium text-text-tertiary">
            <span>{t.reasoningTrace}</span>
            <span>{formatDurationMs(k.duration_ms)}</span>
          </div>
          <p className="mt-1 max-h-20 overflow-y-auto whitespace-pre-wrap text-caption-1-regular text-text-secondary">
            {k.summary_preview || t.encryptedReasoning}
          </p>
        </div>
      );
    case "tool_call":
      return (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-code text-body-2-semibold text-text-primary">{k.tool_name}</span>
            {k.target_paths.map((p) => (
              <span
                key={p}
                className="rounded-md bg-background-tertiary-default px-1.5 py-0.5 font-code text-caption-2-regular text-text-secondary"
              >
                {shortPath(p)}
              </span>
            ))}
          </div>
          {k.arguments_preview && (
            <pre className="max-h-20 overflow-auto rounded-lg border border-separator-border bg-background-full p-2 font-code text-caption-2-regular text-text-secondary">
              {k.arguments_preview}
            </pre>
          )}
        </div>
      );
    case "tool_result":
      return (
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2 text-caption-1-medium text-text-secondary">
            <span>{k.tool_name ?? "tool"}</span>
            <span>·</span>
            <span>{formatDurationMs(k.duration_ms)}</span>
          </div>
          {k.output_preview && (
            <pre className="max-h-20 overflow-auto rounded-lg border border-separator-border bg-background-full p-2 font-code text-caption-2-regular text-text-secondary">
              {k.output_preview}
            </pre>
          )}
        </div>
      );
    case "command_execution":
      return (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center gap-2 rounded-lg border border-separator-border bg-background-full px-2.5 py-1.5 font-code text-caption-1-medium text-text-primary">
            <RiTerminalBoxLine
              className="size-4 shrink-0 text-foreground-icon-secondary"
              aria-hidden
            />
            <span className="truncate">{k.command}</span>
            {k.exit_code != null && (
              <Chip variant="caption" color={k.exit_code === 0 ? "lime" : "rose"}>
                {t.exitCode(k.exit_code)}
              </Chip>
            )}
          </div>
          {k.output_preview && (
            <pre className="max-h-16 overflow-auto rounded-lg border border-separator-border bg-background-full p-2 font-code text-caption-2-regular text-text-secondary">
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
        <div className="flex flex-wrap gap-3 font-code text-caption-1-regular text-text-secondary">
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
        <p className="rounded-lg bg-status-rose-background px-2.5 py-2 font-code text-caption-1-medium text-status-rose-text">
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
