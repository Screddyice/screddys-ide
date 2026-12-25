import { describe, expect, it } from "@effect/vitest";
import {
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as FolderWork from "./FolderWork.ts";
import * as WorkBackup from "./WorkBackup.ts";
import * as WorkTakeover from "./WorkTakeover.ts";

const projectId = ProjectId.make("project");
const shell = (id: string, fields: Partial<OrchestrationV2ThreadShell> = {}) =>
  ({
    id: ThreadId.make(id),
    projectId,
    title: id,
    worktreePath: null,
    activeRunId: null,
    ...fields,
  }) as OrchestrationV2ThreadShell;
const running = { activeRunId: RunId.make("run") };

const takeOver = (
  threads: ReadonlyArray<OrchestrationV2ThreadShell>,
  options: {
    readonly settings?: Parameters<typeof ServerSettings.layerTest>[0];
    readonly repositories?: ReadonlyArray<string>;
    readonly folders?: Partial<FolderWork.FolderWork["Service"]>;
    readonly diverged?: string | undefined;
  } = {},
) => {
  const calls: Array<string> = [];
  const answer =
    <A>(name: string, done: A) =>
    (input: { readonly cwd: string }) =>
      Effect.sync(() => {
        calls.push(`${name} ${input.cwd}`);
        return input.cwd === options.diverged
          ? ({ status: "diverged", reason: "both changed" } as const)
          : done;
      });
  const missing = { status: "missing" } as const;
  const received = { status: "received", commit: "c" } as const;
  const isFolder = options.folders !== undefined;
  return Effect.gen(function* () {
    const service = yield* WorkTakeover.make;
    const result = yield* service.takeOver({
      projectId,
      from: ThreadId.make("elsewhere"),
      threadId: ThreadId.make("here"),
      ...(options.repositories ? { repositories: options.repositories } : {}),
    });
    return { result, calls };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(ProjectionStore.ProjectionStoreV2)({
          getShellSnapshot: () => Effect.succeed({ threads } as never),
        }),
        Layer.mock(ProjectStore.ProjectStoreV2)({
          getShell: (id) =>
            Effect.succeedSome({
              title: "Project",
              workspaceRoot: `/${id}`,
            } as OrchestrationProjectShell),
        }),
        Layer.mock(WorkBackup.WorkBackup)({
          open: answer(
            "open",
            isFolder ? { ...received, worktreePath: "/worktrees/new", branch: "new" } : missing,
          ),
          check: answer("check", received),
          receive: answer("receive", isFolder ? received : missing),
        }),
        ServerSettings.layerTest(options.settings ?? { workBackup: true }),
        Layer.mock(FolderWork.FolderWork)(options.folders ?? {}),
        FileSystem.layerNoop({ exists: (file) => Effect.succeed(file !== "/project/.git") }),
        Path.layer,
      ),
    ),
  );
};

describe("WorkTakeover", () => {
  it.effect.each([
    { name: "a new thread opens a worktree", threads: [], calls: ["open /project"] },
    {
      name: "a known thread continues in its own worktree",
      threads: [shell("here", { worktreePath: "/worktrees/here" }), shell("other", running)],
      calls: ["receive /worktrees/here"],
    },
    {
      name: "a running thread is never moved",
      threads: [shell("here", running)],
      calls: [],
    },
    {
      name: "a folder another thread is working in is never moved",
      threads: [shell("here"), shell("other", running)],
      calls: [],
    },
    {
      name: "a folder inside one another thread is working in is never moved",
      threads: [
        shell("here", { worktreePath: "/other/nested" }),
        shell("other", { ...running, projectId: ProjectId.make("other") }),
      ],
      calls: [],
    },
  ])("$name", ({ threads, calls }) =>
    Effect.gen(function* () {
      const taken = yield* takeOver(threads);
      expect(taken.calls).toEqual(calls);
      expect(taken.result.status).toBe(calls.length === 0 ? "stopped" : "missing");
    }),
  );

  it.effect.each([
    {
      name: "opens a worktree from the clone nearest the top",
      repositories: ["acme/ide"],
      calls: ["open /project/org/ide"],
    },
    {
      name: "returns to the folder the work was saved from, after checking all of them",
      repositories: ["acme/ide", "acme/site"],
      here: { used: ["/project/org/ide", "/copies/ide", "/project/site"], saved: "/copies/ide" },
      calls: [
        "check /copies/ide",
        "check /project/site",
        "receive /copies/ide",
        "receive /project/site",
      ],
    },
    {
      name: "changes nothing when one repository also changed here",
      repositories: ["acme/ide", "acme/site"],
      here: { used: ["/project/org/ide", "/project/site"] },
      diverged: "/project/site",
      calls: ["check /project/org/ide", "check /project/site"],
      stops: "acme/site: ",
    },
    {
      name: "stops when it cannot tell which copy the thread used",
      repositories: ["acme/ide"],
      here: { used: ["/project/org/ide", "/copies/ide"] },
      calls: [],
      stops: "more than one folder",
    },
    {
      name: "stops when the repository is not here",
      repositories: ["acme/gone"],
      calls: [],
      stops: "acme/gone is not in",
    },
    {
      name: "stops while another folder thread works in the same repository",
      repositories: ["acme/ide"],
      here: { used: ["/project/org/ide"] },
      other: "/project/org/ide",
      calls: [],
      stops: "still working in acme/ide",
    },
    {
      name: "goes on while another folder thread works in a different one",
      repositories: ["acme/ide"],
      here: { used: ["/project/org/ide"] },
      other: "/project/site",
      calls: ["check /project/org/ide", "receive /project/org/ide"],
    },
  ])("in a folder of repositories $name", (options) =>
    Effect.gen(function* () {
      const {
        repositories,
        here,
        other,
        diverged,
        calls: expected,
        stops,
      } = options as {
        readonly repositories: ReadonlyArray<string>;
        readonly here?: { readonly used: ReadonlyArray<string>; readonly saved?: string };
        readonly other?: string;
        readonly diverged?: string;
        readonly calls: ReadonlyArray<string>;
        readonly stops?: string;
      };
      const checkout = (path: string) => ({
        path,
        repository: { owner: "acme", name: path.slice(path.lastIndexOf("/") + 1) },
      });
      const saved = here?.saved ? [{ repository: "acme/ide", path: here.saved }] : [];
      const threads = [
        ...(here ? [shell("here", { folderWork: { stays: null, saved, left: [] } })] : []),
        ...(other ? [shell("other", running)] : []),
      ];
      const { result, calls } = yield* takeOver(threads, {
        repositories,
        folders: {
          findClones: () =>
            Effect.succeed(
              ["/project/org/ide", "/project/site", "/project/old/copy/ide"].map((path) =>
                checkout(path),
              ),
            ),
          inspect: ({ threadId }) =>
            Effect.succeed({
              checkouts: (threadId === "other" ? [other!] : (here?.used ?? [])).map(checkout),
              texts: [],
              previous: undefined,
            }),
        },
        diverged,
      });
      expect(calls).toEqual(expected);
      if (stops === undefined) {
        expect(result).toMatchObject({ status: "folder", stayed: [] });
      } else {
        expect(result).toMatchObject({
          status: "stopped",
          reason: expect.stringContaining(stops),
        });
      }
    }),
  );

  it.effect("does nothing while backups are off", () =>
    Effect.gen(function* () {
      const { result, calls } = yield* takeOver([], { settings: {} });
      expect(result.status).toBe("skipped");
      expect(calls).toEqual([]);
    }),
  );
});
