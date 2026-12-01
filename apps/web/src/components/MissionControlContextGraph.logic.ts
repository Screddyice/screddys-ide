import { seeded } from "./voice/jarvisCoreGeometry";

type SourcedRecord = { readonly id: string; readonly title: string; readonly source: string };

/** Where a node leads: a Screddy thread to open, or the source page of a priority. */
export type ContextLink =
  | { readonly kind: "thread"; readonly environmentId: string; readonly threadId: string }
  | { readonly kind: "url"; readonly url: string };

export interface ContextGraphInput {
  readonly projects: ReadonlyArray<{
    readonly key: string;
    readonly title: string;
    readonly environmentId: string;
  }>;
  /** Newest first. */
  readonly threads: ReadonlyArray<{
    readonly key: string;
    readonly title: string;
    readonly projectKey: string | null;
    readonly provider: string;
    readonly environmentId: string;
    readonly threadId: string;
  }>;
  readonly items: ReadonlyArray<SourcedRecord & { readonly url: string | null }>;
  /** Agents running outside Screddy. */
  readonly agents: readonly SourcedRecord[];
  readonly environments: ReadonlyArray<{ readonly id: string; readonly label: string }>;
}

/** 0 is you in the middle, 1 a group, 2 a project, agent, source or machine, 3 a single record. */
export type ContextTier = 0 | 1 | 2 | 3;

export interface ContextNode {
  readonly id: string;
  readonly label: string;
  /** What the node is, shown on hover: "Project", "Thread", "Slack priority" and so on. */
  readonly kind: string;
  readonly tier: ContextTier;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly link?: ContextLink;
}

export interface ContextGraph {
  readonly nodes: readonly ContextNode[];
  /** Index pairs, each once, smaller index first. */
  readonly edges: ReadonlyArray<readonly [number, number]>;
  readonly summary: string;
}

export const CONTEXT_LIMITS = { projects: 24, threads: 60, items: 40, agents: 20 } as const;
const MAX_MACHINES = 8;

const RADIUS = [0, 0.4, 0.72, 0.95] as const;
const SPREAD = [0, 0, 1.6, 0.9] as const;

const sourceLabels: Record<string, string> = {
  nebos: "NEBOS",
  srcos: "SRCOS",
  context: "Team context",
};

// The four groups sit at the corners of a tetrahedron, as far apart as four points can be.
type Vector = readonly [number, number, number];

function normalise([x, y, z]: Vector): Vector {
  const length = Math.hypot(x, y, z) || 1;
  return [x / length, y / length, z / length];
}

const groups = {
  projects: { label: "Projects", direction: normalise([1, 1, 1]) },
  agents: { label: "Agents", direction: normalise([1, -1, -1]) },
  priorities: { label: "Priorities", direction: normalise([-1, 1, -1]) },
  machines: { label: "Machines", direction: normalise([-1, -1, 1]) },
};

function plural(count: number, word: string) {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}

/**
 * Everything Mission Control knows about you as one connected network: you in the middle, then
 * your projects, agents, priority sources and machines, then each thread, agent run and priority.
 * A thread joins both its project and the agent running it, and a project joins its machine, so
 * the groups knit together instead of sitting apart.
 */
export function buildContextGraph(input: ContextGraphInput, seed = 11): ContextGraph {
  const random = seeded(seed);
  const nodes: ContextNode[] = [];
  const directions: Vector[] = [];
  const index = new Map<string, number>();
  const edgeKeys = new Set<string>();
  const edges: Array<readonly [number, number]> = [];

  const link = (a: number, b: number) => {
    if (a === b) return;
    const pair = a < b ? ([a, b] as const) : ([b, a] as const);
    const key = `${pair[0]}-${pair[1]}`;
    if (edgeKeys.has(key)) return;
    edgeKeys.add(key);
    edges.push(pair);
  };

  const add = (
    id: string,
    label: string,
    kind: string,
    tier: ContextTier,
    parent: number | null,
    towards?: Vector,
    target?: ContextLink,
  ) => {
    const existing = index.get(id);
    if (existing !== undefined) {
      if (parent !== null) link(existing, parent);
      return existing;
    }
    const base = towards ?? (parent === null ? ([0, 0, 0] as const) : directions[parent]!);
    const jitter = (value: number) => value + (random() - 0.5) * SPREAD[tier];
    const direction = normalise([jitter(base[0]), jitter(base[1]), jitter(base[2])]);
    const radius = RADIUS[tier] * (0.93 + random() * 0.07);
    const [x, y, z] = [direction[0] * radius, direction[1] * radius, direction[2] * radius];
    const position = nodes.length;
    nodes.push({ id, label, kind, tier, x, y, z, ...(target ? { link: target } : {}) });
    directions.push(direction);
    index.set(id, position);
    if (parent !== null) link(position, parent);
    return position;
  };

  const you = add("you", "You", "You", 0, null);
  const group = (name: keyof typeof groups) =>
    add(`group:${name}`, groups[name].label, "Group", 1, you, groups[name].direction);

  const projects = input.projects.slice(0, CONTEXT_LIMITS.projects);
  const threads = input.threads.slice(0, CONTEXT_LIMITS.threads);
  const items = input.items.slice(0, CONTEXT_LIMITS.items);
  const agents = input.agents.slice(0, CONTEXT_LIMITS.agents);

  const environmentNodes = new Map<string, number>();
  if (input.environments.length > 0) {
    const machines = group("machines");
    for (const environment of input.environments.slice(0, MAX_MACHINES)) {
      environmentNodes.set(
        environment.id,
        add(`env:${environment.id}`, environment.label, "Machine", 2, machines),
      );
    }
  }

  const projectNodes = new Map<string, number>();
  if (projects.length > 0) {
    const projectGroup = group("projects");
    for (const project of projects) {
      const node = add(`project:${project.key}`, project.title, "Project", 2, projectGroup);
      projectNodes.set(project.key, node);
      const machine = environmentNodes.get(project.environmentId);
      if (machine !== undefined) link(node, machine);
    }
  }

  if (threads.length > 0 || agents.length > 0) {
    const agentGroup = group("agents");
    const agentNode = (name: string) => add(`agent:${name}`, name, "Agent", 2, agentGroup);
    for (const thread of threads) {
      const runner = agentNode(thread.provider);
      const project = thread.projectKey ? projectNodes.get(thread.projectKey) : undefined;
      const node = add(
        `thread:${thread.key}`,
        thread.title,
        "Thread",
        3,
        project ?? runner,
        undefined,
        {
          kind: "thread",
          environmentId: thread.environmentId,
          threadId: thread.threadId,
        },
      );
      link(node, runner);
    }
    for (const agent of agents) {
      add(`run:${agent.id}`, agent.title, `${agent.source} run`, 3, agentNode(agent.source));
    }
  }

  if (items.length > 0) {
    const priorities = group("priorities");
    for (const item of items) {
      const label =
        sourceLabels[item.source] ?? item.source.charAt(0).toUpperCase() + item.source.slice(1);
      const source = add(`source:${item.source}`, label, "Source", 2, priorities);
      const target = item.url ? ({ kind: "url", url: item.url } as const) : undefined;
      add(`item:${item.id}`, item.title, `${label} priority`, 3, source, undefined, target);
    }
  }

  const sources = new Set(items.map((item) => item.source)).size;
  const summary = [
    plural(projects.length, "project"),
    plural(threads.length, "thread"),
    plural(agents.length, "outside run"),
    plural(items.length, "priority"),
    plural(sources, "source"),
  ]
    .filter((part) => !part.startsWith("0 "))
    .join(" · ")
    .replace("prioritys", "priorities");

  return { nodes, edges, summary: summary || "Connecting your context…" };
}
