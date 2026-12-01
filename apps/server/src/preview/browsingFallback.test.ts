import { describe, expect, it } from "vite-plus/test";

import {
  FailureHistory,
  GROK_BOT_HANDOFF_KIND,
  PLAIN_HANDOFF_TEXT,
  REPEATED_FAILURE_THRESHOLD,
  assertPlainStatusText,
  chromeStuckReason,
  fallbackNote,
  goalFromRequest,
  hypercrawlStuckReason,
  isFallbackOperation,
  looksBlocked,
  runBrowsingFallback,
  urlFromInput,
  type BrowseRequest,
  type ChromeOutcome,
} from "./browsingFallback.ts";

const threadKey = "thread-1";
const request: BrowseRequest = {
  operation: "navigate",
  threadKey,
  url: "https://example.com",
  goal: goalFromRequest("navigate", { url: "https://example.com" }, "https://example.com"),
  input: { url: "https://example.com" },
};

const timeoutError = { _tag: "PreviewAutomationTimeoutError", message: "timed out after 15000ms" };
const missingHost = {
  _tag: "PreviewAutomationNoAvailableHostError",
  message: "No preview automation host is available",
};
const clickFail = {
  _tag: "PreviewAutomationExecutionError",
  message: "click failed",
  reason: "not found",
};

function chromeOk(title = "Example"): ChromeOutcome<{ url: string; title: string }> {
  return { ok: true, value: { url: "https://example.com", title } };
}

describe("stuck detection", () => {
  it("does not treat a successful Chrome navigation as stuck", () => {
    const history = new FailureHistory();
    expect(chromeStuckReason(chromeOk(), history, threadKey, 1_000)).toBeNull();
  });

  it("treats a timeout as stuck immediately", () => {
    const history = new FailureHistory();
    expect(chromeStuckReason({ ok: false, error: timeoutError }, history, threadKey, 1_000)).toBe(
      "timeout",
    );
  });

  it("treats a missing browser host as a missing tool", () => {
    const history = new FailureHistory();
    expect(chromeStuckReason({ ok: false, error: missingHost }, history, threadKey, 1_000)).toBe(
      "missing-tool",
    );
  });

  it("treats a blocked or challenge page as stuck even when Chrome reports success", () => {
    const history = new FailureHistory();
    expect(
      chromeStuckReason(
        {
          ok: true,
          value: { url: "https://example.com/cdn-cgi/challenge", title: "Just a moment..." },
        },
        history,
        threadKey,
        1_000,
      ),
    ).toBe("blocked-page");
    expect(looksBlocked(undefined, { status: 403, message: "Forbidden" })).toBe(true);
  });

  it("does not treat a single failed click as stuck", () => {
    const history = new FailureHistory();
    expect(
      chromeStuckReason({ ok: false, error: clickFail }, history, threadKey, 1_000),
    ).toBeNull();
  });

  it("treats the third failed action in the window as repeated-failures", () => {
    const history = new FailureHistory();
    history.record(threadKey, 1_000);
    history.record(threadKey, 2_000);
    expect(history.count(threadKey, 3_000)).toBe(REPEATED_FAILURE_THRESHOLD - 1);
    expect(chromeStuckReason({ ok: false, error: clickFail }, history, threadKey, 3_000)).toBe(
      "repeated-failures",
    );
  });

  it("forgets failures outside the two-minute window", () => {
    const history = new FailureHistory();
    history.record(threadKey, 1_000);
    history.record(threadKey, 2_000);
    expect(
      chromeStuckReason(
        { ok: false, error: clickFail },
        history,
        threadKey,
        2_000 + 2 * 60 * 1000 + 1,
      ),
    ).toBeNull();
  });

  it("does not treat a human-controlled tab as stuck", () => {
    const history = new FailureHistory();
    expect(
      chromeStuckReason(
        {
          ok: false,
          error: { _tag: "PreviewAutomationControlInterruptedError", reason: "humanControl" },
        },
        history,
        threadKey,
        1_000,
      ),
    ).toBeNull();
  });

  it("treats a HyperCrawl blocked outcome as blocked-page", () => {
    expect(hypercrawlStuckReason({ ok: false, stuck: "timeout", blocked: true })).toBe(
      "blocked-page",
    );
    expect(hypercrawlStuckReason({ ok: false, stuck: "missing-tool" })).toBe("missing-tool");
    expect(
      hypercrawlStuckReason({
        ok: true,
        url: "https://example.com",
        title: "Example",
        markdown: "Hi",
      }),
    ).toBeNull();
  });
});

describe("chain ordering and fall-through", () => {
  it("stops at Chrome when navigation works", async () => {
    const calls: string[] = [];
    const result = await runBrowsingFallback(request, {
      chrome: async () => {
        calls.push("chrome");
        return chromeOk();
      },
      hypercrawl: async () => {
        calls.push("hypercrawl");
        return { ok: true, markdown: "nope" };
      },
      grokbot: async () => {
        calls.push("grokbot");
        return { ok: true, summary: "nope" };
      },
      notify: async () => {
        calls.push("notify");
      },
      history: new FailureHistory(),
      now: () => 1_000,
    });
    expect(calls).toEqual(["chrome"]);
    expect(result).toMatchObject({ ok: true, via: "chrome", steps: ["chrome"], stuckReasons: [] });
    expect(result.value).toEqual({ url: "https://example.com", title: "Example" });
    expect(result.notified).toBeUndefined();
  });

  it("falls through to HyperCrawl after a Chrome timeout and stops there on success", async () => {
    const calls: string[] = [];
    const result = await runBrowsingFallback(request, {
      chrome: async () => {
        calls.push("chrome");
        return { ok: false, error: timeoutError };
      },
      hypercrawl: async (req) => {
        calls.push("hypercrawl");
        expect(req.url).toBe("https://example.com");
        return {
          ok: true,
          url: "https://example.com",
          title: "Example",
          markdown: "Hello from HyperCrawl",
        };
      },
      grokbot: async () => {
        calls.push("grokbot");
        return { ok: true, summary: "nope" };
      },
      notify: async () => {
        calls.push("notify");
      },
      history: new FailureHistory(),
      now: () => 1_000,
    });
    expect(calls).toEqual(["chrome", "hypercrawl"]);
    expect(result.ok).toBe(true);
    expect(result.via).toBe("hypercrawl");
    expect(result.steps).toEqual(["chrome", "hypercrawl"]);
    expect(result.stuckReasons).toEqual(["timeout"]);
    expect(result.fallback).toMatchObject({
      markdown: "Hello from HyperCrawl",
      note: fallbackNote("hypercrawl"),
    });
    expect(result.notified).toBeUndefined();
  });

  it("falls through to Grok Bot when Chrome and HyperCrawl are both stuck, and texts Shawn", async () => {
    const calls: string[] = [];
    const texts: string[] = [];
    const result = await runBrowsingFallback(request, {
      chrome: async () => {
        calls.push("chrome");
        return { ok: false, error: missingHost };
      },
      hypercrawl: async () => {
        calls.push("hypercrawl");
        return { ok: false, stuck: "missing-tool" };
      },
      grokbot: async () => {
        calls.push("grokbot");
        return {
          ok: true,
          url: "https://example.com",
          title: "Example",
          markdown: "Hello from Grok Bot",
          summary: "Opened the page.",
        };
      },
      notify: async (text) => {
        calls.push("notify");
        texts.push(text);
      },
      history: new FailureHistory(),
      now: () => 1_000,
    });
    expect(calls).toEqual(["chrome", "hypercrawl", "notify", "grokbot"]);
    expect(result.ok).toBe(true);
    expect(result.via).toBe("grokbot");
    expect(result.steps).toEqual(["chrome", "hypercrawl", "grokbot"]);
    expect(result.stuckReasons).toEqual(["missing-tool", "missing-tool"]);
    expect(result.notified).toBe(true);
    expect(texts).toEqual([PLAIN_HANDOFF_TEXT]);
    expect(() => assertPlainStatusText(texts[0]!)).not.toThrow();
    expect(result.fallback?.note).toBe(fallbackNote("grokbot"));
    expect(result.fallback?.markdown).toBe("Hello from Grok Bot");
  });

  it("falls through after three repeated Chrome failures", async () => {
    const history = new FailureHistory();
    history.record(threadKey, 1_000);
    history.record(threadKey, 2_000);
    const calls: string[] = [];
    const result = await runBrowsingFallback(
      { ...request, operation: "click" },
      {
        chrome: async () => {
          calls.push("chrome");
          return { ok: false, error: clickFail };
        },
        hypercrawl: async () => {
          calls.push("hypercrawl");
          return { ok: false, stuck: "timeout" };
        },
        grokbot: async () => {
          calls.push("grokbot");
          return { ok: true, handedOff: true };
        },
        notify: async () => {
          calls.push("notify");
        },
        history,
        now: () => 3_000,
      },
    );
    expect(calls).toEqual(["chrome", "hypercrawl", "notify", "grokbot"]);
    expect(result.via).toBe("grokbot");
    expect(result.stuckReasons).toEqual(["repeated-failures", "timeout"]);
    expect(result.fallback?.handedOff).toBe(true);
    expect(result.fallback?.note).toContain("The result is not back yet.");
  });

  it("keeps the original Chrome error when Grok Bot is not configured", async () => {
    const result = await runBrowsingFallback(request, {
      chrome: async () => ({ ok: false, error: timeoutError }),
      hypercrawl: async () => ({ ok: false, stuck: "missing-tool" }),
      history: new FailureHistory(),
      now: () => 1_000,
    });
    expect(result.ok).toBe(false);
    expect(result.via).toBe("chrome");
    expect(result.steps).toEqual(["chrome", "hypercrawl"]);
    expect(result.grokBotConfigured).toBe(false);
    expect(result.error).toEqual(timeoutError);
    expect(result.notified).toBeUndefined();
  });

  it("treats a missing HyperCrawl client as a missing tool and continues the chain", async () => {
    const calls: string[] = [];
    await runBrowsingFallback(request, {
      chrome: async () => ({ ok: false, error: timeoutError }),
      grokbot: async () => {
        calls.push("grokbot");
        return { ok: true, summary: "ok" };
      },
      notify: async () => {
        calls.push("notify");
      },
      history: new FailureHistory(),
      now: () => 1_000,
    });
    expect(calls).toEqual(["notify", "grokbot"]);
  });
});

describe("plain handoff text and helpers", () => {
  it("is a short plain message with no IDs, links, or paths", () => {
    expect(() => assertPlainStatusText(PLAIN_HANDOFF_TEXT)).not.toThrow();
    expect(PLAIN_HANDOFF_TEXT).toContain("Grok Bot");
    expect(PLAIN_HANDOFF_TEXT).toContain("own browser");
    expect(PLAIN_HANDOFF_TEXT.toLowerCase()).not.toContain("http");
    expect(PLAIN_HANDOFF_TEXT).not.toMatch(/SCR-\d+/);
  });

  it("rejects texts that leak IDs, links, or paths", () => {
    expect(() => assertPlainStatusText("See https://example.com")).toThrow();
    expect(() => assertPlainStatusText("Ticket SCR-40 is blocked")).toThrow();
    expect(() => assertPlainStatusText("Look in /Users/screddy/secret")).toThrow();
  });

  it("extracts http(s) URLs from tool input and builds a goal", () => {
    expect(urlFromInput({ url: "https://example.com/path" })).toBe("https://example.com/path");
    expect(urlFromInput({ target: { kind: "environment-port", port: 3000 } })).toBeUndefined();
    expect(goalFromRequest("navigate", {}, "https://example.com")).toContain("https://example.com");
  });

  it("only runs the chain for navigation and page actions", () => {
    expect(isFallbackOperation("navigate")).toBe(true);
    expect(isFallbackOperation("open")).toBe(true);
    expect(isFallbackOperation("click")).toBe(true);
    expect(isFallbackOperation("status")).toBe(false);
    expect(isFallbackOperation("resize")).toBe(false);
    expect(isFallbackOperation("recordingStart")).toBe(false);
  });

  it("names the Grok Bot handoff kind used in the webhook payload", () => {
    expect(GROK_BOT_HANDOFF_KIND).toBe("ide-browse-fallback");
  });
});
