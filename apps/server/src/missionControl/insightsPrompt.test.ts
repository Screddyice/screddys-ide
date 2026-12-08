import { describe, expect, it } from "vite-plus/test";

import { buildInsightsPrompt, parseInsights } from "./insightsPrompt.ts";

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
