import { describe, expect, it } from "vite-plus/test";

import {
  buildContextGraph,
  contextBlurtModeStatus,
  CONTEXT_LIMITS,
  type ContextGraphInput,
  iconEdgeOffset,
  strandFade,
  stepHoverLevels,
} from "./MissionControlContextGraph.logic";

const input: ContextGraphInput = {
  environments: [{ id: "mac", label: "Shawn's Mac" }],
  projects: [
    { key: "p1", title: "screddys-ide", environmentId: "mac" },
    { key: "p2", title: "nebos-v2", environmentId: "mac" },
  ],
  threads: [
    {
      key: "t1",
      title: "Fix the orb",
      projectKey: "p1",
      provider: "Claude",
      environmentId: "mac",
      threadId: "t1",
    },
    {
      key: "t2",
      title: "Review PR",
      projectKey: "p2",
      provider: "Codex",
      environmentId: "mac",
      threadId: "t2",
    },
    {
      key: "t3",
      title: "Loose chat",
      projectKey: "gone",
      provider: "Claude",
      environmentId: "mac",
      threadId: "t3",
    },
  ],
  items: [
    { id: "i1", title: "Reply to Abe", source: "slack", url: "https://slack.test/i1" },
    { id: "i2", title: "Invoice due", source: "email", url: null },
    { id: "i3", title: "Ship ENG-12", source: "slack", url: null },
  ],
  agents: [{ id: "a1", title: "Grok sweep", source: "Grok" }],
};

function reachableFromYou(graph: ReturnType<typeof buildContextGraph>) {
  const seen = new Set([0]);
  const queue = [0];
  while (queue.length > 0) {
    const at = queue.shift()!;
    for (const [a, b] of graph.edges) {
      const next = a === at ? b : b === at ? a : null;
      if (next !== null && !seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return seen.size;
}

describe("buildContextGraph", () => {
  const graph = buildContextGraph(input);
  const byId = new Map(graph.nodes.map((node, index) => [node.id, index]));
  const linked = (a: string, b: string) => {
    const [x, y] = [byId.get(a)!, byId.get(b)!].toSorted((l, r) => l - r);
    return graph.edges.some(([p, q]) => p === x && q === y);
  };

  it("connects every record back to you, each node and edge once", () => {
    expect(graph.nodes[0]!.id).toBe("you");
    expect(new Set(graph.nodes.map((node) => node.id)).size).toBe(graph.nodes.length);
    const keys = graph.edges.map(([a, b]) => `${a}-${b}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(graph.edges.every(([a, b]) => a < b)).toBe(true);
    expect(reachableFromYou(graph)).toBe(graph.nodes.length);
  });

  it("knits groups together: threads join project and agent, projects join their machine", () => {
    expect(linked("thread:t1", "project:p1")).toBe(true);
    expect(linked("thread:t1", "agent:Claude")).toBe(true);
    expect(linked("project:p1", "env:mac")).toBe(true);
    // A thread whose project is gone still hangs off its agent.
    expect(linked("thread:t3", "agent:Claude")).toBe(true);
    expect(graph.nodes.filter((node) => node.id === "source:slack")).toHaveLength(1);
    expect(linked("item:i3", "source:slack")).toBe(true);
    expect(linked("run:a1", "agent:Grok")).toBe(true);
  });

  it("summarises what it shows and keeps nodes inside the sphere", () => {
    expect(graph.summary).toBe("2 projects · 3 threads · 1 outside run · 3 priorities · 2 sources");
    for (const node of graph.nodes) {
      expect(Math.hypot(node.x, node.y, node.z)).toBeLessThanOrEqual(1);
    }
    expect(buildContextGraph(input)).toEqual(graph);
  });

  it("caps each kind and shows only you when there is nothing yet", () => {
    const many = buildContextGraph({
      ...input,
      threads: Array.from({ length: 200 }, (_, n) => ({
        key: `t${n}`,
        title: `T${n}`,
        projectKey: null,
        provider: "Claude",
        environmentId: "mac",
        threadId: `t${n}`,
      })),
    });
    expect(many.nodes.filter((node) => node.tier === 3 && node.kind === "Thread")).toHaveLength(
      CONTEXT_LIMITS.threads,
    );
    const empty = buildContextGraph({
      environments: [],
      projects: [],
      threads: [],
      items: [],
      agents: [],
    });
    expect(empty.nodes.map((node) => node.id)).toEqual(["you"]);
    expect(empty.summary).toBe("Connecting your context…");
  });
});

describe("stepHoverLevels", () => {
  it("grows a hovered node over several frames, then shrinks it once the pointer leaves", () => {
    const levels = new Map<number, number>();
    expect(stepHoverLevels(levels, 3, 16)).toBe(true);
    const first = levels.get(3)!;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(0.2);
    for (let frame = 0; frame < 20; frame += 1) stepHoverLevels(levels, 3, 16);
    expect(levels.get(3)).toBe(1);
    expect(stepHoverLevels(levels, 3, 16)).toBe(false);

    // The pointer moves to node 5: 3 eases out while 5 eases in.
    expect(stepHoverLevels(levels, 5, 16)).toBe(true);
    expect(levels.get(3)!).toBeLessThan(1);
    expect(levels.get(5)!).toBeGreaterThan(0);
    for (let frame = 0; frame < 20; frame += 1) stepHoverLevels(levels, 5, 16);
    expect([...levels]).toEqual([[5, 1]]);
  });

  it("is still when nothing is hovered", () => {
    expect(stepHoverLevels(new Map(), null, 16)).toBe(false);
  });
});

describe("contextBlurtModeStatus", () => {
  it("says what a click on the centre does", () => {
    expect(contextBlurtModeStatus({ available: true, on: false, error: null })).toBe(
      "Click the centre for Blurt mode",
    );
    expect(contextBlurtModeStatus({ available: true, on: true, error: null })).toBe(
      "Blurt mode is on · click the centre to turn it off",
    );
  });

  it("shows why Blurt mode did not switch", () => {
    expect(
      contextBlurtModeStatus({ available: true, on: false, error: "Blurt is not running." }),
    ).toBe("Blurt is not running.");
    expect(contextBlurtModeStatus({ available: false, on: false, error: null })).toBe(
      "Blurt mode needs Blurt on macOS",
    );
  });
});

describe("iconEdgeOffset", () => {
  it("starts a strand on the icon's edge, in the direction it is heading", () => {
    expect(iconEdgeOffset(100, 0, 10)).toEqual([10, 0]);
    expect(iconEdgeOffset(0, -40, 10)).toEqual([0, -10]);
    // A diagonal strand leaves through the corner, not from a circle inside the tile.
    expect(iconEdgeOffset(-50, 50, 10)).toEqual([-10, 10]);
    expect(iconEdgeOffset(80, 40, 10)).toEqual([10, 5]);
  });

  it("never starts past the point the strand is heading for, or without an icon", () => {
    expect(iconEdgeOffset(4, 2, 10)).toEqual([4, 2]);
    expect(iconEdgeOffset(0, 0, 10)).toEqual([0, 0]);
    expect(iconEdgeOffset(30, 0, 0)).toEqual([0, 0]);
  });
});

describe("strandFade", () => {
  it("leaves the icon in the icon's colour and reaches the node in the map's", () => {
    const stops = strandFade(0.4);
    expect(stops.map(([offset]) => offset)).toEqual([0, 0.18, 0.62, 1]);
    expect(stops.map(([, , tone]) => tone)).toEqual(["icon", "icon", "map", "map"]);
    const levels = stops.map(([, level]) => level);
    // Brightest at the icon, never brighter further out.
    expect(levels[0]).toBeGreaterThan(levels[3]!);
    expect(levels.toSorted((a, b) => b - a)).toEqual(levels);
  });

  it("never asks for more than full opacity, even for a lit strand", () => {
    for (const [, level] of strandFade(1)) expect(level).toBeLessThanOrEqual(1);
    expect(strandFade(1)[0]![1]).toBe(1);
  });
});
