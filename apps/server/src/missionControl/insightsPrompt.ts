import type { MissionControlInsightsInput } from "@t3tools/contracts";

const MAX_INSIGHTS = 5;
const MAX_INSIGHT_LENGTH = 140;

/** Asks for short, factual lines that connect what the user's connections show. */
export function buildInsightsPrompt(input: MissionControlInsightsInput, today: string): string {
  const rows = input.items.map(
    (item) =>
      `- [${item.source}] ${item.at.slice(0, 16)} ${item.title}${item.detail ? ` (${item.detail})` : ""}`,
  );
  return [
    `Today is ${today}. Below is what the user's connected apps show right now.`,
    `Write up to ${MAX_INSIGHTS} short insights that would help them decide what to do next:`,
    "patterns across sources, things waiting on them, things going stale, clusters by person or project.",
    "Use only facts in the list. Do not invent names, numbers or dates. Each insight is one plain sentence under 20 words.",
    "Reply with only the insights, one per line, no numbering, no bullets. Reply with nothing if nothing stands out.",
    "",
    ...rows,
  ].join("\n");
}

/** One insight per non-empty line, list markers stripped, capped in count and length. */
export function parseInsights(reply: string): string[] {
  const seen = new Set<string>();
  const insights: string[] = [];
  for (const raw of reply.split("\n")) {
    const line = raw
      .replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "")
      .trim()
      .slice(0, MAX_INSIGHT_LENGTH);
    if (!line || seen.has(line)) continue;
    seen.add(line);
    insights.push(line);
    if (insights.length === MAX_INSIGHTS) break;
  }
  return insights;
}
