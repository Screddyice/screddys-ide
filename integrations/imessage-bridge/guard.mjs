// Last line of defense for outgoing texts. Every send passes through here, so a bug
// anywhere else (an echo loop, a nudge that repeats every tick, a chatty reply) cannot
// flood the chat. On 2026-11-30 a repeating nudge sent ~480 texts and Apple signed the
// Mac out of iMessage; these limits sit far below what that took.

export const DUPLICATE_WINDOW_MS = 10 * 60 * 1000;
// Short replies ("Done.", "Got it.") legitimately repeat, so they only count as a repeat
// within a minute. A loop that repeats one faster still hits the burst limit below.
export const SHORT_TEXT_CHARS = 40;
export const SHORT_DUPLICATE_WINDOW_MS = 60 * 1000;
export const BURST_WINDOW_MS = 5 * 60 * 1000;
export const BURST_LIMIT = 8;
export const HOUR_MS = 60 * 60 * 1000;
export const HOUR_LIMIT = 30;
export const DAY_MS = 24 * HOUR_MS;
export const DAY_LIMIT = 150;
// At most one text per 20 seconds. Added 2026-12-01 after Apple disabled iMessage on this Mac.
export const MIN_INTERVAL_MS = 20 * 1000;
export const FAILURES_TO_TRIP = 3;
export const FIRST_PAUSE_MS = 15 * 60 * 1000;
export const MAX_PAUSE_MS = 4 * HOUR_MS;

const normalize = (text) =>
  String(text ?? "")
    .replace(/\s+/gu, " ")
    .trim()
    .toLowerCase();

/**
 * check() says whether a text may go out now; record() reports how the send went.
 * A text over the limits comes back with hold: true so the caller can fold it into one
 * later catch-up text (see heldTexts). Exact repeats come back hold: false and are dropped.
 */
export function sendGuard({ now = Date.now } = {}) {
  let sent = [];
  let daySent = [];
  let failures = 0;
  let pauseMs = 0;
  let pausedUntil = 0;

  return {
    check(chatGuid, text) {
      const at = now();
      if (at < pausedUntil) return { ok: false, hold: true, reason: "paused after failed sends" };
      daySent = daySent.filter((time) => at - time < DAY_MS);
      sent = sent.filter((entry) => at - entry.at < HOUR_MS);
      const normalized = normalize(text);
      const key = `${chatGuid ?? ""}\u0000${normalized}`;
      const short = normalized.length <= SHORT_TEXT_CHARS;
      const window = short ? SHORT_DUPLICATE_WINDOW_MS : DUPLICATE_WINDOW_MS;
      if (sent.some((entry) => entry.key === key && at - entry.at < window)) {
        const reason = short
          ? "same short text sent in the last minute"
          : "same text sent in the last 10 minutes";
        return { ok: false, hold: false, reason };
      }
      if (sent.length > 0 && at - sent[sent.length - 1].at < MIN_INTERVAL_MS) {
        return { ok: false, hold: true, reason: "less than 20 seconds since the last text" };
      }
      if (daySent.length >= DAY_LIMIT) {
        return { ok: false, hold: true, reason: `more than ${DAY_LIMIT} texts in a day` };
      }
      if (sent.filter((entry) => at - entry.at < BURST_WINDOW_MS).length >= BURST_LIMIT) {
        return { ok: false, hold: true, reason: `more than ${BURST_LIMIT} texts in 5 minutes` };
      }
      if (sent.length >= HOUR_LIMIT) {
        return { ok: false, hold: true, reason: `more than ${HOUR_LIMIT} texts in an hour` };
      }
      // Count the attempt now, so a failing send still uses up the budget.
      sent.push({ key, at });
      daySent.push(at);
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

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

function splitLong(part, limit) {
  if (part.length <= limit) return [part];
  const chunks = [];
  let start = 0;
  const segments = graphemes.segment(part);
  while (part.length - start > limit) {
    const boundary = segments.containing(start + limit).index;
    const end = boundary > start ? boundary : start + limit;
    const window = part.slice(start, end);
    const sentence = [...window.matchAll(/[.!?]\s/gu)].at(-1)?.index ?? -1;
    const space = window.search(/\s(?=\S*$)/u);
    const cut =
      sentence >= limit / 2 ? sentence + 2 : space >= limit / 2 ? space + 1 : window.length;
    chunks.push(window.slice(0, cut));
    start += cut;
  }
  chunks.push(part.slice(start));
  return chunks;
}

export function packParts(parts, maxChars = MAX_TEXT_CHARS) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 1) throw new RangeError("Invalid text limit");
  const packed = [];
  for (const part of parts) {
    const last = packed.at(-1);
    if (last !== undefined && last.length + 2 + part.length <= maxChars)
      packed[packed.length - 1] = `${last}\n\n${part}`;
    else for (const chunk of splitLong(part, maxChars)) packed.push(chunk);
  }
  return packed;
}

// Acknowledge only the prefix accepted by the transport, even when new texts arrive mid-send.
export function heldTexts({ maxChars = MAX_TEXT_CHARS } = {}) {
  const byChat = new Map();
  const keys = (items) => [...new Set(items.map((item) => item.memoryKey).filter(Boolean))];
  function batch(chat) {
    const list = byChat.get(chat) ?? [];
    const items = list.slice(0, 1);
    let text = items[0]?.text ?? "";
    for (let i = 1; i < list.length; i++) {
      if (
        i >= (items[0].attempted ?? Infinity) ||
        items[0].separate ||
        list[i].separate ||
        list[i].memoryKey !== items[0].memoryKey
      )
        break;
      const next = [
        `Catching up on ${i + 1} updates:`,
        ...items.map((item) => item.text),
        list[i].text,
      ].join("\n\n");
      if (next.length > maxChars) break;
      items.push(list[i]);
      text = next;
    }
    return { text, items, memoryKeys: keys(items) };
  }
  return {
    add(chat, text, memoryKey, separate = false) {
      const list = byChat.get(chat) ?? [];
      const numbered = /^\(\d+\/\d+\) /.test(text);
      if (
        !numbered &&
        list.some(
          (item) => item.memoryKey === memoryKey && normalize(item.text) === normalize(text),
        )
      )
        return;
      list.push({ text, memoryKey, separate: separate || numbered });
      byChat.set(chat, list);
    },
    batch,
    ack(chat, { items }) {
      const list = byChat.get(chat);
      if (!list || !items.every((item, i) => item === list[i])) return;
      list.splice(0, items.length);
      if (!list.length) byChat.delete(chat);
    },
    memoryKeys: (chat) => keys(byChat.get(chat) ?? []),
    chats: () => [...byChat.keys()],
    size: (chat) => byChat.get(chat)?.length ?? 0,
    peek: (chat) => batch(chat).text,
    clear: (chat) => byChat.delete(chat),
  };
}
