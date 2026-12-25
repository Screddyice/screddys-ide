import { describe, expect, it } from "@effect/vitest";
import {
  CheckpointRef,
  ProjectId,
  RunId,
  ThreadId,
  type OrchestrationProjectShell,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ThreadShell,
  type ThreadFolderWork,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerActivation from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as FolderWork from "./FolderWork.ts";
import * as WorkBackup from "./WorkBackup.ts";
import * as WorkBackupWorker from "./WorkBackupWorker.ts";

const captured = (
  threadId: string,
  ref: string,
  payload: { readonly runId?: null; readonly status?: "missing" } = {},
) =>
  ({
    type: "checkpoint.captured",
    threadId: ThreadId.make(threadId),
    payload: {
      ref: CheckpointRef.make(ref),
      runId: RunId.make("run"),
      status: "ready",
      ...payload,
    },
  }) as OrchestrationV2DomainEvent;

const folderWork: ThreadFolderWork = {
  stays: null,
  saved: [{ repository: "acme/ide", path: "/workspace/ide" }],
  left: [],
};

const setup = Effect.fn("test.workBackupWorker")(function* (
  settings: ReturnType<typeof ServerSettings.layerTest> = ServerSettings.layerTest({
    workBackup: true,
  }),
) {
  const events = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
  const saves = yield* Queue.unbounded<string>();
  const firstPush = yield* Deferred.make<void>();
  const dependencies = Layer.mergeAll(
    Layer.mock(Orchestrator.OrchestratorV2)({
      streamDomainEvents: Stream.fromQueue(events),
      dispatch: (command) =>
        Queue.offer(saves, `${command.type} ${"threadId" in command ? command.threadId : ""}`).pipe(
          Effect.as({ sequence: 1 } as never),
        ),
      getThreadShell: (id) =>
        Effect.succeed({
          id,
          projectId: ProjectId.make("project"),
          title: "Thread",
          worktreePath: id === "in-worktree" ? "/worktrees/one" : null,
          deletedAt: null,
          ...(id === "known" ? { folderWork } : {}),
        } as OrchestrationV2ThreadShell),
    }),
    Layer.mock(ProjectStore.ProjectStoreV2)({
      getShell: () =>
        Effect.succeedSome({
          title: "Project",
          workspaceRoot: "/workspace",
        } as OrchestrationProjectShell),
    }),
    Layer.mock(FolderWork.FolderWork)({
      save: (input) => Queue.offer(saves, `folder ${input.root}`).pipe(Effect.as(folderWork)),
    }),
    Layer.mock(WorkBackup.WorkBackup)({
      save: Effect.fnUntraced(function* (input) {
        yield* Queue.offer(saves, `${input.cwd} ${input.checkpointRef}`);
        if (input.checkpointRef === "blocked") yield* Deferred.await(firstPush);
        if (input.checkpointRef === "fails") {
          return yield* new ProcessRunner.ProcessTimeoutError({
            command: "gh",
            argumentCount: 0,
            timeoutMs: 1,
          });
        }
        return { status: "skipped", reason: "test" };
      }),
    }),
    settings,
    Layer.succeed(ServerActivation.ServerActivation, Effect.void),
  );
  const worker = yield* WorkBackupWorker.make.pipe(Effect.provide(dependencies));
  yield* worker.start().pipe(Effect.provide(dependencies));
  return { events, saves, firstPush };
});

describe("WorkBackupWorker", () => {
  it.effect("saves finished turns only, and shares one push between turns that pile up", () =>
    Effect.gen(function* () {
      const { events, saves, firstPush } = yield* setup();
      yield* Queue.offerAll(events, [
        captured("a", "baseline", { runId: null }),
        captured("a", "blocked"),
      ]);
      expect(yield* Queue.take(saves)).toBe("/workspace blocked");
      yield* Queue.offerAll(events, [
        captured("a", "second"),
        captured("a", "third"),
        captured("in-worktree", "other"),
      ]);
      // The last event is queued behind the piled-up turns, so reaching it proves they were read.
      yield* Queue.offer(events, captured("last", "end"));
      yield* Deferred.succeed(firstPush, undefined);

      expect([yield* Queue.take(saves), yield* Queue.take(saves)]).toEqual([
        "/workspace third",
        "/worktrees/one other",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("records a folder thread's repositories only when they changed", () =>
    Effect.gen(function* () {
      const { events, saves } = yield* setup();
      yield* Queue.offerAll(events, [
        captured("known", "folder", { status: "missing" }),
        captured("in-worktree", "folder", { status: "missing" }),
        captured("a", "folder", { status: "missing" }),
      ]);
      expect(yield* Queue.takeN(saves, 3)).toEqual([
        "folder /workspace",
        "folder /workspace",
        "thread.metadata.update a",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("uploads nothing until the setting is on", () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      const reads = yield* Queue.unbounded<void>();
      const { events, saves } = yield* setup(
        Layer.succeed(ServerSettings.ServerSettingsService, {
          ...settings,
          getSettings: settings.getSettings.pipe(Effect.tap(() => Queue.offer(reads, undefined))),
        }),
      );
      yield* Queue.offer(events, captured("a", "while-off"));
      yield* Queue.take(reads);
      yield* settings.updateSettings({ workBackup: true });
      yield* Queue.offer(events, captured("a", "while-on"));
      expect(yield* Queue.take(saves)).toBe("/workspace while-on");
    }).pipe(Effect.scoped, Effect.provide(ServerSettings.layerTest())),
  );

  it.effect("keeps going after a failed push", () =>
    Effect.gen(function* () {
      const { events, saves } = yield* setup();
      yield* Queue.offerAll(events, [captured("a", "fails"), captured("b", "next")]);
      expect(yield* Queue.take(saves)).toBe("/workspace fails");
      expect(yield* Queue.take(saves)).toBe("/workspace next");
    }).pipe(Effect.scoped),
  );
});
