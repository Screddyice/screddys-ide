import type { CheckpointRef, OrchestrationV2DomainEvent, ThreadId } from "@t3tools/contracts";
import { makeDrainableWorker } from "@t3tools/shared/DrainableWorker";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkBackup from "./WorkBackup.ts";

/** Backs up a thread after each of its turns, off the turn's own path so a slow push delays nothing. */
export const make = Effect.gen(function* () {
  const backup = yield* WorkBackup.WorkBackup;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;

  // Only the newest checkpoint matters, so turns that end during a push share the next one.
  const latest = new Map<ThreadId, CheckpointRef>();

  const saveThread = Effect.fn("WorkBackupWorker.saveThread")(function* (threadId: ThreadId) {
    const checkpointRef = latest.get(threadId);
    latest.delete(threadId);
    const settings = yield* serverSettings.getSettings;
    if (checkpointRef === undefined || !settings.workBackup) return;
    const thread = yield* orchestrator.getThreadShell(threadId);
    if (thread === null || thread.deletedAt !== null) return;
    const project = Option.getOrNull(yield* projects.getShell(thread.projectId));
    if (project === null) return;
    const result = yield* backup.save({
      cwd: thread.worktreePath ?? project.workspaceRoot,
      checkpointRef,
      threadId,
      names: [project.title, project.workspaceRoot, thread.title],
      owners: settings.crossMachineOwners,
      excluded: settings.crossMachineExcluded,
    });
    yield* result.status === "saved"
      ? Effect.logInfo("unfinished work backed up", {
          threadId,
          commit: result.commit,
          withheld: result.withheld.length,
        })
      : Effect.logInfo("unfinished work not backed up", { threadId, reason: result.reason });
  });

  const worker = yield* makeDrainableWorker((threadId: ThreadId) =>
    saveThread(threadId).pipe(
      Effect.catchCauseIf(
        (cause) => !Cause.hasInterruptsOnly(cause),
        (cause) =>
          Effect.logWarning("unfinished work backup failed", {
            threadId,
            cause: Cause.pretty(cause),
          }),
      ),
    ),
  );

  const processEvent = (event: OrchestrationV2DomainEvent) =>
    Effect.suspend(() => {
      // A checkpoint without a run is a baseline: the state before the turn, not its result.
      if (
        event.type !== "checkpoint.captured" ||
        event.payload.runId === null ||
        event.payload.status !== "ready"
      ) {
        return Effect.void;
      }
      const queued = latest.has(event.threadId);
      latest.set(event.threadId, event.payload.ref);
      return queued ? Effect.void : worker.enqueue(event.threadId);
    });

  const start = Effect.fn("WorkBackupWorker.start")(function* () {
    yield* forkParked(Stream.runForEach(orchestrator.streamDomainEvents, processEvent));
  });

  return { start, drain: worker.drain };
});
