/**
 * Chrome first, then HyperCrawl, then Grok Bot's own browser over a webhook.
 * Stuck means a timeout, a blocked page, a missing tool, or three failed
 * actions in two minutes — not a missed click or a tab a person is driving.
 */
export type BrowseStep = "chrome" | "hypercrawl" | "grokbot";

export type StuckReason = "timeout" | "repeated-failures" | "blocked-page" | "missing-tool";

export const REPEATED_FAILURE_THRESHOLD = 3;
const FAILURE_WINDOW_MS = 2 * 60 * 1000;

/** Plain text Shawn gets when the job is handed to Grok Bot. No IDs, links, or paths. */
export const PLAIN_HANDOFF_TEXT =
  "Chrome and HyperCrawl both couldn't finish that page, so I asked Grok Bot to try it in its own browser. I'll put the result back in your chat when it's done.";

const FALLBACK_OPERATIONS = new Set<string>([
  "open",
  "navigate",
  "snapshot",
  "click",
  "type",
  "press",
  "scroll",
  "hover",
  "select",
  "drag",
  "upload",
  "waitFor",
  "evaluate",
]);

const MISSING_TOOL_TAGS = new Set([
  "PreviewAutomationNoAvailableHostError",
  "PreviewAutomationUnsupportedClientError",
  "PreviewAutomationUnavailableError",
  "McpCapabilityUnavailableError",
  "PreviewAutomationRemoteUnavailableError",
  "PreviewAutomationClientDisconnectedError",
  "PreviewAutomationRequestQueueClosedError",
]);

const TIMEOUT_TAGS = new Set([
  "PreviewAutomationTimeoutError",
  "PreviewAutomationRecordingDeadlineExpiredError",
]);

/** Interruptions that mean "don't take over", not "Chrome is stuck". */
const NOT_STUCK_CONTROL_REASONS = new Set([
  "humanControl",
  "agentMismatch",
  "dialogPending",
  "tabRequired",
]);

const BLOCKED_PAGE_PATTERN =
  /captcha|access[\s-]?denied|attention required|just a moment|cf-challenge|cloudflare(?:\s+challenge)?|blocked(?:\s+page)?|\b403\b|\bforbidden\b|bot[\s-]?detection|verify you are human/i;

export const GROK_BOT_HANDOFF_KIND = "ide-browse-fallback";

export interface TaggedErrorLike {
  readonly _tag?: string;
  readonly message?: string;
  readonly reason?: unknown;
  readonly status?: number;
}

export interface PageHint {
  readonly url?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly text?: string | null | undefined;
}

export type ChromeOutcome<T = unknown, E extends TaggedErrorLike = TaggedErrorLike> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type HypercrawlOutcome =
  | {
      readonly ok: true;
      readonly url?: string | undefined;
      readonly title?: string | undefined;
      readonly markdown?: string | undefined;
      readonly data?: unknown;
    }
  | {
      readonly ok: false;
      readonly stuck: StuckReason;
      readonly error?: TaggedErrorLike | undefined;
      readonly blocked?: boolean | undefined;
    };

export type GrokBotOutcome =
  | {
      readonly ok: true;
      readonly url?: string | undefined;
      readonly title?: string | undefined;
      readonly markdown?: string | undefined;
      readonly data?: unknown;
      readonly summary?: string | undefined;
      readonly handedOff?: boolean | undefined;
    }
  | {
      readonly ok: false;
      readonly stuck: StuckReason;
      readonly error?: TaggedErrorLike | undefined;
    };

export interface BrowseRequest {
  readonly operation: string;
  readonly input?: unknown;
  readonly threadKey: string;
  readonly url?: string;
  readonly goal: string;
  readonly requestId?: string;
}

export interface GrokBotHandoffPayload {
  readonly kind: typeof GROK_BOT_HANDOFF_KIND;
  readonly requestId: string;
  readonly url?: string;
  readonly goal: string;
  readonly want: string;
  readonly callback: {
    readonly url: string;
    readonly token: string;
    readonly threadKey?: string;
  };
}

export interface BrowseChainResult<T = unknown> {
  readonly ok: boolean;
  readonly via: BrowseStep;
  readonly steps: readonly BrowseStep[];
  readonly stuckReasons: readonly StuckReason[];
  readonly value?: T | undefined;
  readonly fallback?: {
    readonly url?: string | undefined;
    readonly title?: string | undefined;
    readonly markdown?: string | undefined;
    readonly data?: unknown;
    readonly summary?: string | undefined;
    readonly note: string;
    readonly handedOff?: boolean | undefined;
  };
  readonly error?: TaggedErrorLike | undefined;
  readonly notified?: boolean | undefined;
  readonly grokBotConfigured?: boolean | undefined;
}

export interface BrowsingFallbackDeps<T = unknown> {
  readonly chrome: () => Promise<ChromeOutcome<T>>;
  readonly hypercrawl?: (request: BrowseRequest) => Promise<HypercrawlOutcome>;
  readonly grokbot?: (request: BrowseRequest) => Promise<GrokBotOutcome>;
  readonly notify?: (text: string) => Promise<void>;
  readonly history: FailureHistory;
  readonly now?: () => number;
}

export class FailureHistory {
  readonly #windowMs: number;
  readonly #events = new Map<string, number[]>();

  constructor(windowMs = FAILURE_WINDOW_MS) {
    this.#windowMs = windowMs;
  }

  record(threadKey: string, at: number): number {
    const next = this.#prune(threadKey, at);
    next.push(at);
    this.#events.set(threadKey, next);
    return next.length;
  }

  count(threadKey: string, at: number): number {
    return this.#prune(threadKey, at).length;
  }

  clear(threadKey: string): void {
    this.#events.delete(threadKey);
  }

  #prune(threadKey: string, at: number): number[] {
    const cutoff = at - this.#windowMs;
    const kept = (this.#events.get(threadKey) ?? []).filter((time) => time > cutoff);
    this.#events.set(threadKey, kept);
    return kept;
  }
}

export function isFallbackOperation(operation: string): boolean {
  return FALLBACK_OPERATIONS.has(operation);
}

function errorTag(error: TaggedErrorLike | undefined): string | undefined {
  return typeof error?._tag === "string" ? error._tag : undefined;
}

export function looksBlocked(hint: PageHint | undefined, error?: TaggedErrorLike): boolean {
  if (
    typeof error?.status === "number" &&
    (error.status === 401 || error.status === 403 || error.status === 429)
  ) {
    return true;
  }
  const reason = typeof error?.reason === "string" ? error.reason : "";
  const message = error?.message ?? "";
  const haystack = [hint?.url, hint?.title, hint?.text, reason, message].filter(Boolean).join(" ");
  return haystack.length > 0 && BLOCKED_PAGE_PATTERN.test(haystack);
}

function isNotStuckControl(error: TaggedErrorLike): boolean {
  if (errorTag(error) !== "PreviewAutomationControlInterruptedError") return false;
  return typeof error.reason === "string" && NOT_STUCK_CONTROL_REASONS.has(error.reason);
}

/**
 * A missed click or a tab the agent forgot to open is not stuck on its own.
 * Those increment the failure window; the third one in two minutes is stuck.
 */
export function chromeStuckReason(
  outcome: ChromeOutcome,
  history: FailureHistory,
  threadKey: string,
  now: number,
): StuckReason | null {
  if (outcome.ok) {
    return looksBlocked(pageHintFromValue(outcome.value)) ? "blocked-page" : null;
  }
  const error = outcome.error;
  if (isNotStuckControl(error)) return null;
  const tag = errorTag(error);
  if (tag && TIMEOUT_TAGS.has(tag)) return "timeout";
  if (tag && MISSING_TOOL_TAGS.has(tag)) return "missing-tool";
  if (looksBlocked(undefined, error)) return "blocked-page";
  if (/timed?\s*out/i.test(error.message ?? "")) return "timeout";
  const failures = history.count(threadKey, now) + 1;
  if (failures >= REPEATED_FAILURE_THRESHOLD) return "repeated-failures";
  return null;
}

export function hypercrawlStuckReason(outcome: HypercrawlOutcome): StuckReason | null {
  if (outcome.ok) {
    return looksBlocked({ url: outcome.url, title: outcome.title, text: outcome.markdown })
      ? "blocked-page"
      : null;
  }
  if (outcome.blocked) return "blocked-page";
  return outcome.stuck;
}

function pageHintFromValue(value: unknown): PageHint | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  return {
    url:
      typeof record.url === "string" || record.url === null
        ? (record.url as string | null)
        : undefined,
    title:
      typeof record.title === "string" || record.title === null
        ? (record.title as string | null)
        : undefined,
    text: typeof record.text === "string" ? record.text : undefined,
  };
}

export function urlFromInput(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null) return undefined;
  const record = input as Record<string, unknown>;
  if (typeof record.url === "string" && /^https?:\/\//i.test(record.url)) return record.url;
  return undefined;
}

export function goalFromRequest(operation: string, input: unknown, url?: string): string {
  const page = url ?? "the page";
  switch (operation) {
    case "open":
    case "navigate":
      return `Open ${page} and return the title, the final URL, and the main visible text.`;
    case "snapshot":
      return `Read ${page} and return the title, the final URL, and the main visible text.`;
    default:
      return `Finish this browser work on ${page}: ${operation}. Return the title, the final URL, a short summary of what you did, and the main visible text.`;
  }
}

export const GROK_BOT_WANT =
  "Use your own browser on your computer, not Chrome on the Mac and not HyperCrawl. Return the page title, the final URL, a short summary of what you found or did, and the main visible text or markdown.";

export function fallbackNote(via: BrowseStep, handedOff = false): string {
  if (via === "hypercrawl") {
    return "Chrome couldn't finish that page, so HyperCrawl fetched it instead.";
  }
  if (handedOff) {
    return "Chrome and HyperCrawl both couldn't finish that page, so I asked Grok Bot to try it in its own browser. The result is not back yet.";
  }
  return "Chrome and HyperCrawl both couldn't finish that page, so Grok Bot opened it in its own browser.";
}

export function assertPlainStatusText(text: string): void {
  if (/https?:\/\//i.test(text) || /\bSCR-\d+\b/.test(text) || /t3-thread:\/\//.test(text)) {
    throw new Error("status text must not contain links, ticket IDs, or thread URIs");
  }
  if (/\/(?:Users|home|var|tmp|Applications)\//.test(text) || /(?:^|\s)\.\//.test(text)) {
    throw new Error("status text must not contain file paths");
  }
}

export async function runBrowsingFallback<T>(
  request: BrowseRequest,
  deps: BrowsingFallbackDeps<T>,
): Promise<BrowseChainResult<T>> {
  const now = deps.now ?? Date.now;
  const steps: BrowseStep[] = ["chrome"];
  const chrome = await deps.chrome();
  const chromeReason = chromeStuckReason(chrome, deps.history, request.threadKey, now());
  if (!chromeReason) {
    if (chrome.ok) deps.history.clear(request.threadKey);
    return chrome.ok
      ? { ok: true, via: "chrome", steps, stuckReasons: [], value: chrome.value }
      : { ok: false, via: "chrome", steps, stuckReasons: [], error: chrome.error };
  }
  deps.history.record(request.threadKey, now());

  const hypercrawl = deps.hypercrawl
    ? await deps.hypercrawl(request)
    : ({ ok: false, stuck: "missing-tool" } satisfies HypercrawlOutcome);
  steps.push("hypercrawl");
  const hypercrawlReason = hypercrawlStuckReason(hypercrawl);
  if (!hypercrawlReason && hypercrawl.ok) {
    deps.history.clear(request.threadKey);
    return {
      ok: true,
      via: "hypercrawl",
      steps,
      stuckReasons: [chromeReason],
      fallback: {
        url: hypercrawl.url ?? request.url,
        title: hypercrawl.title,
        markdown: hypercrawl.markdown,
        data: hypercrawl.data,
        note: fallbackNote("hypercrawl"),
      },
    };
  }
  const hypercrawlStuck = hypercrawlReason ?? "missing-tool";

  if (!deps.grokbot) {
    return {
      ok: false,
      via: "chrome",
      steps,
      stuckReasons: [chromeReason, hypercrawlStuck],
      error: chrome.ok ? { _tag: "BlockedPage", message: "The page was blocked." } : chrome.error,
      grokBotConfigured: false,
    };
  }

  steps.push("grokbot");
  let notified = false;
  const notify = deps.notify;
  if (notify) {
    assertPlainStatusText(PLAIN_HANDOFF_TEXT);
    await notify(PLAIN_HANDOFF_TEXT);
    notified = true;
  }
  const grokbot = await deps.grokbot(request);
  if (grokbot.ok) {
    deps.history.clear(request.threadKey);
    return {
      ok: true,
      via: "grokbot",
      steps,
      stuckReasons: [chromeReason, hypercrawlStuck],
      fallback: {
        url: grokbot.url ?? request.url,
        title: grokbot.title,
        markdown: grokbot.markdown,
        data: grokbot.data,
        summary: grokbot.summary,
        note: fallbackNote("grokbot", grokbot.handedOff === true),
        handedOff: grokbot.handedOff,
      },
      notified,
      grokBotConfigured: true,
    };
  }
  return {
    ok: false,
    via: "grokbot",
    steps,
    stuckReasons: [chromeReason, hypercrawlStuck, grokbot.stuck],
    error: grokbot.error ?? (chrome.ok ? undefined : chrome.error),
    notified,
    grokBotConfigured: true,
  };
}
