import { useEffect, useMemo, useRef, useState } from "react";
import { Chip } from "@/components/base/badges/chip";
import {
  eventChipColor,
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
  zoom: number;
  onSelectIndex: (index: number) => void;
  onZoomChange: (nextZoom: number) => void;
}

const LEFT_GUTTER = 128;
const RULER_HEIGHT = 28;
const TRACK_HEIGHT = 50;

interface HoveredInfo {
  index: number;
  x: number;
  y: number;
}

export function TimelineCanvas({
  events,
  causalGraph,
  activeIndex,
  zoom,
  onSelectIndex,
  onZoomChange,
}: TimelineCanvasProps) {
  const { locale, t } = useI18n();
  const trackLabels: readonly [string, string, string] = [
    t.trackNarrative,
    t.trackTools,
    t.trackFiles,
  ];
  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 900, height: RULER_HEIGHT + TRACK_HEIGHT * 3 + 12 });
  const [panX, setPanX] = useState(0);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [hovered, setHovered] = useState<HoveredInfo | null>(null);
  const [themeTick, setThemeTick] = useState(0);

  // Re-render canvas whenever BoardUI toggles `.dark` on <html>
  useEffect(() => {
    const observer = new MutationObserver(() => setThemeTick((t) => t + 1));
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
          height: RULER_HEIGHT + TRACK_HEIGHT * 3 + 12,
        });
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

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

  useEffect(() => {
    setPanX((prev) => Math.min(Math.max(0, prev), maxPan));
  }, [maxPan]);

  const indexToX = (idx: number): number => {
    if (events.length <= 1) return LEFT_GUTTER + 24;
    const frac = idx / (events.length - 1);
    return LEFT_GUTTER + 12 + frac * (contentWidth - 24) - panX;
  };

  const xToIndex = (clientX: number): number => {
    const canvas = canvasRef.current;
    if (!canvas || events.length === 0) return 0;
    const rect = canvas.getBoundingClientRect();
    const localX = clientX - rect.left;
    const rel = localX - (LEFT_GUTTER + 12) + panX;
    const denom = Math.max(1, contentWidth - 24);
    const frac = Math.min(1, Math.max(0, rel / denom));
    return Math.round(frac * (events.length - 1));
  };

  // Auto-keep active playhead in viewport when stepping/playing while zoomed in
  useEffect(() => {
    if (events.length <= 1 || zoom <= 1.01) return;
    const frac = activeIndex / (events.length - 1);
    const rawX = frac * (contentWidth - 24);
    const viewLeft = panX;
    const viewRight = panX + usableWidth - 24;
    if (rawX < viewLeft + 32) {
      setPanX(Math.max(0, rawX - 48));
    } else if (rawX > viewRight - 32) {
      setPanX(Math.min(maxPan, rawX - usableWidth + 72));
    }
  }, [activeIndex, contentWidth, events.length, maxPan, panX, usableWidth, zoom]);

  // Core 120fps Canvas Draw Pass
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(size.width * dpr);
    canvas.height = Math.floor(size.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pull live semantic colors from BoardUI CSS custom properties
    const cs = getComputedStyle(document.documentElement);
    const tok = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback;

    const cBg = tok("--color-background-primary-default", "#0f1117");
    const cBgAlt = tok("--color-background-secondary-default", "#151822");
    const cGutter = tok("--color-background-full", "#0b0d12");
    const cBorder = tok("--color-separator-border", "#242938");
    const cText = tok("--color-text-primary", "#eef2ff");
    const cTextSec = tok("--color-text-secondary", "#94a3b8");
    const cTextTer = tok("--color-text-tertiary", "#64748b");
    const cAccent = tok("--color-accent-500", "#3b82f6");
    const cAccentSoft = tok("--color-accent-400", "#60a5fa");
    const cLime = tok("--color-status-lime-text", "#22c55e");
    const cRose = tok("--color-status-rose-text", "#f43f5e");
    const cYellow = tok("--color-status-yellow-text", "#eab308");
    const cPurple = tok("--color-status-purple-text", "#a855f7");
    const cCyan = tok("--color-status-cyan-text", "#06b6d4");
    const cOrange = tok("--color-status-orange-text", "#f97316");

    // 1. Background & Track Lanes
    ctx.fillStyle = cBg;
    ctx.fillRect(0, 0, size.width, size.height);

    // Ruler strip
    ctx.fillStyle = cGutter;
    ctx.fillRect(0, 0, size.width, RULER_HEIGHT);

    // Alternating track lanes
    for (let t = 0; t < 3; t++) {
      const y = RULER_HEIGHT + t * TRACK_HEIGHT;
      if (t % 2 === 1) {
        ctx.fillStyle = cBgAlt;
        ctx.fillRect(LEFT_GUTTER, y, size.width - LEFT_GUTTER, TRACK_HEIGHT);
      }
      ctx.strokeStyle = cBorder;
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

    // 2. Ruler Ticks
    const tickCount = Math.max(4, Math.min(18, Math.floor(usableWidth / 85)));
    ctx.font = "500 10px Inter, system-ui, sans-serif";
    ctx.fillStyle = cTextTer;
    ctx.textBaseline = "middle";

    if (events.length > 0) {
      for (let i = 0; i <= tickCount; i++) {
        const idx = Math.min(
          events.length - 1,
          Math.round((i / tickCount) * (events.length - 1))
        );
        const x = indexToX(idx);
        if (x < LEFT_GUTTER - 30 || x > size.width + 30) continue;

        ctx.strokeStyle = cBorder;
        ctx.beginPath();
        ctx.moveTo(x + 0.5, RULER_HEIGHT - 8);
        ctx.lineTo(x + 0.5, size.height);
        ctx.stroke();

        const ev = events[idx];
        const offset = formatClockOffset(ev?.timestamp_ms, startMs);
        const label = offset ? `#${ev.seq} · ${offset}` : `#${ev.seq}`;
        ctx.fillText(label, x + 4, RULER_HEIGHT / 2);
      }
    }

    // 3. Token Burn Heat Wave (bottom of Track 1)
    let maxTok = 0;
    const tokenPoints: Array<{ x: number; tok: number }> = [];
    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      if (ev.kind.type === "token_usage") {
        const t = totalTokens(ev.kind.usage);
        if (t > maxTok) maxTok = t;
        tokenPoints.push({ x: indexToX(i), tok: t });
      }
    }
    if (tokenPoints.length > 0 && maxTok > 0) {
      const trackBottom = RULER_HEIGHT + TRACK_HEIGHT * 2 - 3;
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.fillStyle = cYellow;
      for (const pt of tokenPoints) {
        const h = Math.max(4, (pt.tok / maxTok) * 20);
        ctx.fillRect(pt.x - 3, trackBottom - h, 6, h);
      }
      ctx.restore();
    }

    // 4. Causal Arcs connected to Active Event
    const activeEvent = events[activeIndex];
    if (activeEvent && causalGraph) {
      const activeX = indexToX(activeIndex);
      const activeTrack = eventTrackIndex(activeEvent.kind);
      const activeY = RULER_HEIGHT + activeTrack * TRACK_HEIGHT + TRACK_HEIGHT / 2;

      for (const edge of causalGraph.edges) {
        const isOut = edge.from_event_id === activeEvent.id;
        const isIn = edge.to_event_id === activeEvent.id;
        if (!isOut && !isIn) continue;

        const otherId = isOut ? edge.to_event_id : edge.from_event_id;
        const otherIdx = idToIndex.get(otherId);
        if (otherIdx == null) continue;

        const otherEv = events[otherIdx];
        const otherX = indexToX(otherIdx);
        const otherTrack = eventTrackIndex(otherEv.kind);
        const otherY = RULER_HEIGHT + otherTrack * TRACK_HEIGHT + TRACK_HEIGHT / 2;

        ctx.save();
        if (edge.confidence === "high") {
          ctx.setLineDash([]);
        } else if (edge.confidence === "medium") {
          ctx.setLineDash([5, 3]);
        } else {
          ctx.setLineDash([2, 3]);
        }

        ctx.strokeStyle =
          edge.relation === "error_triggered_retry"
            ? cRose
            : isIn
              ? cAccentSoft
              : cLime;
        ctx.lineWidth = 1.75;
        ctx.globalAlpha = 0.85;

        const cpX = (activeX + otherX) / 2;
        const lift = Math.min(34, Math.max(14, Math.abs(otherX - activeX) * 0.14));
        const cpY = Math.min(activeY, otherY) - lift;

        ctx.beginPath();
        ctx.moveTo(activeX, activeY);
        ctx.quadraticCurveTo(cpX, cpY, otherX, otherY);
        ctx.stroke();

        // Highlight connected endpoint ring
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.arc(otherX, otherY, 6, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }

    // 5. Event Pulse Blocks across the 3 Tracks
    const slotSpacing =
      events.length > 1 ? (contentWidth - 24) / (events.length - 1) : 14;
    const baseBlockW = Math.min(16, Math.max(4, slotSpacing * 0.62));

    for (let i = 0; i < events.length; i++) {
      const ev = events[i];
      const x = indexToX(i);
      if (x < LEFT_GUTTER - 20 || x > size.width + 20) continue;

      const track = eventTrackIndex(ev.kind);
      const centerY = RULER_HEIGHT + track * TRACK_HEIGHT + TRACK_HEIGHT / 2;
      const isSelected = i === activeIndex;
      const isHover = hovered?.index === i;

      let fill = cTextSec;
      let blockH = 18;
      let blockW = baseBlockW;

      switch (ev.kind.type) {
        case "user_prompt":
          fill = cAccent;
          blockH = 26;
          blockW = Math.max(baseBlockW, 8);
          break;
        case "assistant_message":
          fill = cCyan;
          blockH = 20;
          break;
        case "reasoning":
          fill = cPurple;
          blockH = 14;
          break;
        case "error":
          fill = cRose;
          blockH = 28;
          blockW = Math.max(baseBlockW, 7);
          break;
        case "tool_call":
          fill = cAccentSoft;
          blockH = 18;
          break;
        case "tool_result":
          fill = ev.kind.is_error ? cRose : cTextTer;
          blockH = ev.kind.is_error ? 22 : 11;
          break;
        case "command_execution":
          fill = ev.kind.exit_code && ev.kind.exit_code !== 0 ? cRose : cOrange;
          blockH = 22;
          break;
        case "subagent_spawn":
          fill = cPurple;
          blockH = 24;
          break;
        case "token_usage":
          fill = cYellow;
          blockH = 8;
          break;
        case "file_delta":
          fill = ev.kind.change_kind === "deleted" ? cRose : cLime;
          blockH = 26;
          blockW = Math.max(baseBlockW, 8);
          break;
        case "checkpoint":
          fill = cPurple;
          blockH = 22;
          break;
        case "session_meta":
          fill = cTextTer;
          blockH = 14;
          break;
      }

      ctx.save();
      ctx.globalAlpha = isSelected || isHover ? 1 : 0.82;
      ctx.fillStyle = fill;

      const rx = x - blockW / 2;
      const ry = centerY - blockH / 2;
      const radius = Math.min(3.5, blockW / 2);

      ctx.beginPath();
      ctx.roundRect(rx, ry, blockW, blockH, radius);
      ctx.fill();

      // Error pin beacon on top of ruler
      if (isErrorEvent(ev)) {
        ctx.fillStyle = cRose;
        ctx.beginPath();
        ctx.arc(x, RULER_HEIGHT - 5, 3, 0, Math.PI * 2);
        ctx.fill();
      }

      if (isSelected || isHover) {
        ctx.strokeStyle = cText;
        ctx.lineWidth = isSelected ? 2 : 1.25;
        ctx.beginPath();
        ctx.roundRect(rx - 1.5, ry - 1.5, blockW + 3, blockH + 3, radius + 1);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 6. Active Playhead Needle
    if (events.length > 0) {
      const px = indexToX(activeIndex);
      ctx.save();
      ctx.strokeStyle = cAccent;
      ctx.lineWidth = 1.75;
      ctx.beginPath();
      ctx.moveTo(px + 0.5, 0);
      ctx.lineTo(px + 0.5, size.height);
      ctx.stroke();

      // Playhead diamond cap in ruler
      ctx.fillStyle = cAccent;
      ctx.beginPath();
      ctx.moveTo(px, 2);
      ctx.lineTo(px + 6, 9);
      ctx.lineTo(px, 16);
      ctx.lineTo(px - 6, 9);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.restore(); // end clip

    // 7. Left Fixed Track Header Gutter
    ctx.fillStyle = cGutter;
    ctx.fillRect(0, RULER_HEIGHT, LEFT_GUTTER, size.height - RULER_HEIGHT);

    ctx.strokeStyle = cBorder;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(LEFT_GUTTER + 0.5, 0);
    ctx.lineTo(LEFT_GUTTER + 0.5, size.height);
    ctx.stroke();

    // Top-left header label
    ctx.font = "600 10px Inter, system-ui, sans-serif";
    ctx.fillStyle = cTextTer;
    ctx.textBaseline = "middle";
    ctx.fillText(t.timelineHeader, 12, RULER_HEIGHT / 2);

    const trackDotColors = [cAccent, cOrange, cLime];
    for (let tIdx = 0; tIdx < 3; tIdx++) {
      const y = RULER_HEIGHT + tIdx * TRACK_HEIGHT;
      ctx.strokeStyle = cBorder;
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(LEFT_GUTTER, y + 0.5);
      ctx.stroke();

      ctx.fillStyle = trackDotColors[tIdx];
      ctx.beginPath();
      ctx.arc(14, y + TRACK_HEIGHT / 2, 3.5, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = "500 11px Inter, system-ui, sans-serif";
      ctx.fillStyle = cTextSec;
      ctx.fillText(trackLabels[tIdx], 24, y + TRACK_HEIGHT / 2);
    }
  }, [
    activeIndex,
    causalGraph,
    contentWidth,
    events,
    hovered,
    idToIndex,
    locale,
    panX,
    size,
    startMs,
    t.timelineHeader,
    themeTick,
    trackLabels,
    usableWidth,
    zoom,
  ]);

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

  const handlePointerUp = () => {
    setIsScrubbing(false);
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (e.ctrlKey || e.metaKey) {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      onZoomChange(Math.min(12, Math.max(1, Number((zoom * factor).toFixed(2)))));
    } else if (maxPan > 0) {
      const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      setPanX((prev) => Math.min(maxPan, Math.max(0, prev + delta)));
    }
  };

  const hoveredEvent = hovered ? events[hovered.index] : null;

  return (
    <div
      ref={containerRef}
      className={cx(
        "relative w-full select-none overflow-hidden rounded-2xl border border-separator-border bg-background-primary-default",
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
          className="pointer-events-none absolute z-20 max-w-xs rounded-xl border border-border-button-default bg-background-full/95 px-3 py-2 shadow-sm backdrop-blur-xs"
          style={{
            left: Math.min(Math.max(LEFT_GUTTER + 8, hovered.x + 12), size.width - 280),
            top: hovered.y > size.height / 2 ? 8 : size.height - 74,
          }}
        >
          <div className="flex items-center gap-1.5">
            <span className="font-code text-caption-2-semibold text-text-tertiary">
              #{hoveredEvent.seq}
            </span>
            <Chip variant="caption" color={eventChipColor(hoveredEvent.kind)}>
              {localizedEventBadge(hoveredEvent.kind, locale)}
            </Chip>
            <span className="text-caption-2-regular text-text-tertiary">
              {localizedConfidenceLabel(hoveredEvent.confidence, locale)}
            </span>
          </div>
          <p className="mt-1 truncate text-caption-1-medium text-text-primary">
            {eventHeadline(hoveredEvent)}
          </p>
        </div>
      )}
    </div>
  );
}
