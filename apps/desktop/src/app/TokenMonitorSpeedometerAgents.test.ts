// @effect-diagnostics nodeBuiltinImport:off -- Reads plugin fixtures from disk in a plain test.
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

interface AgentGroup {
  readonly mark: string;
  readonly name: string;
  readonly count: number;
  readonly models: ReadonlyArray<string>;
}
interface AgentSummary {
  readonly count: number;
  readonly groups: ReadonlyArray<AgentGroup>;
  readonly label: string;
}

// The speedometer ships as plain ES modules inside Token Monitor; load it by URL so the
// plug-in stays outside this package's TypeScript project.
const speedometer = NodeURL.pathToFileURL(
  NodePath.resolve(
    import.meta.dirname,
    "../../../../integrations/token-monitor-speedometer/speedometer.mjs",
  ),
).href;
const load = async () =>
  (await import(/* @vite-ignore */ speedometer)) as {
    agentGroups: (rate: unknown) => AgentSummary | null;
  };

describe("Token Speedometer active agents", () => {
  it("groups the live-rate row's working sessions by tool, busiest first", async () => {
    const { agentGroups } = await load();
    const summary = agentGroups({
      activeAgents: 5,
      agents: [
        { client: "claude", model: "claude-opus-5-5", grokBot: false },
        { client: "codex", model: "gpt-6", grokBot: false },
        { client: "claude", model: "claude-fable-5-2", grokBot: false },
        { client: "claude", model: "claude-opus-5-5", grokBot: false },
        { client: "cursor", model: "grok-bot-4", grokBot: true },
      ],
    });
    expect(summary?.label).toBe("5 agents");
    expect(summary?.groups).toEqual([
      {
        mark: "claude",
        name: "Claude Code",
        count: 3,
        models: ["claude-opus-5-5", "claude-fable-5-2"],
      },
      { mark: "codex", name: "Codex", count: 1, models: ["gpt-6"] },
      { mark: "grok", name: "Grok Bot", count: 1, models: ["grok-bot-4"] },
    ]);
  });

  it("uses the generic mark for tools Token Monitor has no logo rule for", async () => {
    const { agentGroups } = await load();
    expect(
      agentGroups({ activeAgents: 1, agents: [{ client: "Unheard", model: null }] })?.groups,
    ).toEqual([{ mark: "thirdparty", name: "unheard", count: 1, models: [] }]);
  });

  it("reports zero agents, and nothing at all from a Token Monitor without the count", async () => {
    const { agentGroups } = await load();
    expect(agentGroups({ activeAgents: 0, agents: [] })).toEqual({
      count: 0,
      groups: [],
      label: "0 agents",
    });
    expect(agentGroups({ activeAgents: 1, agents: [] })?.label).toBe("1 agent");
    expect(agentGroups({ state: "live", speed: 12 })).toBeNull();
    expect(agentGroups(null)).toBeNull();
  });
});
