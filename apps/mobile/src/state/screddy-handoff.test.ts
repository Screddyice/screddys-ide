import { readCarriedConversation } from "@t3tools/client-runtime/state/device-routing";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { v2Project } from "../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import {
  describeHandoffStatus,
  handoffContext,
  handoffDestination,
  resumeThreadId,
} from "./screddy-handoff";

const mac = EnvironmentId.make("mac");
const src = EnvironmentId.make("src");
const repositoryIdentity = {
  canonicalKey: "github.com/screddyice/ide",
  locator: {
    source: "git-remote" as const,
    remoteName: "origin",
    remoteUrl: "git@github.com:Screddyice/ide.git",
  },
};
const local = { ...v2Project, environmentId: mac, repositoryIdentity };
const remote = { ...local, environmentId: src, id: ProjectId.make("remote") };
const input = {
  pair: { mac, src },
  project: local,
  projects: [local, remote],
  hosts: [
    { environmentId: mac, connectionState: "offline" as const, isEnabled: true },
    { environmentId: src, connectionState: "connected" as const, isEnabled: true },
  ],
};

it("moves a Mac thread to its exact SRC checkout, then prefers the Mac again", () => {
  expect(describeHandoffStatus(input.pair, input.hosts)).toContain("continue on SRC");
  expect(describeHandoffStatus(input.pair, [input.hosts[0]!])).toContain("Pair the SRC");
  expect(describeHandoffStatus({}, input.hosts)).toContain("is off");
  expect(handoffDestination(input)).toEqual(remote);
  const hosts = input.hosts.map((host) => ({ ...host, connectionState: "connected" as const }));
  expect(describeHandoffStatus(input.pair, hosts)).toContain("Mac preferred");
  expect(handoffDestination({ ...input, hosts })).toBeNull();
  expect(handoffDestination({ ...input, hosts, project: remote })).toEqual(local);
  expect(handoffDestination({ ...input, project: remote })).toBeNull();
  expect(handoffDestination({ ...input, hosts: [input.hosts[0]!] })).toBeNull();
});

it("never uses a similarly named project, another account, disabled host or ambiguous checkout", () => {
  for (const canonicalKey of ["github.com/other/ide", "github.com/teamnebula-ai/ide"]) {
    const other = { ...remote, repositoryIdentity: { ...repositoryIdentity, canonicalKey } };
    expect(handoffDestination({ ...input, projects: [other] })).toBeNull();
    expect(
      handoffDestination({
        ...input,
        projects: [other],
        project: { ...other, environmentId: mac },
      }),
    ).toBeNull();
  }
  expect(
    handoffDestination({ ...input, projects: [remote, { ...remote, id: ProjectId.make("copy") }] }),
  ).toBeNull();
  expect(
    handoffDestination({
      ...input,
      hosts: input.hosts.map((host) => ({ ...host, isEnabled: false })),
    }),
  ).toBeNull();
  expect(handoffDestination({ ...input, pair: undefined })).toBeNull();
});

it("carries completed conversation turns across models without tools, system or streaming text", () => {
  const turns = [
    { role: "system" as const, text: "system instructions", streaming: false },
    { role: "user" as const, text: "Keep drafts", streaming: false },
    { role: "assistant" as const, text: "Verified", streaming: false },
    { role: "assistant" as const, text: "pending", streaming: true },
  ];
  const text = handoffContext(turns, "feature/ui", "codex", "Continue");
  expect(text).toContain("Keep drafts");
  expect(text).toContain("Verified");
  expect(text).toContain("feature/ui");
  expect(text).not.toContain("system instructions");
  expect(text).not.toContain("pending");
  expect(text?.endsWith("Continue")).toBe(true);
  expect(handoffContext([], null, "codex", "Go")).toBeNull();
  const long = handoffContext(
    [{ role: "user", text: "abc".repeat(60000), streaming: false }, ...turns],
    null,
    "codex",
    "Go",
  );
  expect(long?.length).toBeLessThan(50000);
  expect(long).toContain("Verified");
});

it("returns to the saved thread only when its destination is still idle and unchanged", () => {
  const saved = {
    environmentId: mac,
    threadId: ThreadId.make("old"),
    updatedAt: "2026-12-14T00:00:00Z",
  };
  const shell = {
    ...saved,
    id: saved.threadId,
    projectId: local.id,
    runtime: null,
    archivedAt: null,
    deletedAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingBackgroundTasks: [],
  };
  expect(resumeThreadId(saved, local, shell)).toBe(shell.id);
  expect(resumeThreadId(saved, remote, shell)).toBeNull();
  expect(resumeThreadId(saved, local, { ...shell, hasPendingApprovals: true })).toBeNull();
  expect(resumeThreadId(saved, local, { ...shell, updatedAt: "newer" })).toBeNull();
  expect(resumeThreadId(saved, local, { ...shell, projectId: remote.id })).toBeNull();
  expect(resumeThreadId(saved, local, null)).toBeNull();
});

it("carries only the new turns back to a resumed thread and hides the transfer from chat", () => {
  const first = handoffContext(
    [{ role: "user", text: "original detail", streaming: false }],
    null,
    "model",
    "new detail",
  )!;
  expect(readCarriedConversation(first)?.request).toBe("new detail");
  const back = handoffContext(
    [{ role: "user", text: first, streaming: false }],
    null,
    "model",
    "resume",
    true,
  )!;
  expect(back).not.toContain("original detail");
  expect(readCarriedConversation(back)?.history).toBe("User: new detail");
});

it("keeps the tail even when quoting exceeds the transfer budget", () => {
  for (const prefix of ["word".repeat(15000), "x\n".repeat(30000)]) {
    const text = handoffContext(
      [{ role: "assistant", text: prefix + "latest", streaming: false }],
      null,
      "model",
      "go",
    );
    expect(text).toContain("latest");
    expect(text!.length).toBeLessThan(41000);
  }
});
