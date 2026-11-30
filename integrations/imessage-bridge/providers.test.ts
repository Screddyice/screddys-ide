import { describe, expect, it } from "vitest";

import { plainRunFailure, replyFromRun, threadArgs } from "./core.mjs";
import {
  allProvidersFailedText,
  failedProviderKey,
  fallbackChain,
  fallbackNote,
  isProviderSessionFailure,
  parseProviderSwitch,
  switchedText,
} from "./providers.mjs";

const GROK_FAILURE =
  "Failed to open grok provider session provider-instance:grok:thread:mcp%3Afc616ed5-89b5-4670-bcbf-5bed0b0d50c0:5ebe908b-f86f-4a6c-9593-0ba6369c4955.";

const ran = (result: object | null, code = 1) => ({
  code,
  stdout: result === null ? "" : `${JSON.stringify(result)}\n`,
  stderr: "",
});

describe("parseProviderSwitch", () => {
  it("reads a switch request", () => {
    expect(parseProviderSwitch("Use Claude")).toEqual({ provider: "claude", rest: "" });
    expect(parseProviderSwitch("use claude.")).toEqual({ provider: "claude", rest: "" });
    expect(parseProviderSwitch("Switch to Cursor please")).toEqual({
      provider: "cursor",
      rest: "",
    });
    expect(parseProviderSwitch("switch back to grok")).toEqual({ provider: "grok", rest: "" });
    expect(parseProviderSwitch("try anthropic")).toEqual({ provider: "claude", rest: "" });
    expect(parseProviderSwitch("use claude to fix the build")).toEqual({
      provider: "claude",
      rest: "to fix the build",
    });
  });

  it("ignores texts that only mention a provider", () => {
    expect(parseProviderSwitch("what is claude doing")).toBeUndefined();
    expect(parseProviderSwitch("use the claude thread")).toBeUndefined();
    expect(parseProviderSwitch("use my judgment")).toBeUndefined();
  });
});

describe("provider session failures", () => {
  const failed = { threadId: "t", runId: "r", status: "failed", reply: null, error: GROK_FAILURE };

  it("spots a provider that could not open a session", () => {
    expect(isProviderSessionFailure(ran(failed))).toBe(true);
    expect(failedProviderKey(ran(failed))).toBe("grok");
    expect(isProviderSessionFailure(ran({ ...failed, error: "Tests failed in apps/web" }))).toBe(
      false,
    );
    expect(isProviderSessionFailure(ran({ ...failed, status: "completed", error: null }, 0))).toBe(
      false,
    );
    expect(isProviderSessionFailure(ran(null))).toBe(false);
  });

  it("falls back to Claude, then Cursor", () => {
    expect(fallbackChain("grok")).toEqual(["claude", "cursor"]);
    expect(fallbackChain("claude")).toEqual(["cursor"]);
    expect(fallbackChain("cursor")).toEqual(["claude"]);
  });

  it("explains failures in plain words, without ids", () => {
    const { text } = replyFromRun(ran(failed));
    expect(text).not.toMatch(/mcp|provider-instance|[0-9a-f]{8}-/u);
    expect(text).toBe(
      "The assistant couldn't start its model just now, so that didn't run. Text me again, or say use Claude.",
    );
    expect(plainRunFailure("interrupted", null)).toMatch(/stopped before it finished/u);
    expect(
      plainRunFailure(
        "failed",
        "ProviderTurnStartError: build broke in run:thread:mcp%3Aabc:ordinal:3 for 5ebe908b-f86f-4a6c-9593-0ba6369c4955",
      ),
    ).toBe("That run didn't finish: build broke in for.");
    expect(plainRunFailure("failed", null)).toBe(
      "That run didn't finish. Open Screddy to see what happened.",
    );
    expect(fallbackNote("grok", "claude")).toBe(
      "Grok wasn't available, so Claude answered this one.",
    );
    expect(allProvidersFailedText(["grok", "claude", "cursor"])).toBe(
      "I couldn't reach Grok, Claude or Cursor just now, so nothing ran. Text me again in a minute and I'll retry.",
    );
    expect(switchedText("claude")).toBe(
      "Switched to Claude. I'll keep using it until you say otherwise.",
    );
  });
});

describe("threadArgs provider", () => {
  const config = { baseDir: "/b", defaultProject: "/p", projects: {} };
  it("starts a new chat on the chosen provider", () => {
    expect(
      threadArgs(config, {
        kind: "new",
        message: "hi",
        title: "Texting assistant",
        provider: "claudeAgent",
        model: "claude-opus-5-5",
      }),
    ).toEqual([
      "thread",
      "start",
      "/p",
      "--title",
      "Texting assistant",
      "--provider",
      "claudeAgent",
      "--model",
      "claude-opus-5-5",
      "-",
      "--wait",
      "--json",
      "--base-dir",
      "/b",
      "--log-level",
      "error",
    ]);
  });
});
