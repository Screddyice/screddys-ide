import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildInsightsPrompt,
  meteredProviderRefusal,
  parseInsights,
} from "./MissionControlInsights.ts";

describe("buildInsightsPrompt", () => {
  it("lists every item with its source and time, and says to use only those facts", () => {
    const prompt = buildInsightsPrompt(
      {
        items: [
          {
            source: "email",
            title: "Contract from Ian",
            detail: "needs a reply",
            at: "2026-12-07T10:15:00Z",
          },
          { source: "linear", title: "ENG-12 login bug", detail: "", at: "2026-12-06T09:00:00Z" },
        ],
      },
      "2026-12-07",
    );
    expect(prompt).toContain("Today is 2026-12-07.");
    expect(prompt).toContain("- [email] 2026-12-07T10:15 Contract from Ian (needs a reply)");
    expect(prompt).toContain("- [linear] 2026-12-06T09:00 ENG-12 login bug");
    expect(prompt).toContain("Use only facts in the list.");
  });
});

describe("parseInsights", () => {
  it("keeps one insight per line, without list markers, duplicates or blanks", () => {
    expect(
      parseInsights(
        "- 3 emails wait on you\n\n2. Ian is in two threads\n- 3 emails wait on you\n• ENG-12 is stale",
      ),
    ).toEqual(["3 emails wait on you", "Ian is in two threads", "ENG-12 is stale"]);
  });

  it("caps the count at five and each line at 140 characters", () => {
    const reply = Array.from({ length: 8 }, (_, i) => `insight ${i} ${"x".repeat(200)}`).join("\n");
    const insights = parseInsights(reply);
    expect(insights).toHaveLength(5);
    expect(insights.every((line) => line.length <= 140)).toBe(true);
  });

  it("returns nothing for an empty reply", () => {
    expect(parseInsights("  \n")).toEqual([]);
  });
});

describe("meteredProviderRefusal", () => {
  const now = Date.parse("2026-12-07T12:00:00.000Z");
  const provider = (overrides: Partial<ServerProvider>): ServerProvider => ({
    instanceId: ProviderInstanceId.make("claude"),
    driver: ProviderDriverKind.make("claudeAgent"),
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated", type: "max" },
    checkedAt: "2026-12-07T11:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  });

  it("runs only on a healthy subscription sign-in", () => {
    expect(meteredProviderRefusal(provider({}), now, "claude-sonnet-5-5")).toBeNull();
    expect(
      meteredProviderRefusal(
        provider({ auth: { status: "authenticated", type: "chatgpt" } }),
        now,
        "gpt",
      ),
    ).toBeNull();
  });

  it.each([
    ["Claude API key", { auth: { status: "authenticated", type: "apiKey" } }, /API key/],
    ["xAI API key", { auth: { status: "authenticated", type: "api_key" } }, /API key/],
    ["Cursor API key", { auth: { status: "authenticated", type: "api-key" } }, /API key/],
    ["no reported sign-in type", { auth: { status: "authenticated" } }, /subscription/],
    ["signed out", { auth: { status: "unauthenticated", type: "max" } }, /not signed in/],
    ["errored", { status: "error" }, /not signed in/],
    ["not installed", { installed: false }, /not set up/],
    [
      "out of usage",
      {
        usageLimits: {
          checkedAt: "2026-12-07T11:00:00.000Z",
          windows: [
            {
              id: "five_hour",
              kind: "session",
              label: "Session",
              usedPercent: 100,
              windowDurationMins: 300,
              resetsAt: "2026-12-07T14:00:00.000Z",
            },
          ],
        },
      },
      /out of usage/,
    ],
  ] as const)("refuses %s", (_name, overrides, reason) => {
    expect(
      meteredProviderRefusal(provider(overrides as Partial<ServerProvider>), now, "m"),
    ).toMatch(reason);
  });

  it("refuses when the provider is missing", () => {
    expect(meteredProviderRefusal(undefined, now, "m")).toMatch(/not set up/);
  });
});
