import type {
  SwarmAgent,
  SwarmLiveRate,
  SwarmModelFamily,
  SwarmSnapshot,
  SwarmSource,
} from "@t3tools/contracts";

/** Which maker's mark an agent shows, from its model name first and its harness second. */
export function swarmModelFamily(
  provider: string | null | undefined,
  model: string | null | undefined,
): SwarmModelFamily {
  const name = (model ?? "").toLowerCase();
  if (name.includes("devin")) return "devin";
  if (/claude|opus|sonnet|haiku|fable/u.test(name)) return "claude";
  if (name.includes("gemini")) return "gemini";
  if (name.includes("grok")) return "grok";
  if (/composer|cursor/u.test(name)) return "cursor";
  if (/gpt|codex|(^|[^a-z])o\d/u.test(name)) return "openai";
  switch (provider) {
    case "claude":
    case "claudeAgent":
      return "claude";
    case "codex":
      return "openai";
    case "cursor":
      return "cursor";
    case "grok":
      return "grok";
    case "devin":
      return "devin";
    case "antigravity":
      return "gemini";
    default:
      return "other";
  }
}

export const SWARM_FAMILY_LABELS: Readonly<Record<SwarmModelFamily, string>> = {
  claude: "Claude",
  openai: "OpenAI",
  cursor: "Cursor",
  grok: "Grok",
  gemini: "Gemini",
  devin: "Devin",
  other: "Other",
};

const HARNESS_LABELS: Readonly<Record<string, string>> = {
  claude: "Claude Code",
  claudeAgent: "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  grok: "Grok Build",
  opencode: "OpenCode",
  antigravity: "Antigravity",
  pi: "Pi",
  muse: "Muse",
  kiro: "Kiro",
};

const swarmHarnessLabel = (provider: string): string => HARNESS_LABELS[provider] ?? provider;

/** One of this IDE's threads with a run in progress. */
export interface SwarmThreadInput {
  readonly key: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  /** The provider driver, such as `codex` or `claudeAgent`. */
  readonly provider: string;
  readonly model: string | null;
  /** The provider's own session id, which Agent Sync reports as its session id. */
  readonly providerThreadId: string | null;
  readonly isSubagent: boolean;
  readonly startedAt: string | null;
}

export interface SwarmViewAgent {
  readonly key: string;
  readonly label: string;
  readonly harness: string;
  readonly family: SwarmModelFamily;
  readonly model: string | null;
  /** `thread` runs in this IDE; `session` and `subagent` run outside it. */
  readonly origin: "thread" | "session";
  readonly isSubagent: boolean;
  /** Its turn just ended; it still adds its last reply's tokens to the rate but is not running. */
  readonly finishing: boolean;
  readonly startedAt: string | null;
  readonly outputTokensPerSecond: number | null;
  readonly burnTokensPerSecond: number | null;
  readonly sessionTokens: number | null;
  readonly thread: { readonly environmentId: string; readonly threadId: string } | null;
}

export interface SwarmModelGroup {
  readonly family: SwarmModelFamily;
  readonly model: string | null;
  readonly count: number;
}

export interface SwarmView {
  readonly agents: readonly SwarmViewAgent[];
  readonly running: number;
  readonly subagents: number;
  readonly groups: readonly SwarmModelGroup[];
  /**
   * Output tok/s. Token Monitor's live rate when it has written a snapshot;
   * otherwise the per-agent sum. Null when that source has no measurement.
   */
  readonly outputTokensPerSecond: number | null;
  readonly burnTokensPerSecond: number | null;
  /** `sampling` is waiting for Token Monitor's first sample, which is not zero. */
  readonly rateStatus: "measured" | "sampling" | "unavailable";
  readonly rateSource: "tokenMonitor" | "transcripts";
  readonly sessionTokens: number | null;
  /** Agents whose token counts can be read. */
  readonly measuredAgents: number;
  readonly windowMs: number | null;
  readonly unavailableSources: readonly SwarmSource[];
  /** The server answered; false means only this IDE's threads are known. */
  readonly serverReported: boolean;
}

const projectName = (cwd: string | null) =>
  cwd
    ?.split(/[/\\]/u)
    .filter((part) => part.length > 0)
    .at(-1) ?? null;

function sessionLabel(agent: SwarmAgent): string {
  const project = projectName(agent.cwd);
  if (agent.kind === "subagent") return project ? `Subagent · ${project}` : "Subagent";
  return project ?? swarmHarnessLabel(agent.provider);
}

const sumOrNull = (values: readonly (number | null)[]): number | null => {
  const present = values.filter((value): value is number => value !== null);
  return present.length === 0 ? null : present.reduce((total, value) => total + value, 0);
};

/**
 * This IDE's running threads joined with the agents the server sees elsewhere. A thread whose
 * provider session is also an Agent Sync session is one agent, carrying that session's tokens.
 */
export function buildSwarmView(
  snapshot: SwarmSnapshot | null,
  threads: readonly SwarmThreadInput[],
): SwarmView {
  const serverAgents = snapshot?.agents ?? [];
  const bySession = new Map(serverAgents.map((agent) => [agent.sessionId, agent]));
  const claimed = new Set<string>();
  const agents: SwarmViewAgent[] = [];
  for (const thread of threads) {
    const session =
      thread.providerThreadId === null ? undefined : bySession.get(thread.providerThreadId);
    if (session) claimed.add(session.key);
    const model = thread.model ?? session?.model ?? null;
    agents.push({
      key: `thread:${thread.key}`,
      label: thread.title.trim() || "Untitled thread",
      harness: swarmHarnessLabel(thread.provider),
      family: swarmModelFamily(thread.provider, model),
      model,
      origin: "thread",
      isSubagent: thread.isSubagent,
      finishing: false,
      startedAt: thread.startedAt ?? session?.startedAt ?? null,
      outputTokensPerSecond: session?.outputTokensPerSecond ?? null,
      burnTokensPerSecond: session?.burnTokensPerSecond ?? null,
      sessionTokens: session?.sessionTokens ?? null,
      thread: { environmentId: thread.environmentId, threadId: thread.threadId },
    });
  }
  for (const agent of serverAgents) {
    if (claimed.has(agent.key)) continue;
    agents.push({
      key: `session:${agent.key}`,
      label: sessionLabel(agent),
      harness: swarmHarnessLabel(agent.provider),
      family: swarmModelFamily(agent.provider, agent.model),
      model: agent.model,
      origin: "session",
      isSubagent: agent.kind === "subagent",
      finishing: agent.state === "finishing",
      startedAt: agent.startedAt,
      outputTokensPerSecond: agent.outputTokensPerSecond,
      burnTokensPerSecond: agent.burnTokensPerSecond,
      sessionTokens: agent.sessionTokens,
      thread: null,
    });
  }
  // Running before just-finished, fastest burners first, then the newest.
  agents.sort(
    (a, b) =>
      Number(a.finishing) - Number(b.finishing) ||
      (b.outputTokensPerSecond ?? -1) - (a.outputTokensPerSecond ?? -1) ||
      (b.startedAt ?? "").localeCompare(a.startedAt ?? ""),
  );

  const groups = new Map<
    string,
    { family: SwarmModelFamily; model: string | null; count: number }
  >();
  // Finished agents still add their last reply to the rates, but they are not running.
  const running = agents.filter((agent) => !agent.finishing);
  for (const agent of running) {
    const id = `${agent.family}\0${agent.model ?? ""}`;
    const group = groups.get(id);
    if (group) group.count++;
    else groups.set(id, { family: agent.family, model: agent.model, count: 1 });
  }

  const headline = headlineRate(snapshot?.liveRate ?? null);

  return {
    agents,
    running: running.length,
    subagents: running.filter((agent) => agent.isSubagent).length,
    groups: [...groups.values()].sort(
      (a, b) => b.count - a.count || (a.model ?? "").localeCompare(b.model ?? ""),
    ),
    outputTokensPerSecond: headline.outputTokensPerSecond,
    burnTokensPerSecond: headline.burnTokensPerSecond,
    rateStatus: headline.rateStatus,
    rateSource: headline.rateSource,
    sessionTokens: sumOrNull(running.map((agent) => agent.sessionTokens)),
    measuredAgents: running.filter((agent) => agent.outputTokensPerSecond !== null).length,
    windowMs: snapshot?.windowMs ?? null,
    unavailableSources: snapshot?.sources.filter((source) => source.status === "unavailable") ?? [],
    serverReported: snapshot !== null,
  };
}

function headlineRate(liveRate: SwarmLiveRate | null): {
  readonly outputTokensPerSecond: number | null;
  readonly burnTokensPerSecond: number | null;
  readonly rateStatus: SwarmView["rateStatus"];
  readonly rateSource: SwarmView["rateSource"];
} {
  // The sidebar total is Token Monitor's active throughput, the same reading as
  // the menu bar. Per-agent transcript rates stay on each row and are not summed here.
  if (liveRate === null) {
    return {
      outputTokensPerSecond: null,
      burnTokensPerSecond: null,
      rateStatus: "unavailable",
      rateSource: "tokenMonitor",
    };
  }
  if (
    liveRate.status === "measured" &&
    liveRate.tokensPerSecond !== null &&
    liveRate.tokensPerSecond >= 0
  ) {
    return {
      outputTokensPerSecond: liveRate.tokensPerSecond,
      burnTokensPerSecond: liveRate.burnTokensPerSecond,
      rateStatus: "measured",
      rateSource: "tokenMonitor",
    };
  }
  if (liveRate.status === "sampling") {
    return {
      outputTokensPerSecond: null,
      burnTokensPerSecond: null,
      rateStatus: "sampling",
      rateSource: "tokenMonitor",
    };
  }
  return {
    outputTokensPerSecond: null,
    burnTokensPerSecond: null,
    rateStatus: "unavailable",
    rateSource: "tokenMonitor",
  };
}

const METER_CEILING_TOKENS_PER_SECOND = 2_000;

/** 0–1 fill for the burn meter: logarithmic, so 20 tok/s shows and 2,000 tok/s fills it. */
export function swarmBurnLevel(outputTokensPerSecond: number | null): number {
  if (outputTokensPerSecond === null || !(outputTokensPerSecond > 0)) return 0;
  return Math.min(
    1,
    Math.log10(1 + outputTokensPerSecond) / Math.log10(1 + METER_CEILING_TOKENS_PER_SECOND),
  );
}

/** "312 tok/s", "1.2k tok/s"; one decimal under 10. A measured zero is "0 tok/s". */
export function formatTokensPerSecond(rate: number | null): string {
  if (rate === null) return "n/a";
  if (rate === 0) return "0 tok/s";
  if (rate >= 1_000_000) return `${(rate / 1_000_000).toFixed(1)}M tok/s`;
  if (rate >= 1_000) return `${(rate / 1_000).toFixed(1)}k tok/s`;
  if (rate >= 10) return `${Math.round(rate)} tok/s`;
  return `${rate.toFixed(1)} tok/s`;
}

/**
 * One agent's row. Token counts arrive when a reply ends, so a running agent that is thinking or
 * waiting on a tool has no current rate. That is "Working", not a speed of zero.
 */
export function formatAgentRate(
  agent: Pick<SwarmViewAgent, "finishing" | "outputTokensPerSecond" | "sessionTokens">,
): string {
  const rate = agent.outputTokensPerSecond;
  if (!agent.finishing && !rate && agent.sessionTokens !== null) return "Working";
  return formatTokensPerSecond(rate);
}

/**
 * The one active-throughput string. The menu bar title and the Agent Swarm
 * sidebar both render this, so a snapshot cannot produce two different rates.
 */
export function activeThroughputLabel(
  status: "measured" | "sampling" | "unavailable",
  tokensPerSecond: number | null,
): string {
  if (status === "sampling") return "Sampling";
  if (status === "measured" && tokensPerSecond !== null && tokensPerSecond >= 0) {
    return formatTokensPerSecond(tokensPerSecond);
  }
  return "n/a";
}

/** The swarm's one rate: the same string as the menu bar title. */
export function formatSwarmRate(status: SwarmView["rateStatus"], rate: number | null): string {
  return activeThroughputLabel(status, rate);
}
