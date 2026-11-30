import { isQuietHours, splitPlainTexts } from "./core.mjs";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
const MAX_CHARS = 480;
const MAX_PARTS = 3;

/**
 * Local apps on this Mac (Shawn's corpus) ask the bridge to text Shawn through
 * POST /bluebubbles/<webhookToken>/notify with {"text": "...", "source": "..."}.
 * Going through the bridge records the text as sent, so its echo is never read as a command.
 * Plain text only, no quiet-hours texts unless urgent, and a per-hour cap as a backstop.
 */
export function notifyHandler({ send, replyTo, now = () => new Date(), perHour = 6, log = () => {} }) {
  const sentAt = [];
  return async function notify(remoteAddress, rawBody) {
    if (!LOOPBACK.has(String(remoteAddress ?? ""))) return { status: 403, body: { error: "loopback only" } };
    if (!replyTo) return { status: 503, body: { error: "replyTo is not set" } };
    let body;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return { status: 400, body: { error: "invalid json" } };
    }
    const text = typeof body?.text === "string" ? body.text.trim() : "";
    if (!text) return { status: 400, body: { error: "text is required" } };
    if (text.length > MAX_CHARS) return { status: 413, body: { error: "text is too long" } };
    const at = now();
    if (isQuietHours(at) && body.urgent !== true) return { status: 202, body: { status: "held for quiet hours" } };
    const hourAgo = at.getTime() - 3_600_000;
    while (sentAt.length && sentAt[0] < hourAgo) sentAt.shift();
    if (sentAt.length >= perHour) return { status: 429, body: { error: "too many texts this hour" } };
    const parts = splitPlainTexts(text).slice(0, MAX_PARTS);
    if (parts.length === 0) return { status: 400, body: { error: "text is empty after cleanup" } };
    sentAt.push(at.getTime());
    try {
      for (const part of parts) await send(part);
    } catch (error) {
      log(`notify failed: ${String(error?.message ?? error).slice(0, 120)}`);
      return { status: 502, body: { error: "send failed" } };
    }
    log(`sent ${parts.length} notify text(s) from ${String(body.source ?? "local").slice(0, 40)}`);
    return { status: 200, body: { status: "sent", parts: parts.length } };
  };
}
