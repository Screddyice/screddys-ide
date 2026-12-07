import { expect, it } from "vite-plus/test";

import {
  buildContextGraph,
  shownPriorities,
  readableName,
  titleTopics,
  type ContextGraphInput,
} from "./MissionControlContextGraph.logic";
import {
  contextTopicDetail,
  contextTopics,
  contextVoiceTurn,
  facingView,
} from "./MissionControlContextTopics.logic";

const thread = (key: string, title: string, projectKey: string, provider: string) => ({
  key,
  title,
  projectKey,
  provider,
  environmentId: "mac",
  threadId: `t-${key}`,
});

const input: ContextGraphInput = {
  environments: [{ id: "mac", label: "Shawn's Mac" }],
  projects: [
    { key: "p1", title: "2026-11-12-hyperscale-campaigns", environmentId: "mac" },
    { key: "p2", title: "blurt", environmentId: "mac" },
  ],
  threads: [
    thread("a", "Launch the HyperScale campaign", "p1", "Claude"),
    thread("b", "HyperScale reply queue", "p1", "Codex"),
    thread("c", "Fix the voice button", "p2", "Claude"),
  ],
  items: [
    { id: "i1", title: "HyperScale invoice due", source: "email", url: "https://mail.test/1" },
  ],
  agents: [],
};
const graph = buildContextGraph(input);
const at = (id: string) => graph.nodes.findIndex((node) => node.id === id);

it("names topics from words that recur across titles, not from folder names", () => {
  expect(titleTopics(["Launch the HyperScale campaign", "HyperScale reply", "Fix it"])).toEqual([
    "hyperscale",
  ]);
  expect(readableName("2026-11-12-hyperscale-campaigns")).toBe("hyperscale campaigns");
  expect(readableName("blurt")).toBe("blurt");
  // Topics lead the list; projects, named after folders, stay off it.
  const topics = contextTopics(graph);
  expect(topics[0]).toMatchObject({ label: "Hyperscale", kind: "Topic", connections: 3 });
  expect(topics.some((topic) => topic.kind === "Project")).toBe(false);
  // "Claude" recurs in no title here, but an agent's name never doubles as a topic.
  const withAgentWord = buildContextGraph({
    ...input,
    threads: [
      ...input.threads,
      thread("d", "Ask Claude", "p2", "Claude"),
      thread("e", "Claude again", "p2", "Claude"),
    ],
  });
  expect(withAgentWord.nodes.some((node) => node.id === "topic:claude")).toBe(false);
});

it("explains any point: what it connects to, its projects, and where Open goes", () => {
  expect(contextTopicDetail(graph, at("topic:hyperscale"))).toMatchObject({
    summary: "2 threads · 1 email priority",
    projects: ["hyperscale campaigns"],
    link: null,
  });
  const entries = contextTopicDetail(graph, at("topic:hyperscale"))?.entries ?? [];
  expect(entries.every((entry) => entry.link !== null)).toBe(true);
  expect(entries.map((entry) => entry.link)).toContainEqual({
    kind: "url",
    url: "https://mail.test/1",
  });
  expect(contextTopicDetail(graph, at("thread:a"))).toMatchObject({
    projects: ["hyperscale campaigns"],
    related: expect.arrayContaining(["Claude", "Hyperscale"]),
    link: { kind: "thread", environmentId: "mac", threadId: "t-a" },
  });
  expect(contextTopicDetail(graph, at("agent:Claude"))?.projects).toEqual([
    "blurt",
    "hyperscale campaigns",
  ]);
  expect(contextTopicDetail(graph, 0)).toBeNull();
});

it("spreads the main points evenly over the globe and gathers records around them", () => {
  const outer = graph.nodes.filter((node) => node.tier === 2);
  const mean = outer.reduce((sum, node) => sum + node.y, 0) / outer.length;
  expect(Math.abs(mean)).toBeLessThan(0.15);
  expect(Math.max(...outer.map((node) => node.y))).toBeGreaterThan(0.6);
  expect(Math.min(...outer.map((node) => node.y))).toBeLessThan(-0.6);
  // A thread sits close to its project, so busy projects read as dense patches.
  const project = graph.nodes.find((node) => node.id === "project:p1")!;
  const threadA = graph.nodes.find((node) => node.id === "thread:a")!;
  const cosine =
    (project.x * threadA.x + project.y * threadA.y + project.z * threadA.z) /
    (Math.hypot(project.x, project.y, project.z) * Math.hypot(threadA.x, threadA.y, threadA.z));
  expect(cosine).toBeGreaterThan(Math.cos(0.7));
});

it("turns the sphere so a point faces the front", () => {
  for (const node of graph.nodes.filter((candidate) => candidate.tier > 0)) {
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

it("grounds a Blurt mode turn in what the map shows and what is open on it", () => {
  const overview = contextVoiceTurn(graph, -1, "what should I work on next?");
  expect(overview).toContain(graph.summary);
  expect(overview).toContain("Hyperscale (3)");
  expect(overview).not.toContain("Open on the map");
  expect(overview.endsWith("what should I work on next?")).toBe(true);

  const focused = contextVoiceTurn(graph, at("topic:hyperscale"), "what is blocking this?");
  expect(focused).toContain('Open on the map: Topic "Hyperscale"');
  expect(focused).toContain("Launch the HyperScale campaign");
  expect(focused).toContain("hyperscale campaigns");
  expect(focused.endsWith("what is blocking this?")).toBe(true);
  // Whatever the map holds, the brief stays short enough to ride on every turn.
  expect(focused.length - "what is blocking this?".length).toBeLessThanOrEqual(1_600);
});

it("uses the focuses you set as the map's categories, in your order, in place of title words", () => {
  const focused = buildContextGraph({
    ...input,
    focuses: [
      { name: "Team Nebula", keywords: ["hyperscale", "blurt"] },
      { name: "Health", keywords: ["sleep"] },
      { name: "Tasks", keywords: ["invoice"] },
    ],
  });
  const chips = contextTopics(focused);
  // Only the focuses are offered: no recurring words, agents, sources or machines.
  expect(chips.map((chip) => [chip.label, chip.kind])).toEqual([
    ["Team Nebula", "Focus"],
    ["Health", "Focus"],
    ["Tasks", "Focus"],
  ]);
  const linked = (label: string) =>
    (
      contextTopicDetail(focused, chips.find((chip) => chip.label === label)?.index ?? -1)
        ?.entries ?? []
    ).map((entry) => entry.label);
  // A thread joins a focus by its own title or its project's name; a priority by its title.
  expect(linked("Team Nebula")).toEqual(
    expect.arrayContaining([
      "Launch the HyperScale campaign",
      "HyperScale reply queue",
      "Fix the voice button",
      "HyperScale invoice due",
    ]),
  );
  expect(linked("Tasks")).toEqual(["HyperScale invoice due"]);
  // A focus with nothing under it still shows, so the set of categories stays the same.
  expect(linked("Health")).toEqual([]);
  expect(focused.nodes.some((node) => node.kind === "Topic")).toBe(false);
});

it("lays the map out by your focuses: work gathers around its focus, not its project or agent", () => {
  const focused = buildContextGraph({
    ...input,
    focuses: [
      { name: "Sales", keywords: ["campaign", "reply queue"] },
      { name: "Voice", keywords: ["voice"] },
      { name: "Money", keywords: ["invoice"] },
    ],
  });
  const node = (id: string) => focused.nodes.find((entry) => entry.id === id)!;
  const gap = (a: string, b: string) =>
    Math.hypot(node(a).x - node(b).x, node(a).y - node(b).y, node(a).z - node(b).z);
  // Two threads in the same project land by different focuses when their work differs.
  expect(gap("thread:a", "focus:Sales")).toBeLessThan(gap("thread:a", "project:p1"));
  expect(gap("thread:c", "focus:Voice")).toBeLessThan(gap("thread:c", "project:p2"));
  expect(gap("item:i1", "focus:Money")).toBeLessThan(gap("item:i1", "source:email"));
  // It still connects to its project and source, so those cards keep listing it.
  const under = (id: string) =>
    (
      contextTopicDetail(
        focused,
        focused.nodes.findIndex((entry) => entry.id === id),
      )?.entries ?? []
    ).map((entry) => entry.label);
  expect(under("project:p1")).toContain("Launch the HyperScale campaign");
  expect(under("source:email")).toContain("HyperScale invoice due");
  // Work that matches no focus stays by its project, as before.
  const unfocused = buildContextGraph({
    ...input,
    focuses: [{ name: "Health", keywords: ["sleep"] }],
  });
  const plain = (id: string) => unfocused.nodes.find((entry) => entry.id === id)!;
  expect(
    Math.hypot(
      plain("thread:c").x - plain("project:p2").x,
      plain("thread:c").y - plain("project:p2").y,
      plain("thread:c").z - plain("project:p2").z,
    ),
  ).toBeLessThan(0.7);
  // The group they hang from is named for what they are.
  expect(focused.nodes.some((entry) => entry.tier === 1 && entry.label === "Focuses")).toBe(true);
});

it("lets a focus collect whole sources, so Tasks can be every Linear and Google Tasks priority", () => {
  const focused = buildContextGraph({
    ...input,
    items: [
      { id: "l1", title: "Ship the release", source: "linear", url: null },
      { id: "g1", title: "Call the bank", source: "tasks", url: null },
      { id: "m1", title: "Reply about the task list", source: "email", url: null },
    ],
    focuses: [{ name: "Tasks", keywords: [], sources: ["linear", "tasks"] }],
  });
  const tasks = contextTopics(focused).find((chip) => chip.label === "Tasks");
  const under = (contextTopicDetail(focused, tasks?.index ?? -1)?.entries ?? []).map(
    (entry) => entry.label,
  );
  // By source, not by wording: the email that merely mentions a task stays out.
  expect(under.toSorted()).toEqual(["Call the bank", "Ship the release"]);
});

it("shows lessons on the map with their dates, apart from priorities", () => {
  const priorities = Array.from({ length: 45 }, (_, index) => ({
    id: `l${index}`,
    title: `Priority ${index}`,
    source: "linear",
    url: null,
  }));
  const lessons = buildContextGraph({
    ...input,
    items: [
      ...priorities,
      {
        id: "lessons:9",
        title: "Check the branch before deploying.",
        source: "lessons",
        url: null,
        date: "2026-11-27",
      },
    ],
    focuses: [{ name: "Lessons Learned", keywords: [], sources: ["lessons"] }],
  });
  const lesson = lessons.nodes.find((node) => node.id === "item:lessons:9");
  // Kept even though priorities alone fill the map's limit, and labelled with its date.
  expect(lesson).toMatchObject({
    label: "2026-11-27 · Check the branch before deploying.",
    kind: "Lesson",
  });
  expect(lessons.summary).toContain("40 priorities");
  expect(lessons.summary).toContain("1 lesson");
  const chip = contextTopics(lessons).find((entry) => entry.label === "Lessons Learned");
  expect(
    (contextTopicDetail(lessons, chip?.index ?? -1)?.entries ?? []).map((entry) => entry.label),
  ).toEqual(["2026-11-27 · Check the branch before deploying."]);
});

it("shows health days on the map under their focus, and keeps them out of the priorities", () => {
  const graph = buildContextGraph({
    ...input,
    items: [
      {
        id: "health:2026-10-31",
        title: "10,456 steps",
        source: "health",
        url: null,
        date: "2026-10-31",
      },
      { id: "l1", title: "Ship the release", source: "linear", url: null },
    ],
    focuses: [{ name: "Physical Health", keywords: [], sources: ["health"] }],
  });
  expect(graph.nodes.find((node) => node.id === "item:health:2026-10-31")).toMatchObject({
    label: "2026-10-31 · 10,456 steps",
    kind: "Health reading",
  });
  expect(graph.summary).toContain("1 priority");
  expect(graph.summary).toContain("1 health day");
  expect(
    shownPriorities([{ source: "health" }, { source: "lessons" }, { source: "linear" }]),
  ).toEqual([{ source: "linear" }]);
});
