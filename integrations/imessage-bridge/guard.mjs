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
 * A text over the limits comes back with hold: true so the caller can fold it into one
 * later catch-up text (see heldTexts). Exact repeats come back hold: false and are dropped.
 */
export function sendGuard({ now = Date.now } = {}) {
  let sent = [];
  let failures = 0;
  let pauseMs = 0;
  let pausedUntil = 0;

  return {
    check(chatGuid, text) {
      const at = now();
      if (at < pausedUntil) return { ok: false, hold: true, reason: "paused after failed sends" };
      sent = sent.filter((entry) => at - entry.at < HOUR_MS);
      const key = `${chatGuid ?? ""}\u0000${normalize(text)}`;
      if (sent.some((entry) => entry.key === key && at - entry.at < DUPLICATE_WINDOW_MS)) {
        return { ok: false, hold: false, reason: "same text sent in the last 10 minutes" };
      }
      if (sent.filter((entry) => at - entry.at < BURST_WINDOW_MS).length >= BURST_LIMIT) {
        return { ok: false, hold: true, reason: `more than ${BURST_LIMIT} texts in 5 minutes` };
      }
      if (sent.length >= HOUR_LIMIT) {
        return { ok: false, hold: true, reason: `more than ${HOUR_LIMIT} texts in an hour` };
      }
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

export const MAX_TEXT_CHARS = 1800;

/** Packs paragraphs into as few texts as fit, so one update is one text, not one per line. */
export function packParts(parts, maxChars = MAX_TEXT_CHARS) {
  const packed = [];
  for (const part of parts) {
    const last = packed.at(-1);
    if (last !== undefined && last.length + 2 + part.length <= maxChars) packed[packed.length - 1] = `${last}\n\n${part}`;
    else packed.push(part);
  }
  return packed;
}

/**
 * Texts the guard held back, per chat. peek() builds one combined catch-up text, keeping
 * the newest updates when they do not all fit.
 */
export function heldTexts({ maxChars = MAX_TEXT_CHARS } = {}) {
  const byChat = new Map();
  return {
    add(chatGuid, text) {
      const list = byChat.get(chatGuid) ?? [];
      const key = normalize(text);
      if (!list.some((item) => normalize(item) === key)) list.push(text);
      byChat.set(chatGuid, list);
    },
    chats: () => [...byChat.keys()],
    size: (chatGuid) => byChat.get(chatGuid)?.length ?? 0,
    peek(chatGuid) {
      const list = byChat.get(chatGuid) ?? [];
      if (list.length === 0) return "";
      if (list.length === 1) return list[0];
      const header = `Catching up on ${list.length} updates:`;
      const kept = [];
      let length = header.length;
      for (const text of [...list].reverse()) {
        if (length + 2 + text.length > maxChars && kept.length > 0) break;
        kept.unshift(text);
        length += 2 + text.length;
      }
      const trimmed = list.length - kept.length;
      const lead = trimmed > 0 ? `${header} (${trimmed} older ones left out)` : header;
      return [lead, ...kept].join("\n\n");
    },
    clear(chatGuid) {
      byChat.delete(chatGuid);
    },
  };
}
