import { linkThreads, readCarriedConversation } from "@t3tools/client-runtime/state/device-routing";
import { presentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type GitTakeOverWorkResult,
  ProjectId,
  ProviderInstanceId,
  type ServerConfig,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  v2Project,
  v2ThreadShell,
} from "../../../../packages/client-runtime/src/state/orchestrationV2TestFixtures";
import { isPlainText, prepareMachineMove } from "./machine-move";

let nextId = 0;
vi.mock("../lib/uuid", () => ({ uuidv4: () => `new-${++nextId}` }));

const mac = EnvironmentId.make("mac");
const cloud = EnvironmentId.make("cloud");
const thread = presentThreadShell(mac, v2ThreadShell);
const folder = { ...v2Project, environmentId: cloud, id: ProjectId.make("cloud-project") };
const target = {
  ...folder,
  repositoryIdentity: {
    canonicalKey: "github.com/acme/ide",
    locator: { source: "git-remote" as const, remoteName: "origin", remoteUrl: "unused" },
  },
};
const base = {
  target,
  label: "Cloud",
  config: null,
  excluded: ["client9"],
  links: [],
  threads: [],
};
const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "gpt" };
const provider = {
  instanceId: "codex",
  driver: "codex",
  enabled: true,
  installed: true,
  auth: { status: "authenticated" },
  models: [{ slug: "gpt" }],
};
const config = {
  environment: { capabilities: { workTakeover: true } },
  settings: DEFAULT_SERVER_SETTINGS,
  providers: [provider],
} as unknown as ServerConfig;
const signedOut = {
  ...config,
  providers: [{ ...provider, auth: { status: "unauthenticated" } }],
} as unknown as ServerConfig;

const prepare = (
  work: GitTakeOverWorkResult | null,
  change: Partial<Parameters<typeof prepareMachineMove>[0]> = {},
) => {
  const takeOver = vi.fn(async () => work);
  return {
    takeOver,
    result: prepareMachineMove({
      move: { ...base, config },
      thread,
      messages: [{ role: "assistant", text: "earlier", streaming: false }],
      text: "go on",
      modelSelection,
      hasQueuedMessages: () => false,
      takeOver,
      ...change,
    }),
  };
};

describe("prepareMachineMove", () => {
  it("keeps automatic moves conversation-only even with file takeover enabled", async () => {
    const { takeOver, result } = prepare(null, {
      move: { ...base, config, conversationOnly: true },
    });
    const sent = await result;
    expect(takeOver).not.toHaveBeenCalled();
    expect("text" in sent && sent.text).toContain("earlier");
    expect("filesStayed" in sent && sent.filesStayed).toBeNull();
  });
  it("continues a thread in the folder its files arrived in", async () => {
    const { result } = prepare({
      status: "received",
      commit: "abc",
      worktreePath: "/worktrees/one",
      branch: "screddy/one",
    });
    const move = await result;
    expect(move).toMatchObject({
      destination: { environmentId: cloud },
      filesStayed: null,
      creation: {
        projectId: target.id,
        threadTitle: thread.title,
        workspaceMode: "local",
        worktreePath: "/worktrees/one",
        branch: "screddy/one",
      },
    });
    expect("text" in move && readCarriedConversation(move.text)).toEqual({
      history: "Assistant: earlier",
      request: "go on",
    });
  });

  it("goes back to the original thread instead of starting another", async () => {
    const original = { ...thread, environmentId: cloud, projectId: target.id };
    const links = linkThreads(original, { environmentId: mac, threadId: thread.id });
    const { result, takeOver } = prepare(
      { status: "current", commit: "abc" },
      { move: { ...base, config, links, threads: [original] } },
    );
    const move = await result;
    expect(move).toMatchObject({ destination: { threadId: original.id }, filesStayed: null });
    expect(move).not.toHaveProperty("creation");
    expect(takeOver).toHaveBeenCalledWith({
      projectId: target.id,
      from: thread.id,
      threadId: original.id,
    });
  });

  describe("in a folder of repositories", () => {
    const saved = [{ repository: "acme/ide", path: "/mac/ide" }];
    const folderThread = { ...thread, folderWork: { stays: null, saved, left: ["acme/public"] } };
    const move = { ...base, target: folder, config };

    it("says where each repository continues and which one did not move", async () => {
      const opened = [{ repository: "acme/ide", path: "/worktrees/ide" }];
      const { result, takeOver } = prepare(
        { status: "folder", opened, stayed: [] },
        { move, thread: folderThread },
      );
      const ready = await result;
      expect(takeOver).toHaveBeenCalledWith(
        expect.objectContaining({ repositories: ["acme/ide"] }),
      );
      expect(ready).toMatchObject({
        text: expect.stringMatching(/acme\/ide in \/worktrees\/ide.*did not move for acme\/public/),
        filesStayed: "Files in acme/public did not move.",
        creation: { worktreePath: null, branch: null },
      });
      expect("text" in ready && readCarriedConversation(ready.text)?.request).toBe("go on");
    });

    it("moves only the conversation when no repository has unfinished work", async () => {
      const { result, takeOver } = prepare(null, {
        move,
        thread: { ...thread, folderWork: { stays: null, saved: [], left: [] } },
      });
      expect(await result).toMatchObject({ filesStayed: null });
      expect(takeOver).not.toHaveBeenCalled();
    });

    it("sends nothing when the new message names excluded work", async () => {
      const { result, takeOver } = prepare(null, {
        move,
        thread: folderThread,
        text: "now do Client-9",
      });
      expect(await result).toHaveProperty("stop");
      expect(takeOver).not.toHaveBeenCalled();
    });
  });

  it("asks for the same new thread again after a lost answer", async () => {
    const first = prepare(null);
    expect(await first.result).toHaveProperty("stop");
    const second = prepare({ status: "missing" });
    await second.result;
    expect(second.takeOver.mock.calls).toEqual(first.takeOver.mock.calls);
  });

  it("tells the agent and the user when only the conversation moved", async () => {
    const move = await prepare({ status: "skipped", reason: "public repository" }).result;
    expect(move).toMatchObject({ filesStayed: "public repository" });
    expect("text" in move && move.text).toContain("unpushed files did not move");
  });

  it.each([
    {
      name: "both machines changed the files",
      work: { status: "stopped" as const, reason: "both changed" },
      change: {},
      stop: "both changed To go on where you are, choose Always Mac.",
    },
    {
      name: "the model is missing there",
      work: null,
      change: { modelSelection: { ...modelSelection, model: "other" } },
      stop: "other is not available on the Cloud",
    },
    {
      name: "the agent is signed out there",
      work: null,
      change: { move: { ...base, config: signedOut } },
      stop: "not installed or signed in on the Cloud",
    },
    {
      name: "the conversation has not loaded",
      work: null,
      change: { messages: [] },
      stop: "has not loaded",
    },
    {
      name: "messages are waiting there",
      work: null,
      change: { hasQueuedMessages: () => true },
      stop: "messages waiting",
    },
  ])("sends nothing when $name", async ({ work, change, stop }) => {
    expect(await prepare(work, change).result).toEqual({ stop: expect.stringContaining(stop) });
  });
});

it.each([
  { name: "words with an emptied context list", context: { version: 1, records: [] }, plain: true },
  { name: "a picked file", context: { version: 1, records: [{}] }, plain: false },
  { name: "a command", text: " /compact", plain: false },
] as const)("moves only plain text: $name", ({ plain, ...draft }) => {
  expect(isPlainText({ text: "Go on", attachments: [], ...draft } as never)).toBe(plain);
});
