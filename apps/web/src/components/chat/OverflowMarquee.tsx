import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

// Scroll speed in CSS pixels per second; the loop also pauses at both ends.
const MARQUEE_SPEED_PX_PER_S = 24;
const MARQUEE_MIN_DURATION_S = 6;

/**
 * Shows text normally while it fits. When the text is wider than the space it
 * gets, it scrolls back and forth like a marquee, pausing at each end. With
 * reduced motion it falls back to an ellipsis; the surrounding tooltip carries
 * the full text.
 */
export function OverflowMarquee({
  children,
  className,
}: {
  readonly children: string;
  readonly className?: string;
}) {
  const containerRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const [overflow, setOverflow] = useState(0);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the scroll distance in step with the rendered text and container widths
  useLayoutEffect(() => {
    const container = containerRef.current;
    const text = textRef.current;
    if (!container || !text) return;
    const measure = () => {
      const delta = text.scrollWidth - container.clientWidth;
      setOverflow(delta > 1 ? Math.ceil(delta) : 0);
    };
    measure();
    return observeResize([container, text], measure);
  }, []);

  const overflowing = overflow > 0;
  const animate = overflowing && !reducedMotion;
  const duration = Math.max(MARQUEE_MIN_DURATION_S, (overflow / MARQUEE_SPEED_PX_PER_S) * 2 + 3);

  return (
    <span
      ref={containerRef}
      data-overflow-marquee={animate ? "scrolling" : overflowing ? "truncated" : "static"}
      className={cn("block min-w-0 overflow-hidden whitespace-nowrap", className)}
    >
      <span
        ref={textRef}
        className={cn(
          "inline-block whitespace-nowrap",
          overflowing && reducedMotion && "block truncate",
          animate && "overflow-marquee-track",
        )}
        style={
          animate
            ? ({
                "--overflow-marquee-distance": overflow + "px",
                "--overflow-marquee-duration": duration + "s",
              } as CSSProperties)
            : undefined
        }
      >
        {children}
      </span>
    </span>
  );
}
