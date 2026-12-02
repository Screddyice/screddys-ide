import type { ContextGraph, ContextLink, ContextNode } from "./MissionControlContextGraph.logic";

const MAX_TOPICS = 10;
const MAX_ENTRIES = 12;

export interface ContextTopic {
  readonly index: number;
  readonly label: string;
  readonly kind: string;
  /** How many other things it connects to. */
  readonly connections: number;
}

export interface ContextTopicDetail {
  readonly topic: ContextTopic;
  /** "12 threads · 3 projects", the kinds of thing it connects to. */
  readonly summary: string;
  /** Its threads, priorities and runs, linked ones first. */
  readonly entries: ReadonlyArray<{
    readonly label: string;
    readonly kind: string;
    readonly link: ContextLink | null;
  }>;
  /** The topics, agents, sources or machines it connects to. */
  readonly related: readonly string[];
  /** The projects it belongs to, directly or through its threads. */
  readonly projects: readonly string[];
  /** Where Open goes: the thread, or a priority's source page. */
  readonly link: ContextLink | null;
}

/** What a node connects to, leaving out you and the group hubs, which every topic shares. */
function neighbours(graph: ContextGraph, index: number): number[] {
  return graph.edges
    .flatMap(([a, b]) => (a === index ? [b] : b === index ? [a] : []))
    .filter((other) => (graph.nodes[other]?.tier ?? 0) >= 2);
}

const TOPIC_ORDER = ["Topic", "Agent", "Source", "Machine"];

/** The map's topics, then its agents, sources and machines, most connected first. */
export function contextTopics(graph: ContextGraph): ContextTopic[] {
  return graph.nodes
    .flatMap((node, index) =>
      node.tier === 2 && TOPIC_ORDER.includes(node.kind)
        ? [
            {
              index,
              label: node.label,
              kind: node.kind,
              connections: neighbours(graph, index).length,
            },
          ]
        : [],
    )
    .toSorted(
      (a, b) =>
        TOPIC_ORDER.indexOf(a.kind) - TOPIC_ORDER.indexOf(b.kind) ||
        b.connections - a.connections ||
        a.label.localeCompare(b.label),
    )
    .slice(0, MAX_TOPICS);
}

function plural(count: number, kind: string) {
  const word = kind.toLowerCase();
  return `${count} ${count === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;
}

/** What one point connects to, for its card: any topic, group, project, thread or priority. */
export function contextTopicDetail(graph: ContextGraph, index: number): ContextTopicDetail | null {
  const node = graph.nodes[index];
  if (!node || node.tier === 0) return null;
  const around = neighbours(graph, index).flatMap((other) => {
    const neighbour = graph.nodes[other];
    return neighbour ? [neighbour] : [];
  });
  const counts = new Map<string, number>();
  for (const neighbour of around) counts.set(neighbour.kind, (counts.get(neighbour.kind) ?? 0) + 1);
  const entries = around
    .filter((neighbour) => neighbour.tier === 3)
    .toSorted((a, b) => Number(b.link !== undefined) - Number(a.link !== undefined))
    .slice(0, MAX_ENTRIES)
    .map((neighbour) => ({
      label: neighbour.label,
      kind: neighbour.kind,
      link: neighbour.link ?? null,
    }));
  return {
    topic: { index, label: node.label, kind: node.kind, connections: around.length },
    summary: [...counts].map(([kind, count]) => plural(count, kind)).join(" · "),
    entries,
    related: around
      .filter((neighbour) => neighbour.tier === 2 && neighbour.kind !== "Project")
      .map((neighbour) => neighbour.label),
    projects: projectsOf(graph, index),
    link: node.link ?? null,
  };
}

/** The turn that brings a node to the front and centre of the sphere. */
export function facingView(node: Pick<ContextNode, "x" | "y" | "z">) {
  const yaw = Math.atan2(node.x, node.z);
  const depth = node.x * Math.sin(yaw) + node.z * Math.cos(yaw);
  return { yaw, pitch: Math.atan2(node.y, depth) };
}

/** Projects a point belongs to: its own, or those of the threads it connects to. */
function projectsOf(graph: ContextGraph, index: number): string[] {
  const names = new Set<string>();
  const visit = (node: number, depth: number) => {
    for (const other of neighbours(graph, node)) {
      const neighbour = graph.nodes[other];
      if (neighbour?.kind === "Project") names.add(neighbour.label);
      else if (depth === 0 && neighbour?.tier === 3) visit(other, 1);
    }
  };
  if (graph.nodes[index]?.kind !== "Project") visit(index, 0);
  return [...names].toSorted();
}
