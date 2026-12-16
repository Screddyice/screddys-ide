import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";

import { useMediaQuery } from "~/hooks/useMediaQuery";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

// Scroll speed in CSS pixels per second.
const MARQUEE_SPEED_PX_PER_S = 24;
const MARQUEE_MIN_DURATION_S = 4;
// Gap between the two copies of the text in the looping ticker.
const MARQUEE_GAP_PX = 24;

/**
 * Shows text normally while it fits. When the text is wider than the space it
 * gets, it scrolls right to left as a continuous ticker that loops seamlessly.
 * With reduced motion it falls back to an ellipsis; the surrounding tooltip
 * carries the full text.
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
  const [sizes, setSizes] = useState({ overflow: 0, textWidth: 0 });
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the scroll distance in step with the rendered text and container widths
  useLayoutEffect(() => {
    const container = containerRef.current;
    const text = textRef.current;
    if (!container || !text) return;
    const measure = () => {
      // The first copy keeps the text's natural width even while the ticker runs.
      const textWidth = text.getBoundingClientRect().width;
      const delta = textWidth - container.clientWidth;
      const overflow = delta > 1 ? Math.ceil(delta) : 0;
      setSizes((previous) =>
        previous.overflow === overflow && previous.textWidth === textWidth
          ? previous
          : { overflow, textWidth },
      );
    };
    measure();
    return observeResize([container, text], measure);
  }, []);

  const overflowing = sizes.overflow > 0;
  const animate = overflowing && !reducedMotion;
  const distance = sizes.textWidth + MARQUEE_GAP_PX;
  const duration = Math.max(MARQUEE_MIN_DURATION_S, distance / MARQUEE_SPEED_PX_PER_S);

  return (
    <span
      ref={containerRef}
      data-overflow-marquee={animate ? "scrolling" : overflowing ? "truncated" : "static"}
      className={cn("block min-w-0 overflow-hidden whitespace-nowrap", className)}
    >
      <span
        className={cn(
          "inline-block whitespace-nowrap",
          overflowing && reducedMotion && "block truncate",
          animate && "overflow-marquee-track",
        )}
        style={
          animate
            ? ({
                "--overflow-marquee-distance": distance + "px",
                "--overflow-marquee-duration": duration + "s",
                gap: MARQUEE_GAP_PX + "px",
              } as CSSProperties)
            : undefined
        }
      >
        <span ref={textRef} className="inline-block whitespace-nowrap">
          {children}
        </span>
        {animate ? (
          <span aria-hidden="true" className="inline-block whitespace-nowrap">
            {children}
          </span>
        ) : null}
      </span>
    </span>
  );
}
