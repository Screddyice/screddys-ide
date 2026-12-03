import { expect, it } from "vite-plus/test";

import { buildContextGraph } from "./MissionControlContextGraph.logic";
import { contextOrganizePrompt, pickOrganizer } from "./MissionControlContextOrganize.logic";

const input = {
  projects: [
    { key: "p1", title: "screddys-ide", environmentId: "mac" },
    { key: "p2", title: "blurt", environmentId: "mac" },
  ],
  threads: [
    {
      key: "t1",
      title: "Fix the voice button",
      projectKey: "p2",
      provider: "Grok",
      environmentId: "mac",
      threadId: "1",
    },
    {
      key: "t2",
      title: "JEV tool check",
      projectKey: "p1",
      provider: "Claude",
      environmentId: "mac",
      threadId: "2",
    },
    {
      key: "t3",
      title: "JEV tool check",
      projectKey: "p1",
      provider: "Claude",
      environmentId: "mac",
      threadId: "3",
    },
    {
      key: "t4",
      title: "Loose notes",
      projectKey: null,
      provider: "GPT",
      environmentId: "mac",
      threadId: "4",
    },
  ],
  items: [{ id: "i1", title: "Ship Device Transfer", source: "Linear", url: null }],
  agents: [{ id: "a1", title: "nightly corpus run", source: "Claude Code" }],
  environments: [{ id: "mac", label: "Shawn's Mac" }],
};

it("gives Grok the whole map, grouped by project, and repeats collapsed", () => {
  const prompt = contextOrganizePrompt(input);
  expect(prompt).toContain("screddys-ide\n- JEV tool check (Claude) ×2");
  expect(prompt).toContain("blurt\n- Fix the voice button (Grok)");
  expect(prompt).toContain("No project\n- Loose notes (GPT)");
  expect(prompt).toContain("- Ship Device Transfer (Linear)");
  expect(prompt).toContain("- nightly corpus run (Claude Code)");
});

it("asks for a plan first and forbids changes until it is approved", () => {
  const prompt = contextOrganizePrompt(input);
  expect(prompt).toMatch(/numbered/i);
  expect(prompt).toMatch(/do not change, settle, archive or delete anything until I approve/i);
  // Nothing private beyond names is sent: no ids, keys or machine addresses.
  expect(prompt).not.toMatch(/\bt[1-4]\b|\bp[12]\b|\bmac\b/);
});

it("picks an installed, enabled Grok agent, or none", () => {
  const grok = { instanceId: "grok-main", driver: "grok", enabled: true, installed: true };
  expect(pickOrganizer([{ ...grok, instanceId: "grok-off", enabled: false }, grok])).toBe(
    "grok-main",
  );
  expect(pickOrganizer([{ ...grok, installed: false }])).toBeNull();
  expect(pickOrganizer([{ ...grok, driver: "codex" }])).toBeNull();
});

it("sends only what the map shows, and leaves lessons out of the work to clean up", () => {
  const prompt = contextOrganizePrompt({
    ...input,
    threads: Array.from({ length: 70 }, (_, index) => ({
      key: `k${index}`,
      title: `Thread number ${index}`,
      projectKey: "p1",
      provider: "Claude",
      environmentId: "mac",
      threadId: `${index}`,
    })),
    // The lesson sits among the first few items, well inside what the map shows.
    items: Array.from({ length: 45 }, (_, index) => ({
      id: `i${index}`,
      title: `Priority number ${index}`,
      source: "Linear",
      url: null,
    })).toSpliced(5, 0, {
      id: "lessons:1",
      title: "Check the branch before deploying.",
      source: "lessons",
      url: null,
    }),
  });
  // The map stops at 60 threads and 40 priorities; the draft stops there too.
  expect(prompt).toContain("Thread number 59 (Claude)");
  expect(prompt).not.toContain("Thread number 60 (Claude)");
  expect(prompt).toContain("Priority number 39 (Linear)");
  expect(prompt).not.toContain("Priority number 40 (Linear)");
  // A lesson is context, not a priority that could be done or stale, even when the map shows it.
  expect(prompt).not.toContain("Check the branch before deploying.");
});

it("lists exactly the priorities the map draws", () => {
  const items = Array.from({ length: 45 }, (_, index) => ({
    id: `i${index}`,
    title: `Priority number ${index}`,
    source: index === 5 ? "lessons" : "Linear",
    url: null,
  }));
  const drawn = buildContextGraph({ ...input, items })
    .nodes.filter((node) => node.kind === "Linear priority")
    .map((node) => node.label);
  const prompt = contextOrganizePrompt({ ...input, items });
  expect(drawn).toHaveLength(40);
  for (const label of drawn) expect(prompt).toContain(`- ${label} (Linear)`);
  expect(prompt.match(/- Priority number \d+ \(Linear\)/g)).toHaveLength(40);
});

it("tells unlabelled machines apart without using their internal ids", () => {
  const thread = (key: string, projectKey: string, environmentId: string) => ({
    key,
    title: "Fix the build",
    projectKey,
    provider: "Claude",
    environmentId,
    threadId: key,
  });
  const prompt = contextOrganizePrompt({
    ...input,
    environments: [],
    projects: [
      { key: "p1", title: "screddys-ide", environmentId: "env-7f3a" },
      { key: "p9", title: "screddys-ide", environmentId: "env-91bc" },
    ],
    threads: [thread("a", "p1", "env-7f3a"), thread("b", "p9", "env-91bc")],
    items: [],
    agents: [],
  });
  // Each checkout has its own heading, so a recommendation points at one of them.
  expect(prompt).toContain("screddys-ide (machine 1)\n- Fix the build (Claude)");
  expect(prompt).toContain("screddys-ide (machine 2)\n- Fix the build (Claude)");
  expect(prompt).not.toContain("×2");
  expect(prompt).not.toMatch(/env-/);
});

it("does not give an unnamed machine a name a real machine already has", () => {
  const thread = (key: string, projectKey: string, environmentId: string) => ({
    key,
    title: "Fix the build",
    projectKey,
    provider: "Claude",
    environmentId,
    threadId: key,
  });
  const prompt = contextOrganizePrompt({
    ...input,
    environments: [{ id: "named", label: "machine 1" }],
    projects: [
      { key: "p1", title: "screddys-ide", environmentId: "named" },
      { key: "p9", title: "screddys-ide", environmentId: "env-91bc" },
    ],
    threads: [thread("a", "p1", "named"), thread("b", "p9", "env-91bc")],
    items: [],
    agents: [],
  });
  expect(prompt).toContain("screddys-ide (machine 1)\n- Fix the build (Claude)");
  expect(prompt).toContain("screddys-ide (machine 2)\n- Fix the build (Claude)");
  expect(prompt.match(/screddys-ide \(machine 1\)/g)).toHaveLength(1);
});

it("never puts health readings in the draft for Grok", () => {
  const prompt = contextOrganizePrompt({
    ...input,
    items: [
      { id: "health:2026-10-31", title: "10,456 steps · 9 flights", source: "health", url: null },
      { id: "i1", title: "Ship Device Transfer", source: "Linear", url: null },
    ],
  });
  expect(prompt).toContain("Ship Device Transfer");
  expect(prompt).not.toMatch(/10,456|flights|health/i);
});
