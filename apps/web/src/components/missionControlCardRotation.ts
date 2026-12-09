import { useEffect, useState } from "react";

const ROTATE_MS = 10_000;
export const ROUND_REPLAY_MS = 4 * 60 * 60 * 1000;

interface RoundMemory {
  readonly seen: Set<string>;
  lastRoundAtMs: number | null;
}

// Per app launch on purpose: a restart starts every banner fresh with one round.
const rounds = new Map<string, RoundMemory>();

/** Tests start each case as a fresh app launch. */
export function forgetBannerRounds() {
  rounds.clear();
}

/** A round runs when a card appears that was not shown before, or four hours after the last round. */
export function roundIsDue(
  keys: readonly string[],
  seen: ReadonlySet<string>,
  lastRoundAtMs: number | null,
  nowMs: number,
): boolean {
  if (keys.length === 0) return false;
  if (keys.some((key) => !seen.has(key))) return true;
  return lastRoundAtMs !== null && nowMs - lastRoundAtMs >= ROUND_REPLAY_MS;
}

/**
 * Shows each card once, 10 seconds apiece, when something new arrives or four hours have
 * passed, then stops. The pointer over the card pauses it. `active` is true during a round.
 */
export function useCardRounds(
  name: string,
  keys: readonly string[],
  index: number,
  onStep: (step: number) => void,
  onRestart: () => void,
) {
  const [held, setHeld] = useState(false);
  const [remaining, setRemaining] = useState(0);
  const signature = keys.join("\n");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts a round when new cards arrive, and schedules the four-hour replay
  useEffect(() => {
    const memory = rounds.get(name) ?? { seen: new Set<string>(), lastRoundAtMs: null };
    rounds.set(name, memory);
    const cards = signature === "" ? [] : signature.split("\n");
    let replay: number | undefined;
    const check = () => {
      const now = Date.now();
      if (roundIsDue(cards, memory.seen, memory.lastRoundAtMs, now)) {
        for (const key of cards) memory.seen.add(key);
        memory.lastRoundAtMs = now;
        onRestart();
        setRemaining(cards.length);
      }
      if (memory.lastRoundAtMs !== null && cards.length > 0) {
        replay = window.setTimeout(check, memory.lastRoundAtMs + ROUND_REPLAY_MS - now);
      }
    };
    check();
    return () => window.clearTimeout(replay);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `signature` stands for `keys`; `onRestart` is called, not watched
  }, [name, signature]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer moves the card on during a round; restarting it on each move gives every card its full 10 seconds
  useEffect(() => {
    if (remaining === 0 || held) return;
    const timer = window.setTimeout(() => {
      if (remaining > 1) onStep(1);
      setRemaining(remaining - 1);
    }, ROTATE_MS);
    return () => window.clearTimeout(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- `index` restarts the timer, so a card moved to by hand also gets its full 10 seconds
  }, [remaining, held, index, onStep]);

  return {
    active: remaining > 0 || held,
    hold: { onPointerEnter: () => setHeld(true), onPointerLeave: () => setHeld(false) },
  };
}
