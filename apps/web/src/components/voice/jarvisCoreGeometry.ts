export interface CoreNode {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  /** 0..1, used to vary each node's size and twinkle. */
  readonly seed: number;
}

export interface CoreGraph {
  readonly nodes: readonly CoreNode[];
  /** Index pairs, each once, smaller index first. */
  readonly edges: ReadonlyArray<readonly [number, number]>;
}

/** A small deterministic random source, so the core looks the same on every render. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

/**
 * Nodes spread evenly over a sphere (a Fibonacci lattice) and pushed slightly in or out, each
 * joined to its nearest neighbours: the node network the core draws.
 */
export function buildCoreGraph(count: number, neighbours: number, seed = 7): CoreGraph {
  const random = seeded(seed);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const nodes: CoreNode[] = [];
  for (let index = 0; index < count; index++) {
    const y = 1 - (index / Math.max(1, count - 1)) * 2;
    const ring = Math.sqrt(1 - y * y);
    const theta = golden * index;
    const depth = 0.82 + random() * 0.18;
    nodes.push({
      x: Math.cos(theta) * ring * depth,
      y: y * depth,
      z: Math.sin(theta) * ring * depth,
      seed: random(),
    });
  }
  const seen = new Set<string>();
  const edges: Array<readonly [number, number]> = [];
  nodes.forEach((node, index) => {
    const nearest = nodes
      .map((other, otherIndex) => ({
        otherIndex,
        distance: (node.x - other.x) ** 2 + (node.y - other.y) ** 2 + (node.z - other.z) ** 2,
      }))
      .filter(({ otherIndex }) => otherIndex !== index)
      .toSorted((a, b) => a.distance - b.distance)
      .slice(0, neighbours);
    for (const { otherIndex } of nearest) {
      const pair =
        index < otherIndex ? ([index, otherIndex] as const) : ([otherIndex, index] as const);
      const key = `${pair[0]}-${pair[1]}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push(pair);
    }
  });
  return { nodes, edges };
}
