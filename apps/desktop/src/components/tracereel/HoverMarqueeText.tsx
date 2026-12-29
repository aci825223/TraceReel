import { useEffect, useRef, useState } from "react";
import { cx } from "@/utils/cx";

interface HoverMarqueeTextProps {
  text: string;
  /** Optional external hover trigger (e.g., hovering the parent list row). */
  hovered?: boolean;
  className?: string;
  /** Scroll speed in pixels per second (default: 52 px/s). */
  speedPxPerSec?: number;
}

/**
 * Apple Music / macOS-grade hover marquee text.
 * - Zero overhead at rest: renders normal single-line ellipsis with no observers or timers.
 * - On hover: measures exact pixel overflow; if text overflows, smoothly glides at a constant
 *   readable velocity with soft edge fade masks, pauses at both ends, and eases back to 0 on leave.
 */
export function HoverMarqueeText({
  text,
  hovered: externalHovered,
  className,
  speedPxPerSec = 52,
}: HoverMarqueeTextProps) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);

  const [selfHovered, setSelfHovered] = useState(false);
  const [overflowPx, setOverflowPx] = useState(0);

  const isHovered = externalHovered ?? selfHovered;

  useEffect(() => {
    if (!isHovered) {
      setOverflowPx(0);
      return;
    }
    const container = containerRef.current;
    const content = measureRef.current;
    if (!container || !content) return;

    const delta = Math.ceil(content.scrollWidth - container.clientWidth);
    if (delta > 3) {
      setOverflowPx(delta + 12);
    } else {
      setOverflowPx(0);
    }
  }, [isHovered, text]);

  const isAnimating = isHovered && overflowPx > 0;
  // Constant readable velocity: glide out + pause + glide back
  const travelSeconds = Math.min(14, Math.max(1.6, overflowPx / speedPxPerSec));
  const totalCycleSeconds = Number((travelSeconds * 2 + 1.4).toFixed(2));

  return (
    <span
      ref={containerRef}
      onPointerEnter={externalHovered === undefined ? () => setSelfHovered(true) : undefined}
      onPointerLeave={externalHovered === undefined ? () => setSelfHovered(false) : undefined}
      className={cx(
        "relative block min-w-0 overflow-hidden whitespace-nowrap",
        !isAnimating && "text-ellipsis",
        isAnimating && "tracereel-marquee-mask",
        className
      )}
    >
      <span
        ref={measureRef}
        className={cx(
          "inline-block align-top whitespace-nowrap will-change-transform",
          isAnimating
            ? "tracereel-marquee-track"
            : !isHovered
              ? "max-w-full truncate"
              : undefined
        )}
        style={
          isAnimating
            ? ({
                "--marquee-shift": `-${overflowPx}px`,
                "--marquee-duration": `${totalCycleSeconds}s`,
              } as React.CSSProperties)
            : undefined
        }
      >
        {text}
      </span>
    </span>
  );
}
