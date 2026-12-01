// Last line of defense for outgoing texts. Every send passes through here, so a bug
// anywhere else (an echo loop, a nudge that repeats every tick, a chatty reply) cannot
// flood the chat. On 2026-11-30 a repeating nudge sent ~480 texts and Apple signed the
// Mac out of iMessage; these limits sit far below what that took.

export const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
export const BURST_WINDOW_MS = 5 * 60 * 1000;
export const BURST_LIMIT = 8;
export const HOUR_MS = 60 * 60 * 1000;
export const HOUR_LIMIT = 30;
export const FAILURES_TO_TRIP = 3;
export const FIRST_PAUSE_MS = 15 * 60 * 1000;
export const MAX_PAUSE_MS = 4 * HOUR_MS;

const normalize = (text) => String(text ?? "").replace(/\s+/gu, " ").trim().toLowerCase();

/**
 * check() says whether a text may go out now; record() reports how the send went.
 * Dropped texts are dropped, not queued: a backlog would flood the moment limits reset.
 */
export function sendGuard({ now = Date.now } = {}) {
  let sent = [];
  let failures = 0;
  let pauseMs = 0;
  let pausedUntil = 0;

  return {
    check(chatGuid, text) {
      const at = now();
      if (at < pausedUntil) return { ok: false, reason: "paused after failed sends" };
      sent = sent.filter((entry) => at - entry.at < HOUR_MS);
      const key = `${chatGuid ?? ""}\u0000${normalize(text)}`;
      if (sent.some((entry) => entry.key === key && at - entry.at < DUPLICATE_WINDOW_MS)) {
        return { ok: false, reason: "same text sent in the last 10 minutes" };
      }
      if (sent.filter((entry) => at - entry.at < BURST_WINDOW_MS).length >= BURST_LIMIT) {
        return { ok: false, reason: `more than ${BURST_LIMIT} texts in 5 minutes` };
      }
      if (sent.length >= HOUR_LIMIT) return { ok: false, reason: `more than ${HOUR_LIMIT} texts in an hour` };
      // Count the attempt now, so a failing send still uses up the budget.
      sent.push({ key, at });
      return { ok: true };
    },
    record(ok) {
      if (ok) {
        failures = 0;
        pauseMs = 0;
        return;
      }
      failures += 1;
      if (failures < FAILURES_TO_TRIP) return;
      pauseMs = pauseMs ? Math.min(pauseMs * 2, MAX_PAUSE_MS) : FIRST_PAUSE_MS;
      pausedUntil = now() + pauseMs;
      failures = 0;
    },
    pausedFor() {
      return Math.max(0, pausedUntil - now());
    },
  };
}

/** Folds a reply into at most `max` texts; the overflow joins the last one instead of being lost. */
export function capParts(parts, max = 4) {
  if (parts.length <= max) return parts;
  return [...parts.slice(0, max - 1), parts.slice(max - 1).join("\n\n")];
}
