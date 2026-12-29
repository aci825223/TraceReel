import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  eventHeadline,
  eventTrackIndex,
  formatClockOffset,
  isErrorEvent,
  totalTokens,
} from "@/lib/format";
import {
  localizedConfidenceLabel,
  localizedEventBadge,
  useI18n,
} from "@/lib/i18n";
import type { CausalGraph, TraceEvent } from "@/types/trace";
import { cx } from "@/utils/cx";

interface TimelineCanvasProps {
  events: TraceEvent[];
  causalGraph: CausalGraph | null;
  activeIndex: number;
  isPlaying: boolean;
  zoom: number;
  onSelectIndex: (index: number) => void;
  onZoomChange: (nextZoom: number) => void;
}

const LEFT_GUTTER = 128;
const RULER_HEIGHT = 26;
const TRACK_HEIGHT = 44;

interface HoveredInfo {
  index: number;
  x: number;
  y: number;
}

interface CanvasPalette {
  bg: string;
  bgAlt: string;
  gutter: string;
  border: string;
  text: string;
  textSec: string;
  textTer: string;
  accent: string;
  lime: string;
  rose: string;
  yellow: string;
  purple: string;
  cyan: string;
  orange: string;
}

function readPalette(): CanvasPalette {
  const cs = getComputedStyle(document.documentElement);
  const tok = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;
  return {
    bg: tok("--color-background-full", "#0b0d12"),
    bgAlt: tok("--color-background-secondary-default", "#14161c"),
    gutter: tok("--color-background-secondary-default", "#111318"),
    border: tok("--color-separator-border", "#23262f"),
    text: tok("--color-text-primary", "#f1f3f5"),
    textSec: tok("--color-text-secondary", "#9499a6"),
    textTer: tok("--color-text-tertiary", "#686e7c"),
    accent: tok("--color-accent-500", "#5b6be1"),
    lime: tok("--color-status-lime-text", "#22c55e"),
    rose: tok("--color-status-rose-text", "#f43f5e"),
    yellow: tok("--color-status-yellow-text", "#eab308"),
    purple: tok("--color-status-purple-text", "#a855f7"),
    cyan: tok("--color-status-cyan-text", "#06b6d4"),
    orange: tok("--color-status-orange-text", "#f97316"),
  };
}

/**
 * Zero-React-re-render 120fps Canvas NLE Timeline.
 * - Theme colors cached in ref (zero per-frame getComputedStyle layout thrash).
 * - Canvas backing buffer resized ONLY on container resize (zero per-frame texture realloc).
 * - Imperative rAF draw pass drives silky critically-damped playhead & camera glide!
 */
export const TimelineCanvas = memo(function TimelineCanvas({
  events,
  causalGraph,
  activeIndex,
  isPlaying,
  zoom,
  onSelectIndex,
  onZoomChange,
}: TimelineCanvasProps) {
  const { locale, t } = useI18n();
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  const [size, setSize] = useState({ width: 900, height: RULER_HEIGHT + TRACK_HEIGHT * 3 + 4 });
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [hovered, setHovered] = useState<HoveredInfo | null>(null);

  // Imperative animation refs — ZERO React setState inside rAF!
  const paletteRef = useRef<CanvasPalette | null>(null);
  const visualIndexRef = useRef<number>(activeIndex);
  const targetIndexRef = useRef<number>(activeIndex);
  const visualPanRef = useRef<number>(0);
  const targetPanRef = useRef<number>(0);
  const rafIdRef = useRef<number | null>(null);
  const drawRef = useRef<() => void>(() => {});

  const idToIndex = useMemo(() => {
    const m = new Map<string, number>();
    events.forEach((ev, idx) => m.set(ev.id, idx));
    return m;
  }, [events]);

  const startMs = useMemo(() => {
    for (const ev of events) {
      if (ev.timestamp_ms != null) return ev.timestamp_ms;
    }
    return null;
  }, [events]);

  const usableWidth = Math.max(200, size.width - LEFT_GUTTER - 24);
  const contentWidth = usableWidth * zoom;
  const maxPan = Math.max(0, contentWidth - usableWidth);

  // Resize backing canvas ONLY when container size changes
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(size.width * dpr);
    canvas.height = Math.floor(size.height * dpr);
    drawRef.current();
  }, [size]);

  // Cache palette once & re-read ONLY on light/dark theme toggle
  useEffect(() => {
    paletteRef.current = readPalette();
    drawRef.current();
    const observer = new MutationObserver(() => {
      paletteRef.current = readPalette();
      drawRef.current();
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  // Track container width via ResizeObserver
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const rect = entries[0]?.contentRect;
      if (rect && rect.width > 0) {
        setSize({
          width: Math.floor(rect.width),
          height: RULER_HEIGHT + TRACK_HEIGHT * 3 + 4,
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Clamp pan on zoom/resize
  useEffect(() => {
    targetPanRef.current = Math.min(Math.max(0, targetPanRef.current), maxPan);
    visualPanRef.current = Math.min(Math.max(0, visualPanRef.current), maxPan);
  }, [maxPan]);

  // Snap immediately when switching sessions
  useEffect(() => {
    visualIndexRef.current = activeIndex;
    targetIndexRef.current = activeIndex;
    visualPanRef.current = 0;
    targetPanRef.current = 0;
    drawRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [causalGraph?.session_id]);

  // Pure imperative Canvas paint routine (zero allocations/style-reads per frame)
  const paintCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const pal = paletteRef.current ?? (paletteRef.current = readPalette());
    const dpr = window.devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const currentPan = visualPanRef.current;
    const currentVisualIdx = visualIndexRef.current;
    const trackLabels: readonly [string, string, string] = [
      t.trackNarrative,
      t.trackTools,
      t.trackFiles,
    ];

    const indexToX = (idxFloat: number): number => {
      if (events.length <= 1) return LEFT_GUTTER + 24;
      const frac = idxFloat / (events.length - 1);
      return LEFT_GUTTER + 16 + frac * (contentWidth - 32) - currentPan;
    };

    // 1. Background & Subtle Lanes
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, size.width, size.height);

    ctx.fillStyle = pal.gutter;
    ctx.fillRect(0, 0, size.width, RULER_HEIGHT);

    for (let lane = 0; lane < 3; lane++) {
      const y = RULER_HEIGHT + lane * TRACK_HEIGHT;
      if (lane === 1) {
        ctx.save();
        ctx.globalAlpha = 0.45;
        ctx.fillStyle = pal.bgAlt;
        ctx.fillRect(LEFT_GUTTER, y, size.width - LEFT_GUTTER, TRACK_HEIGHT);
        ctx.restore();
      }
      ctx.strokeStyle = pal.border;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(size.width, y + 0.5);
      ctx.stroke();
    }

    // Clip timeline plotting area
    ctx.save();
    ctx.beginPath();
    ctx.rect(LEFT_GUTTER, 0, size.width - LEFT_GUTTER, size.height);
    ctx.clip();

    // 2. Non-Overlapping Ruler Ticks
    ctx.font = "500 10px 'JetBrains Mono', ui-monospace, monospace";
    ctx.fillStyle = pal.textTer;
    ctx.textBaseline = "middle";

    if (events.length > 0) {
      const maxLabels = Math.max(3, Math.floor(usableWidth / 128));
      let lastLabelRight = LEFT_GUTTER + 4;
      for (let i = 0; i <= maxLabels; i++) {
        const idx = Math.min(
          events.length - 1,
          Math.round((i / maxLabels) * (events.length - 1))
        );
        const x = indexToX(idx);
        if (x < LEFT_GUTTER + 4 || x > size.width - 70) continue;

        ctx.save();
        ctx.globalAlpha = 0.55;
        ctx.strokeStyle = pal.border;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, RULER_HEIGHT - 5);
        ctx.lineTo(x + 0.5, size.height);
        ctx.stroke();
        ctx.restore();

        const ev = events[idx];
        const offset = formatClockOffset(ev?.timestamp_ms, startMs);
        const label = offset ? `#${ev.seq} ${offset}` : `#${ev.seq}`;
        const labelW = ctx.measureText(label).width;
        if (x + 5 > lastLabelRight) {
          ctx.fillText(label, x + 5, RULER_HEIGHT / 2 + 0.5);
          lastLabelRight = x + 5 + labelW + 16;
        }
      }
    }

    // 3. Subtle Token Burn Histogram
    let maxTok = 0;
    const tokenPoints: Array<{ x: number; tok: number }> = [];
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.kind.type === "token_usage") {
        const tokVal = totalTokens(ev.kind.usage);
        if (tokVal > maxTok) maxTok = tokVal;
        tokenPoints.push({ x: indexToX(i), tok: tokVal });
      }
    }
    if (tokenPoints.length > 0 && maxTok > 0) {
      const trackBottom = RULER_HEIGHT + TRACK_HEIGHT * 2 - 2;
      ctx.save();
      ctx.globalAlpha = 0.2;
      ctx.fillStyle = pal.yellow;
      for (const pt of tokenPoints) {
        const h = Math.max(3, (pt.tok / maxTok) * 16);
        ctx.fillRect(pt.x - 1.5, trackBottom - h, 3, h);
      }
      ctx.restore();
    }

    // 4. Restrained Causal Arcs
    const activeEvent = events[activeIndex];
    if (activeEvent && causalGraph) {
      const activeX = indexToX(activeIndex);
      const activeTrack = eventTrackIndex(activeEvent.kind);
      const activeY = RULER_HEIGHT + activeTrack * TRACK_HEIGHT + TRACK_HEIGHT / 2;

      const linked = causalGraph.edges
        .filter((e) => e.from_event_id === activeEvent.id || e.to_event_id === activeEvent.id)
        .map((edge) => {
          const isOut = edge.from_event_id === activeEvent.id;
          const otherId = isOut ? edge.to_event_id : edge.from_event_id;
          const otherIdx = idToIndex.get(otherId);
          return { edge, isOut, otherIdx };
        })
        .filter(
          (
            x
          ): x is { edge: CausalGraph["edges"][number]; isOut: boolean; otherIdx: number } =>
            x.otherIdx != null
        )
        .sort((a, b) => Math.abs(a.otherIdx - activeIndex) - Math.abs(b.otherIdx - activeIndex))
        .slice(0, 14);

      for (const { edge, isOut, otherIdx } of linked) {
        const otherEv = events[otherIdx];
        const otherX = indexToX(otherIdx);
        const otherTrack = eventTrackIndex(otherEv.kind);
        const otherY = RULER_HEIGHT + otherTrack * TRACK_HEIGHT + TRACK_HEIGHT / 2;

        ctx.save();
        if (edge.confidence === "high") ctx.setLineDash([]);
        else if (edge.confidence === "medium") ctx.setLineDash([4, 3]);
        else ctx.setLineDash([2, 3]);

        ctx.strokeStyle =
          edge.relation === "error_triggered_retry"
            ? pal.rose
            : isOut
              ? pal.lime
              : pal.accent;
        ctx.lineWidth = 1.25;
        ctx.globalAlpha = linked.length > 6 ? 0.42 : 0.72;

        const cpX = (activeX + otherX) / 2;
        const lift = Math.min(28, Math.max(12, Math.abs(otherX - activeX) * 0.11));
        const cpY = Math.min(activeY, otherY) - lift;

        ctx.beginPath();
        ctx.moveTo(activeX, activeY);
        ctx.quadraticCurveTo(cpX, cpY, otherX, otherY);
        ctx.stroke();

        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(otherX, otherY, 3.5, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5. Precision Studio Pulse Bars
    const slotSpacing =
      events.length > 1 ? (contentWidth - 32) / (events.length - 1) : 10;
    const baseBlockW = Math.min(8, Math.max(2.5, slotSpacing * 0.48));

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const x = indexToX(i);
      if (x < LEFT_GUTTER - 16 || x > size.width + 16) continue;

      const track = eventTrackIndex(ev.kind);
      const centerY = RULER_HEIGHT + track * TRACK_HEIGHT + TRACK_HEIGHT / 2;
      const isSelected = i === activeIndex;
      const isHover = hovered?.index === i;

      let fill = pal.textSec;
      let blockH = 14;
      let blockW = baseBlockW;

      switch (ev.kind.type) {
        case "user_prompt":
          fill = pal.text;
          blockH = 22;
          blockW = Math.max(baseBlockW, 4.5);
          break;
        case "assistant_message":
          fill = pal.cyan;
          blockH = 16;
          break;
        case "reasoning":
          fill = pal.purple;
          blockH = 11;
          break;
        case "error":
          fill = pal.rose;
          blockH = 24;
          blockW = Math.max(baseBlockW, 4.5);
          break;
        case "tool_call":
          fill = pal.textSec;
          blockH = 15;
          break;
        case "tool_result":
          fill = ev.kind.is_error ? pal.rose : pal.textTer;
          blockH = ev.kind.is_error ? 18 : 8;
          break;
        case "command_execution":
          fill = ev.kind.exit_code && ev.kind.exit_code !== 0 ? pal.rose : pal.orange;
          blockH = 18;
          break;
        case "subagent_spawn":
          fill = pal.purple;
          blockH = 18;
          break;
        case "token_usage":
          fill = pal.yellow;
          blockH = 6;
          break;
        case "file_delta":
          fill = ev.kind.change_kind === "deleted" ? pal.rose : pal.lime;
          blockH = 22;
          blockW = Math.max(baseBlockW, 4.5);
          break;
        case "checkpoint":
          fill = pal.purple;
          blockH = 16;
          break;
        case "session_meta":
          fill = pal.textTer;
          blockH = 10;
          break;
      }

      ctx.save();
      ctx.globalAlpha = isSelected || isHover ? 1 : 0.78;
      ctx.fillStyle = fill;

      const rx = x - blockW / 2;
      const ry = centerY - blockH / 2;
      ctx.beginPath();
      ctx.roundRect(rx, ry, blockW, blockH, Math.min(2, blockW / 2));
      ctx.fill();

      if (isErrorEvent(ev)) {
        ctx.fillStyle = pal.rose;
        ctx.beginPath();
        ctx.arc(x, RULER_HEIGHT - 3.5, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }

      if (isSelected || isHover) {
        ctx.strokeStyle = pal.text;
        ctx.lineWidth = isSelected ? 1.5 : 1;
        ctx.beginPath();
        ctx.roundRect(rx - 2, ry - 2, blockW + 4, blockH + 4, 3);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 6. Silky Interpolated Playhead Needle
    if (events.length > 0) {
      const px = indexToX(currentVisualIdx);
      ctx.save();
      ctx.fillStyle = pal.accent;
      ctx.globalAlpha = 0.09;
      ctx.fillRect(px - 4, RULER_HEIGHT, 9, size.height - RULER_HEIGHT);

      ctx.globalAlpha = 1;
      ctx.strokeStyle = pal.text;
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(px + 0.5, RULER_HEIGHT - 10);
      ctx.lineTo(px + 0.5, size.height);
      ctx.stroke();

      ctx.fillStyle = pal.text;
      ctx.beginPath();
      ctx.moveTo(px - 4.5, RULER_HEIGHT - 11);
      ctx.lineTo(px + 5.5, RULER_HEIGHT - 11);
      ctx.lineTo(px + 0.5, RULER_HEIGHT - 3);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.restore();

    // 7. Left Fixed Track Labels Gutter
    ctx.fillStyle = pal.gutter;
    ctx.fillRect(0, RULER_HEIGHT, LEFT_GUTTER, size.height - RULER_HEIGHT);

    ctx.strokeStyle = pal.border;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(LEFT_GUTTER + 0.5, 0);
    ctx.lineTo(LEFT_GUTTER + 0.5, size.height);
    ctx.stroke();

    ctx.font = "600 10px Inter, system-ui, sans-serif";
    ctx.fillStyle = pal.textTer;
    ctx.textBaseline = "middle";
    ctx.fillText(t.timelineHeader, 12, RULER_HEIGHT / 2 + 0.5);

    const trackDotColors = [pal.text, pal.orange, pal.lime];
    for (let tIdx = 0; tIdx < 3; tIdx++) {
      const y = RULER_HEIGHT + tIdx * TRACK_HEIGHT;
      ctx.strokeStyle = pal.border;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(LEFT_GUTTER, y + 0.5);
      ctx.stroke();

      ctx.fillStyle = trackDotColors[tIdx];
      ctx.beginPath();
      ctx.arc(14, y + TRACK_HEIGHT / 2, 2.75, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = "500 11px Inter, system-ui, sans-serif";
      ctx.fillStyle = pal.textSec;
      ctx.fillText(trackLabels[tIdx], 24, y + TRACK_HEIGHT / 2);
    }
  }, [
    activeIndex,
    causalGraph,
    contentWidth,
    events,
    hovered,
    idToIndex,
    size,
    startMs,
    t.timelineHeader,
    t.trackFiles,
    t.trackNarrative,
    t.trackTools,
    usableWidth,
  ]);

  drawRef.current = paintCanvas;

  // Imperative 120fps rAF loop starter (StrictMode-safe!)
  const startAnimLoop = useCallback(() => {
    if (rafIdRef.current != null) return;
    let lastTime = performance.now();

    const step = (now: number) => {
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const idxDiff = targetIndexRef.current - visualIndexRef.current;
      const panDiff = targetPanRef.current - visualPanRef.current;

      const idxAlpha = 1 - Math.exp(-15 * dt);
      const panAlpha = 1 - Math.exp(-10 * dt);

      let settled = true;
      if (Math.abs(idxDiff) > 0.003) {
        visualIndexRef.current += idxDiff * idxAlpha;
        settled = false;
      } else {
        visualIndexRef.current = targetIndexRef.current;
      }

      if (Math.abs(panDiff) > 0.35) {
        visualPanRef.current += panDiff * panAlpha;
        settled = false;
      } else {
        visualPanRef.current = targetPanRef.current;
      }

      drawRef.current();

      if (!settled) {
        rafIdRef.current = window.requestAnimationFrame(step);
      } else {
        rafIdRef.current = null;
      }
    };

    rafIdRef.current = window.requestAnimationFrame(step);
  }, []);

  // Update playhead & camera pan targets when activeIndex / zoom changes
  useEffect(() => {
    targetIndexRef.current = activeIndex;

    if (events.length > 1 && zoom > 1.01) {
      const frac = activeIndex / (events.length - 1);
      const rawX = frac * (contentWidth - 32);
      const viewLeft = targetPanRef.current;
      const viewRight = viewLeft + usableWidth - 24;

      if (isPlaying) {
        if (rawX > viewLeft + usableWidth * 0.6 || rawX < viewLeft + 48) {
          targetPanRef.current = Math.min(maxPan, Math.max(0, rawX - usableWidth * 0.35));
        }
      } else if (rawX < viewLeft + 32) {
        targetPanRef.current = Math.max(0, rawX - 64);
      } else if (rawX > viewRight - 32) {
        targetPanRef.current = Math.min(maxPan, rawX - usableWidth + 96);
      }
    } else {
      targetPanRef.current = 0;
    }

    if (isScrubbing) {
      visualIndexRef.current = activeIndex;
      visualPanRef.current = targetPanRef.current;
      drawRef.current();
    } else {
      startAnimLoop();
    }
  }, [activeIndex, contentWidth, events.length, isPlaying, isScrubbing, maxPan, startAnimLoop, usableWidth, zoom]);

  // Repaint on hover / locale / data updates
  useEffect(() => {
    drawRef.current();
  }, [paintCanvas]);

  // StrictMode-safe unmount cleanup
  useEffect(() => {
    return () => {
      if (rafIdRef.current != null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
    };
  }, []);

  const xToIndex = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas || events.length === 0) return 0;
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    const rel = localX - (LEFT_GUTTER + 16) + visualPanRef.current;
    const denom = Math.max(1, contentWidth - 32);
    const frac = Math.min(1, Math.max(0, rel / denom));
    return Math.round(frac * (events.length - 1));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (events.length === 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setIsScrubbing(true);
    onSelectIndex(xToIndex(e.clientX));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (events.length === 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const localX = e.clientX - rect.left;
    const localY = e.clientY - rect.top;

    if (isScrubbing) {
      onSelectIndex(xToIndex(e.clientX));
    }

    if (localX >= LEFT_GUTTER) {
      const idx = xToIndex(e.clientX);
      setHovered({ index: idx, x: localX, y: localY });
    } else {
      setHovered(null);
    }
  };

  const handlePointerUp = () => setIsScrubbing(false);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      onZoomChange(Math.min(12, Math.max(1, Number((zoom * factor).toFixed(2)))));
    } else if (maxPan > 0) {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      targetPanRef.current = Math.min(maxPan, Math.max(0, targetPanRef.current + delta));
      startAnimLoop();
    }
  };

  const hoveredEvent = hovered ? events[hovered.index] : null;

  return (
    <div
      ref={containerRef}
      className={cx(
        "relative w-full shrink-0 select-none overflow-hidden border-b border-separator-border bg-background-full",
        isScrubbing ? "cursor-grabbing" : "cursor-crosshair"
      )}
    >
      <canvas
        ref={canvasRef}
        style={{ width: size.width, height: size.height }}
        className="block"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerLeave={() => {
          setHovered(null);
          setIsScrubbing(false);
        }}
        onWheel={handleWheel}
      />

      {hovered && hoveredEvent && (
        <div
          className="pointer-events-none absolute z-20 max-w-xs rounded-lg border border-separator-border bg-background-primary-default/95 px-2.5 py-1.5 shadow-sm backdrop-blur-xs"
          style={{
            left: Math.min(Math.max(LEFT_GUTTER + 8, hovered.x + 12), size.width - 280),
            top: hovered.y > size.height / 2 ? 6 : size.height - 62,
          }}
        >
          <div className="flex items-center gap-2 text-caption-2-medium">
            <span className="font-code text-text-tertiary">#{hoveredEvent.seq}</span>
            <span className="text-text-primary">
              {localizedEventBadge(hoveredEvent.kind, locale)}
            </span>
            <span className="text-text-tertiary">
              · {localizedConfidenceLabel(hoveredEvent.confidence, locale)}
            </span>
          </div>
          <p className="mt-0.5 truncate text-caption-1-regular text-text-secondary">
            {eventHeadline(hoveredEvent)}
          </p>
        </div>
      )}
    </div>
  );
});
