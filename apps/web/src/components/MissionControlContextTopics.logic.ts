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
  /** The projects, agents, sources or machines it connects to. */
  readonly related: readonly string[];
}

/** What a node connects to, leaving out you and the group hubs, which every topic shares. */
function neighbours(graph: ContextGraph, index: number): number[] {
  return graph.edges
    .flatMap(([a, b]) => (a === index ? [b] : b === index ? [a] : []))
    .filter((other) => (graph.nodes[other]?.tier ?? 0) >= 2);
}

/** The projects, agents, sources and machines on the map, most connected first. */
export function contextTopics(graph: ContextGraph): ContextTopic[] {
  return graph.nodes
    .flatMap((node, index) =>
      node.tier === 2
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
    .toSorted((a, b) => b.connections - a.connections || a.label.localeCompare(b.label))
    .slice(0, MAX_TOPICS);
}

function plural(count: number, kind: string) {
  const word = kind.toLowerCase();
  return `${count} ${count === 1 ? word : word.endsWith("y") ? `${word.slice(0, -1)}ies` : `${word}s`}`;
}

/** What one topic connects to, for its card. */
export function contextTopicDetail(graph: ContextGraph, index: number): ContextTopicDetail | null {
  const node = graph.nodes[index];
  if (!node || node.tier !== 2) return null;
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
    related: around.filter((neighbour) => neighbour.tier === 2).map((neighbour) => neighbour.label),
  };
}

/** The turn that brings a node to the front and centre of the sphere. */
export function facingView(node: Pick<ContextNode, "x" | "y" | "z">) {
  const yaw = Math.atan2(node.x, node.z);
  const depth = node.x * Math.sin(yaw) + node.z * Math.cos(yaw);
  return { yaw, pitch: Math.atan2(node.y, depth) };
}
