// @effect-diagnostics nodeBuiltinImport:off -- Reads a local config and token files, then POSTs to configured endpoints.
// @effect-diagnostics globalFetch:off globalTimers:off -- Promise-based browsing chain outside Effect.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  FailureHistory,
  GROK_BOT_HANDOFF_KIND,
  GROK_BOT_WANT,
  PLAIN_HANDOFF_TEXT,
  type BrowseRequest,
  type BrowsingFallbackDeps,
  type ChromeOutcome,
  type GrokBotHandoffPayload,
  type GrokBotOutcome,
  type HypercrawlOutcome,
} from "./browsingFallback.ts";

export const BROWSING_FALLBACK_FILE = "browsing-fallback.json";
const BROWSING_FALLBACK_RESULT_PATH = "/internal/browsing-fallback/result";
const DEFAULT_CALLBACK_URL = `http://127.0.0.1:3773${BROWSING_FALLBACK_RESULT_PATH}`;
const GROK_BOT_HANDOFF_TIMEOUT_MS = 120_000;

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "localhost"]);

export interface EndpointConfig {
  readonly url: string;
  readonly tokenFile: string;
}

export interface BrowsingFallbackConfig {
  readonly hypercrawl?: EndpointConfig;
  readonly grokBotWebhook?: EndpointConfig;
  readonly notifyUrl?: string;
  readonly callbackUrl?: string;
}

export function isLoopbackUrl(raw: string): boolean {
  try {
    const url = new URL(raw);
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

function isAbsolutePath(value: string): boolean {
  return NodePath.isAbsolute(value);
}

function isHttpsOrLoopback(raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol === "https:") return true;
    return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
}

export function parseBrowsingFallbackConfig(raw: string): BrowsingFallbackConfig | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;
  const record = value as Record<string, unknown>;
  const readEndpoint = (input: unknown): EndpointConfig | null | undefined => {
    if (input === undefined) return undefined;
    if (typeof input !== "object" || input === null) return null;
    const endpoint = input as Record<string, unknown>;
    if (typeof endpoint.url !== "string" || typeof endpoint.tokenFile !== "string") return null;
    if (!isHttpsOrLoopback(endpoint.url) || !isAbsolutePath(endpoint.tokenFile)) return null;
    return { url: endpoint.url, tokenFile: endpoint.tokenFile };
  };
  const notifyUrl = typeof record.notifyUrl === "string" ? record.notifyUrl : undefined;
  if (notifyUrl !== undefined && !isLoopbackUrl(notifyUrl)) return null;
  const callbackUrl = typeof record.callbackUrl === "string" ? record.callbackUrl : undefined;
  if (callbackUrl !== undefined && !isLoopbackUrl(callbackUrl)) return null;
  const hypercrawl = readEndpoint(record.hypercrawl);
  const grokBotWebhook = readEndpoint(record.grokBotWebhook);
  if (hypercrawl === null || grokBotWebhook === null) return null;
  return {
    ...(hypercrawl ? { hypercrawl } : {}),
    ...(grokBotWebhook ? { grokBotWebhook } : {}),
    ...(notifyUrl ? { notifyUrl } : {}),
    ...(callbackUrl ? { callbackUrl } : {}),
  };
}

export function readBrowsingFallbackConfig(baseDir: string): BrowsingFallbackConfig | null {
  const file = NodePath.join(baseDir, BROWSING_FALLBACK_FILE);
  try {
    return parseBrowsingFallbackConfig(NodeFS.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

function readToken(tokenFile: string): string {
  try {
    return NodeFS.readFileSync(tokenFile, "utf8").trim();
  } catch {
    return "";
  }
}

const ACTION_OPERATIONS = new Set([
  "click",
  "type",
  "press",
  "scroll",
  "hover",
  "select",
  "drag",
  "upload",
  "evaluate",
  "waitFor",
]);

export function hypercrawlToolName(operation: string): "hypercrawl_acquire" | "hypercrawl_agent" {
  return ACTION_OPERATIONS.has(operation) ? "hypercrawl_agent" : "hypercrawl_acquire";
}

export async function callHypercrawl(
  request: BrowseRequest,
  endpoint: EndpointConfig,
): Promise<HypercrawlOutcome> {
  const token = readToken(endpoint.tokenFile);
  if (!token) return { ok: false, stuck: "missing-tool" };
  const tool = hypercrawlToolName(request.operation);
  const args =
    tool === "hypercrawl_agent" ? { url: request.url, goal: request.goal } : { url: request.url };
  if (!request.url) return { ok: false, stuck: "missing-tool" };
  try {
    const response = await fetch(endpoint.url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: request.requestId ?? "1",
        method: "tools/call",
        params: { name: tool, arguments: args },
      }),
      signal: AbortSignal.timeout(45_000),
    });
    if (response.status === 401 || response.status === 403 || response.status === 429) {
      return {
        ok: false,
        stuck: "blocked-page",
        blocked: true,
        error: { status: response.status },
      };
    }
    if (response.status === 404)
      return { ok: false, stuck: "missing-tool", error: { status: 404 } };
    if (!response.ok) {
      return {
        ok: false,
        stuck: response.status === 408 || response.status >= 500 ? "timeout" : "missing-tool",
        error: { status: response.status },
      };
    }
    const body = (await response.json()) as Record<string, unknown>;
    const result = unwrapMcpResult(body);
    if (!result.ok && result.blocked) return { ok: false, stuck: "blocked-page", blocked: true };
    if (!result.ok) return { ok: false, stuck: result.stuck ?? "timeout" };
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      stuck: /timed?\s*out|abort/i.test(message) ? "timeout" : "missing-tool",
      error: { message },
    };
  }
}

function unwrapMcpResult(body: Record<string, unknown>): HypercrawlOutcome {
  const rpcError = body.error;
  if (rpcError) return { ok: false, stuck: "missing-tool" };
  const result = (body.result ?? body) as Record<string, unknown>;
  const structured =
    typeof result.structuredContent === "object" && result.structuredContent !== null
      ? (result.structuredContent as Record<string, unknown>)
      : result;
  if (structured.blocked === true) return { ok: false, stuck: "blocked-page", blocked: true };
  const markdown =
    typeof structured.markdown === "string"
      ? structured.markdown
      : typeof structured.finalMarkdown === "string"
        ? structured.finalMarkdown
        : typeof structured.finalText === "string"
          ? structured.finalText
          : undefined;
  const url =
    typeof structured.finalUrl === "string"
      ? structured.finalUrl
      : typeof structured.url === "string"
        ? structured.url
        : undefined;
  const title = typeof structured.title === "string" ? structured.title : undefined;
  const data = structured.data;
  if (markdown || data || url || title) return { ok: true, url, title, markdown, data };
  return { ok: false, stuck: "timeout" };
}

export async function postNotify(notifyUrl: string, text: string): Promise<void> {
  if (!isLoopbackUrl(notifyUrl) || text !== PLAIN_HANDOFF_TEXT) return;
  const response = await fetch(notifyUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, source: "browsing-fallback" }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok && response.status !== 202) {
    throw new Error(`notify failed: ${response.status}`);
  }
}

interface PendingHandoff {
  readonly token: string;
  readonly resolve: (result: GrokBotOutcome) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

const pending = new Map<string, PendingHandoff>();

export function completeBrowseHandoff(
  requestId: string,
  token: string,
  result: GrokBotOutcome,
): { status: number; body: { status: string } } {
  const entry = pending.get(requestId);
  if (!entry) return { status: 404, body: { status: "unknown request" } };
  if (!token || !timingSafeEqual(entry.token, token)) {
    return { status: 403, body: { status: "forbidden" } };
  }
  clearTimeout(entry.timer);
  pending.delete(requestId);
  entry.resolve(result);
  return { status: 200, body: { status: "accepted" } };
}

function timingSafeEqual(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  if (a.length !== b.length) return false;
  return NodeCrypto.timingSafeEqual(a, b);
}

function buildGrokBotPayload(
  request: BrowseRequest,
  callbackUrl: string,
  token: string,
  requestId: string,
): GrokBotHandoffPayload {
  return {
    kind: GROK_BOT_HANDOFF_KIND,
    requestId,
    ...(request.url ? { url: request.url } : {}),
    goal: request.goal,
    want: GROK_BOT_WANT,
    callback: {
      url: callbackUrl,
      token,
      threadKey: request.threadKey,
    },
  };
}

export async function handoffToGrokBot(
  request: BrowseRequest,
  endpoint: EndpointConfig,
  callbackUrl = DEFAULT_CALLBACK_URL,
  timeoutMs = GROK_BOT_HANDOFF_TIMEOUT_MS,
): Promise<GrokBotOutcome> {
  const token = readToken(endpoint.tokenFile);
  if (!token) return { ok: false, stuck: "missing-tool" };
  const requestId = request.requestId ?? NodeCrypto.randomUUID();
  const callbackToken = NodeCrypto.randomBytes(24).toString("hex");
  const payload = buildGrokBotPayload(request, callbackUrl, callbackToken, requestId);
  const result = waitForHandoffResult(requestId, callbackToken, timeoutMs);
  const started = await postWebhook(endpoint.url, token, payload);
  if (!started) {
    completeBrowseHandoff(requestId, callbackToken, { ok: false, stuck: "missing-tool" });
    return { ok: false, stuck: "missing-tool" };
  }
  return await result;
}

async function postWebhook(
  url: string,
  senderKey: string,
  payload: GrokBotHandoffPayload,
): Promise<boolean> {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        authorization: `Bearer ${senderKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

function waitForHandoffResult(
  requestId: string,
  token: string,
  timeoutMs: number,
): Promise<GrokBotOutcome> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      pending.delete(requestId);
      resolve({ ok: true, handedOff: true });
    }, timeoutMs);
    pending.set(requestId, {
      token,
      timer,
      resolve: (result) => {
        clearTimeout(timer);
        resolve(result);
      },
    });
  });
}

const sharedHistory = new FailureHistory();

export function getBrowsingFailureHistory() {
  return sharedHistory;
}

export function createLiveDeps<T>(
  baseDir: string,
  chrome: () => Promise<ChromeOutcome<T>>,
): BrowsingFallbackDeps<T> {
  const config = readBrowsingFallbackConfig(baseDir);
  return {
    chrome,
    history: sharedHistory,
    ...(config?.hypercrawl
      ? { hypercrawl: (request) => callHypercrawl(request, config.hypercrawl!) }
      : {}),
    ...(config?.grokBotWebhook && readToken(config.grokBotWebhook.tokenFile)
      ? {
          grokbot: (request) =>
            handoffToGrokBot(
              request,
              config.grokBotWebhook!,
              config.callbackUrl ?? DEFAULT_CALLBACK_URL,
            ),
        }
      : {}),
    ...(config?.notifyUrl ? { notify: (text) => postNotify(config.notifyUrl!, text) } : {}),
  };
}
