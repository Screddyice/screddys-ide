import type { GrokBotOutcome } from "./browsingFallback.ts";
import { completeBrowseHandoff } from "./browsingFallbackLive.ts";

const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1", "localhost"]);
const MAX_BODY_CHARS = 200_000;

export const BROWSING_FALLBACK_RESULT_PATH = "/internal/browsing-fallback/result";

function isLoopbackAddress(remoteAddress: string | undefined): boolean {
  const host = String(remoteAddress ?? "")
    .trim()
    .replace(/^\[(.*)\]$/, "$1");
  const normalized = host.startsWith("::ffff:") ? host.slice("::ffff:".length) : host;
  return LOOPBACK.has(normalized);
}

export function callbackRemoteAddress(ip: string | undefined, hostHeader: string): string {
  const hostname = (hostHeader.split(":")[0] ?? "").replace(/^\[(.*)\]$/, "$1");
  return ip ?? (isLoopbackAddress(hostname) ? "127.0.0.1" : hostname);
}

export function browsingFallbackResultHandler(remoteAddress: string | undefined, rawBody: string) {
  if (!isLoopbackAddress(remoteAddress)) return { status: 403, body: { error: "loopback only" } };
  if (rawBody.length > MAX_BODY_CHARS) return { status: 413, body: { error: "body is too large" } };
  let body: unknown;
  try {
    body = JSON.parse(rawBody);
  } catch {
    return { status: 400, body: { error: "invalid json" } };
  }
  if (typeof body !== "object" || body === null)
    return { status: 400, body: { error: "invalid json" } };
  const record = body as Record<string, unknown>;
  const requestId = typeof record.requestId === "string" ? record.requestId : "";
  const token = typeof record.token === "string" ? record.token : "";
  if (!requestId || !token)
    return { status: 400, body: { error: "requestId and token are required" } };
  const result: GrokBotOutcome =
    record.ok === false
      ? { ok: false, stuck: "timeout" }
      : {
          ok: true,
          url: typeof record.url === "string" ? record.url : undefined,
          title: typeof record.title === "string" ? record.title : undefined,
          markdown: typeof record.markdown === "string" ? record.markdown : undefined,
          data: record.data,
          summary: typeof record.summary === "string" ? record.summary : undefined,
        };
  return completeBrowseHandoff(requestId, token, result);
}
