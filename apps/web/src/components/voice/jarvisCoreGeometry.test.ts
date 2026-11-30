import { describe, expect, it } from "vite-plus/test";

import { buildCoreGraph, coreMotion } from "./jarvisCoreGeometry";

describe("buildCoreGraph", () => {
  const graph = buildCoreGraph(200, 3);

  it("spreads every node on or just inside the sphere", () => {
    expect(graph.nodes).toHaveLength(200);
    for (const node of graph.nodes) {
      const radius = Math.hypot(node.x, node.y, node.z);
      expect(radius).toBeGreaterThan(0.8);
      expect(radius).toBeLessThanOrEqual(1.0001);
    }
  });

  it("joins each node to its neighbours, every edge once", () => {
    const keys = graph.edges.map(([a, b]) => `${a}-${b}`);
    expect(new Set(keys).size).toBe(keys.length);
    expect(graph.edges.every(([a, b]) => a < b)).toBe(true);
    const degree = new Array(200).fill(0);
    for (const [a, b] of graph.edges) {
      degree[a]++;
      degree[b]++;
    }
    expect(Math.min(...degree)).toBeGreaterThanOrEqual(3);
  });

  it("draws the same core every time", () => {
    expect(buildCoreGraph(50, 3)).toEqual(buildCoreGraph(50, 3));
  });
});

describe("coreMotion", () => {
  it("pulses while listening, spins while thinking, ripples while speaking, dims when off", () => {
    expect(coreMotion("listening").pulse).toBeGreaterThan(coreMotion(null).pulse);
    expect(coreMotion("waiting").spin).toBeGreaterThan(coreMotion("listening").spin);
    expect(coreMotion("speaking").ripple).toBe(true);
    expect(coreMotion("listening").ripple).toBe(false);
    expect(coreMotion(null).glow).toBeLessThan(coreMotion("listening").glow);
  });
});
