import { useEffect, useState } from "react";

const ROTATE_MS = 10_000;

/** Every 10 seconds, the next card, unless the pointer is over the card or the window is hidden. */
export function useCardRotation(count: number, index: number, onStep: (step: number) => void) {
  const [held, setHeld] = useState(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer moves the card on; restarting it on each move gives every card its full 10 seconds
  useEffect(() => {
    if (count < 2 || held) return;
    const timer = window.setInterval(() => {
      if (!document.hidden) onStep(1);
    }, ROTATE_MS);
    return () => window.clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `index` restarts the timer, so a card moved to by hand also gets its full 10 seconds
  }, [count, held, index, onStep]);
  return { onPointerEnter: () => setHeld(true), onPointerLeave: () => setHeld(false) };
}
