import { expect, it } from "vite-plus/test";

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
