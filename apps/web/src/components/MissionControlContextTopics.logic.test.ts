import { expect, it } from "vite-plus/test";

import { buildContextGraph, type ContextGraphInput } from "./MissionControlContextGraph.logic";
import { contextTopicDetail, contextTopics, facingView } from "./MissionControlContextTopics.logic";

const input: ContextGraphInput = {
  environments: [{ id: "mac", label: "Shawn's Mac" }],
  projects: [{ key: "p1", title: "screddys-ide", environmentId: "mac" }],
  threads: [
    {
      key: "a",
      title: "Fix the orb",
      projectKey: "p1",
      provider: "Claude",
      environmentId: "mac",
      threadId: "ta",
    },
    {
      key: "b",
      title: "Ship it",
      projectKey: "p1",
      provider: "Codex",
      environmentId: "mac",
      threadId: "tb",
    },
  ],
  items: [
    { id: "i1", title: "Reply to Abe", source: "slack", url: "https://slack.test/i1" },
    { id: "i2", title: "Read the doc", source: "slack", url: null },
  ],
  agents: [],
};

it("lists the projects, agents, sources and machines, most connected first", () => {
  const graph = buildContextGraph(input);
  const topics = contextTopics(graph);
  expect(topics[0]).toMatchObject({ label: "screddys-ide", kind: "Project", connections: 3 });
  expect(topics.map((topic) => topic.label).toSorted()).toEqual(
    ["Claude", "Codex", "Shawn's Mac", "Slack", "screddys-ide"].toSorted(),
  );
});

it("fills a topic's card with what it connects to and links to each record", () => {
  const graph = buildContextGraph(input);
  const project = graph.nodes.findIndex((node) => node.id === "project:p1");
  expect(contextTopicDetail(graph, project)).toEqual({
    topic: { index: project, label: "screddys-ide", kind: "Project", connections: 3 },
    summary: "1 machine · 2 threads",
    related: ["Shawn's Mac"],
    entries: [
      {
        label: "Fix the orb",
        kind: "Thread",
        link: { kind: "thread", environmentId: "mac", threadId: "ta" },
      },
      {
        label: "Ship it",
        kind: "Thread",
        link: { kind: "thread", environmentId: "mac", threadId: "tb" },
      },
    ],
  });
  const slack = graph.nodes.findIndex((node) => node.id === "source:slack");
  // Linked records come first, so the card leads with what can be opened.
  expect(contextTopicDetail(graph, slack)?.entries.map((entry) => entry.link)).toEqual([
    { kind: "url", url: "https://slack.test/i1" },
    null,
  ]);
  expect(contextTopicDetail(graph, 0)).toBeNull();
});

it("turns the sphere so a topic faces the front", () => {
  for (const node of buildContextGraph(input).nodes.filter((candidate) => candidate.tier > 0)) {
    const { yaw, pitch } = facingView(node);
    // The same rotation the map's projection applies.
    const x = node.x * Math.cos(yaw) - node.z * Math.sin(yaw);
    const z1 = node.x * Math.sin(yaw) + node.z * Math.cos(yaw);
    const y = node.y * Math.cos(pitch) - z1 * Math.sin(pitch);
    const z = node.y * Math.sin(pitch) + z1 * Math.cos(pitch);
    expect(Math.abs(x)).toBeLessThan(1e-9);
    expect(Math.abs(y)).toBeLessThan(1e-9);
    expect(z).toBeGreaterThan(0);
  }
});
