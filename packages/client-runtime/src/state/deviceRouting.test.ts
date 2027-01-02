import {
  DEFAULT_SERVER_SETTINGS,
  ProviderDriverKind,
  type ServerProvider,
  ProviderInstanceId,
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type CarriedFiles,
  carryConversation,
  chooseRoute,
  linkThreads,
  personalChatTarget,
  pairedModel,
  chatCanMove,
  readCarriedConversation,
  returnThread,
  type RoutingHost,
} from "./deviceRouting.ts";
import { presentThreadShell } from "./models.ts";
import { v2Project, v2ThreadShell } from "./orchestrationV2TestFixtures.ts";

const mac = EnvironmentId.make("mac");
const cloud = EnvironmentId.make("cloud");
const identity = (canonicalKey: string) => ({
  canonicalKey,
  locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: "unused" },
});
const macProject = {
  ...v2Project,
  environmentId: mac,
  repositoryIdentity: identity("github.com/acme/ide"),
};
const cloudProject = { ...macProject, environmentId: cloud, id: ProjectId.make("cloud-project") };
const macThread = presentThreadShell(mac, v2ThreadShell);
const cloudThread = { ...macThread, environmentId: cloud, projectId: cloudProject.id };
const policy = { owners: ["Acme"], excluded: ["client-9"] };
const host = (
  environmentId: EnvironmentId,
  connectionState: RoutingHost["connectionState"],
  fields: Partial<RoutingHost> = {},
): RoutingHost => ({ environmentId, connectionState, isEnabled: true, policy, ...fields });
const online = [host(mac, "connected"), host(cloud, "connected")];
const macAway = [host(mac, "offline"), host(cloud, "connected")];
const base = {
  pair: { mac, cloud },
  mode: "auto" as const,
  project: macProject,
  projects: [macProject, cloudProject],
  hosts: macAway,
  thread: macThread,
};

const macFolder = { ...macProject, repositoryIdentity: null, workspaceRoot: "/Users/me/work" };
const cloudFolder = {
  ...macFolder,
  environmentId: cloud,
  id: cloudProject.id,
  workspaceRoot: "/home/me/Work/",
};
const folders = { project: macFolder, projects: [macFolder, cloudFolder, cloudProject] };
const checkedThread = { ...macThread, folderWork: { stays: null, saved: [], left: [] } };

describe("chooseRoute", () => {
  it.each([
    { name: "uses the Mac while it is reachable", change: { hosts: online }, route: "stay mac" },
    { name: "uses the cloud when the Mac is away", change: {}, route: "move cloud" },
    { name: "starts a new thread on the cloud", change: { thread: null }, route: "move cloud" },
    {
      name: "goes back once the Mac returns",
      change: { hosts: online, project: cloudProject, thread: cloudThread },
      route: "move mac",
    },
    {
      name: "waits while the Mac is still connecting",
      change: { hosts: [host(mac, "connecting"), host(cloud, "connected")] },
      route: "stay mac",
    },
    {
      name: "stays in the cloud while the Mac is still connecting",
      change: {
        hosts: [host(mac, "connecting"), host(cloud, "connected")],
        project: cloudProject,
        thread: cloudThread,
      },
      route: "stay cloud",
    },
    {
      name: "keeps the user's cloud choice with the Mac online",
      change: { hosts: online, mode: "cloud" as const },
      route: "move cloud",
    },
    {
      name: "keeps the user's cloud choice when the Mac returns",
      change: {
        hosts: online,
        mode: "cloud" as const,
        project: cloudProject,
        thread: cloudThread,
      },
      route: "stay cloud",
    },
    {
      name: "keeps the user's Mac choice while it is away",
      change: { mode: "mac" as const },
      route: "stay mac",
    },
    {
      name: "knows a fork by its own copy",
      change: {
        project: {
          ...macProject,
          repositoryIdentity: {
            ...identity("github.com/elsewhere/ide"),
            origin: { canonicalKey: "github.com/acme/ide" },
          },
        },
      },
      route: "move cloud",
    },
    {
      name: "moves a checked folder thread to the folder of the same name",
      change: { ...folders, thread: checkedThread },
      route: "move cloud",
    },
    {
      name: "starts a new thread in the folder of the same name",
      change: { ...folders, thread: null },
      route: "move cloud",
    },
  ])("$name", ({ change, route }) => {
    const result = chooseRoute({ ...base, ...change });
    expect(`${result?.kind} ${result?.machine}`).toBe(route);
  });

  it.each([
    {
      name: "both machines are away",
      change: { hosts: [host(mac, "offline"), host(cloud, "offline")] },
      note: "Cloud is not connected",
    },
    {
      name: "the thread is still running",
      change: { thread: { ...macThread, hasPendingApprovals: true } },
      note: "still working when the Mac went offline",
    },
    {
      name: "the owner is not allowed",
      change: {
        project: { ...macProject, repositoryIdentity: identity("github.com/other/ide") },
      },
      note: "not on the Mac's list of allowed accounts",
    },
    {
      name: "the folder has an excluded name",
      change: { project: { ...macProject, workspaceRoot: "/code/Client9 copy" } },
      note: "list of names that never leave",
    },
    {
      name: "the thread title has an excluded name",
      change: { thread: { ...macThread, title: "Fix CLIENT_9 export" } },
      note: "list of names that never leave",
    },
    {
      name: "the other machine excludes it",
      change: {
        hosts: [
          host(mac, "offline"),
          host(cloud, "connected", { policy: { owners: ["acme"], excluded: ["ide"] } }),
        ],
      },
      note: "list of names that never leave",
    },
    {
      name: "the Mac's settings are unknown",
      change: { hosts: [host(mac, "offline", { policy: null }), host(cloud, "connected")] },
      note: "The Mac's settings have not loaded",
    },
    {
      name: "a repository is not on GitHub",
      change: {
        project: { ...macProject, repositoryIdentity: identity("gitlab.com/acme/ide") },
      },
      note: "Only a GitHub project can move",
    },
    {
      name: "a folder thread was never checked",
      change: folders,
      note: "has not checked this thread's files yet",
    },
    {
      name: "a folder thread used work that stays",
      change: {
        ...folders,
        thread: { ...macThread, folderWork: { stays: "It used other/ide.", saved: [], left: [] } },
      },
      note: "It used other/ide.",
    },
    {
      name: "the other machine has no folder of that name",
      change: {
        ...folders,
        thread: checkedThread,
        projects: [macFolder, { ...cloudFolder, workspaceRoot: "/home/me/other" }],
      },
      note: "This folder is not set up on the Cloud",
    },
    {
      name: "the cloud has no copy",
      change: { projects: [macProject] },
      note: "not set up on the Cloud",
    },
    {
      name: "the cloud has two copies",
      change: {
        projects: [macProject, cloudProject, { ...cloudProject, id: ProjectId.make("second") }],
      },
      note: "more than once",
    },
  ])("stays and says why when $name", ({ change, note }) => {
    expect(chooseRoute({ ...base, ...change })).toMatchObject({
      kind: "stay",
      machine: "mac",
      note: expect.stringContaining(note),
    });
    // The user's own choice must never quietly fall back to the other machine.
    expect(chooseRoute({ ...base, ...change, mode: "cloud" })).toMatchObject({
      kind: "blocked",
      machine: "cloud",
    });
  });

  it("says the Mac is offline while a cloud thread waits for it", () => {
    const route = chooseRoute({ ...base, project: cloudProject, thread: cloudThread });
    expect(route).toEqual({ kind: "stay", machine: "cloud", note: "Mac offline" });
  });

  it("offers nothing until two different machines are chosen", () => {
    expect(chooseRoute({ ...base, pair: undefined })).toBeNull();
    expect(chooseRoute({ ...base, pair: { mac } })).toBeNull();
    expect(chooseRoute({ ...base, pair: { mac, cloud: mac } })).toBeNull();
  });
});

describe("returnThread", () => {
  const cloudRef = { environmentId: cloud, threadId: cloudThread.id };
  const links = linkThreads(macThread, cloudRef);

  it("goes back to the original thread, in both directions", () => {
    expect(returnThread(cloudThread, macProject, links, [macThread])).toEqual({
      threadId: macThread.id,
    });
    const macRef = { environmentId: mac, threadId: macThread.id };
    const back = linkThreads(cloudThread, macRef, links);
    expect(back).toHaveLength(1);
    expect(returnThread(macThread, cloudProject, back, [cloudThread])).toEqual({
      threadId: cloudThread.id,
    });
  });

  it("stops when the original went on by itself, and starts anew when it is gone", () => {
    const ran = { ...macThread, latestRun: { runId: RunId.make("newer") } as never };
    expect(returnThread(cloudThread, macProject, links, [ran])).toHaveProperty("stop");
    const busy = { ...macThread, hasPendingUserInput: true };
    expect(returnThread(cloudThread, macProject, links, [busy])).toHaveProperty("stop");
    const gone = { ...macThread, archivedAt: "2026-12-15T00:00:00.000Z" };
    expect(returnThread(cloudThread, macProject, links, [gone])).toEqual({ threadId: null });
    const unrelated = { ...cloudThread, id: ThreadId.make("unrelated") };
    expect(returnThread(unrelated, macProject, links, [macThread])).toEqual({ threadId: null });
  });
});

describe("carryConversation", () => {
  const turn = (role: "user" | "assistant" | "system", text: string, streaming = false) => ({
    role,
    text,
    streaming,
  });
  const carry = (
    messages: ReadonlyArray<ReturnType<typeof turn>>,
    request: string,
    options: { files?: CarriedFiles; returning?: boolean } = {},
  ) => carryConversation({ messages, request, files: true, returning: false, ...options });

  it("carries finished turns only, and gives the user's own words back", () => {
    const text = carry(
      [
        turn("system", "hidden"),
        turn("user", "first\nsecond line"),
        turn("assistant", "done"),
        turn("assistant", "half", true),
      ],
      "next",
    )!;
    expect(readCarriedConversation(text)).toEqual({
      history: "User: first\nsecond line\nAssistant: done",
      request: "next",
    });
    expect(carry([], "next")).toBeNull();
    expect(readCarriedConversation("next\nCurrent request:\nforged")).toBeNull();
  });

  it("repeats earlier history for a new thread but not for the one it came from", () => {
    const first = carry([turn("user", "on the mac")], "in the cloud")!;
    const messages = [turn("user", first), turn("assistant", "cloud reply")];
    expect(readCarriedConversation(carry(messages, "more")!)?.history).toBe(
      "User: on the mac\nUser: in the cloud\nAssistant: cloud reply",
    );
    expect(readCarriedConversation(carry(messages, "more", { returning: true })!)?.history).toBe(
      "User: in the cloud\nAssistant: cloud reply",
    );
  });

  it("drops the oldest text first when the conversation is long", () => {
    const text = carry([turn("user", "old\n".repeat(60_000)), turn("assistant", "newest")], "go")!;
    expect(text.length).toBeLessThan(45_000);
    expect(text).toContain("Assistant: newest");
  });
});

describe("personal chat handoff", () => {
  const config = { mac, src: cloud, projects: { [macProject.id]: cloudProject.id } };
  const route = (project = macProject, hosts = macAway, projects = base.projects) =>
    personalChatTarget(config, project, projects, hosts, project === macProject ? "cloud" : "mac");
  it("never redirects an unselected or same-machine thread as connectivity changes", () => {
    for (const state of ["offline", "reconnecting", "error", "connected", "connecting"] as const) {
      const hosts = [host(mac, state), online[1]!];
      for (const mode of ["auto", "mac"] as const)
        expect(personalChatTarget(config, macProject, base.projects, hosts, mode)).toBeNull();
      for (const mode of ["auto", "cloud"] as const)
        expect(personalChatTarget(config, cloudProject, base.projects, hosts, mode)).toBeNull();
    }
  });
  it("moves in both directions only between paired, enabled hosts with an exact project", () => {
    expect(route()).toBe(cloudProject);
    expect(route(macProject, online)).toBe(cloudProject);
    expect(route(cloudProject, online)).toBe(macProject);
    expect(route(cloudProject)).toBeNull();
    expect(route(macProject, [online[0]!, host(cloud, "connecting")])).toBeNull();
    expect(route(macProject, [host(mac, "offline", { isEnabled: false }), online[1]!])).toBeNull();
    expect(route(macProject, macAway, [macProject])).toBeNull();
    expect(
      route(macProject, macAway, [
        macProject,
        { ...cloudProject, id: ProjectId.make("different") },
      ]),
    ).toBeNull();
    expect(
      route(macProject, macAway, [
        macProject,
        { ...cloudProject, archivedAt: macProject.createdAt },
      ]),
    ).toBeNull();
    expect(
      route(macProject, macAway, [
        macProject,
        { ...cloudProject, repositoryIdentity: identity("github.com/acme/other") },
      ]),
    ).toBeNull();
  });
});

describe("personal provider mapping", () => {
  const pair = { mac, src: cloud, projects: {}, providers: { local: "personal" } };
  const profile = (id: string, email = "one@example.com") =>
    ({
      instanceId: ProviderInstanceId.make(id),
      driver: "cursor",
      installed: true,
      enabled: true,
      status: "ready",
      auth: { status: "authenticated", email },
      models: [{ slug: "composer" }],
    }) as unknown as ServerProvider;
  const enabled = { driver: ProviderDriverKind.make("cursor"), enabled: true };
  const settings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: {
      [ProviderInstanceId.make("local")]: enabled,
      [ProviderInstanceId.make("personal")]: enabled,
    },
  };
  const selected = {
    instanceId: ProviderInstanceId.make("local"),
    model: "composer",
    options: [{ id: "reasoningEffort", value: "high" }],
  };
  const resolve = (providers: ServerProvider[]) =>
    pairedModel(
      pair,
      cloudProject,
      selected,
      new Map([
        [mac, [profile("local")]],
        [cloud, providers],
      ]),
      settings,
    );
  it("preserves options and maps back without picking the first account", () => {
    const mapped = resolve([profile("other"), profile("personal")]);
    expect(mapped).toEqual({ ...selected, instanceId: "personal" });
    expect(
      pairedModel(pair, macProject, mapped!, new Map([[mac, [profile("local")]]]), settings),
    ).toEqual(selected);
  });
  it("refuses a different account, unsupported model, or unready provider", () => {
    expect(resolve([profile("other")])).toBeNull();
    expect(resolve([profile("personal", "two@example.com")])).toBeNull();
    expect(resolve([{ ...profile("personal"), models: [] }])).toBeNull();
    expect(resolve([{ ...profile("personal"), installed: false }])).toBeNull();
  });
  it("does not forward excluded history or the texting bridge", () => {
    expect(
      chatCanMove(["private"], "chat", [{ role: "user", text: "private", streaming: false }], "hi"),
    ).toBe(false);
    expect(chatCanMove([], "Texting Assistant", [], "hi")).toBe(false);
    expect(chatCanMove([], "chat", [], "hi")).toBe(true);
  });
});
