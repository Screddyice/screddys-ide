import { describe, expect, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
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
  settings: Parameters<typeof ServerSettings.layerTest>[0] = { workBackup: true },
) => {
  const calls: Array<string> = [];
  const record = (name: string) => (input: { readonly cwd: string }) =>
    Effect.sync(() => {
      calls.push(`${name} ${input.cwd}`);
      return { status: "missing" } as const;
    });
  return Effect.gen(function* () {
    const service = yield* WorkTakeover.make;
    const result = yield* service.takeOver({
      projectId,
      from: ThreadId.make("elsewhere"),
      threadId: ThreadId.make("here"),
    });
    return { status: result.status, calls };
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
        Layer.mock(WorkBackup.WorkBackup)({ open: record("open"), receive: record("receive") }),
        ServerSettings.layerTest(settings),
        NodeServices.layer,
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
      const result = yield* takeOver(threads);
      expect(result.calls).toEqual(calls);
      expect(result.status).toBe(calls.length === 0 ? "stopped" : "missing");
    }),
  );

  it.effect("does nothing while backups are off", () =>
    Effect.gen(function* () {
      expect(yield* takeOver([], {})).toEqual({ status: "skipped", calls: [] });
    }),
  );
});
