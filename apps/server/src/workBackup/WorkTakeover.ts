import {
  GitManagerError,
  type GitTakeOverWorkInput,
  type GitTakeOverWorkResult,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkBackup from "./WorkBackup.ts";

/** Brings a thread's work from another machine into the folder it continues in here. */
export class WorkTakeover extends Context.Service<
  WorkTakeover,
  {
    readonly takeOver: (
      input: GitTakeOverWorkInput,
    ) => Effect.Effect<GitTakeOverWorkResult, GitManagerError>;
  }
>()("t3/workBackup/WorkTakeover") {}

export const make = Effect.gen(function* () {
  const backup = yield* WorkBackup.WorkBackup;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const path = yield* Path.Path;

  const overlaps = (left: string, right: string) => {
    const contains = (parent: string, child: string) => {
      const relative = path.relative(parent, child);
      return (
        !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`)
      );
    };
    return contains(left, right) || contains(right, left);
  };

  const run = Effect.fnUntraced(function* (input: GitTakeOverWorkInput) {
    const settings = yield* serverSettings.getSettings;
    if (!settings.workBackup) {
      return {
        status: "skipped",
        reason: "Back up unfinished work is off on this machine.",
      } as const;
    }
    const project = Option.getOrNull(yield* projects.getShell(input.projectId));
    if (project === null) {
      return { status: "stopped", reason: "The project is not on this machine." } as const;
    }
    const { threads } = yield* projections.getShellSnapshot();
    const thread = threads.find((candidate) => candidate.id === input.threadId);
    const policy = {
      from: input.from,
      threadId: input.threadId,
      names: [project.title, project.workspaceRoot, ...(thread ? [thread.title] : [])],
      owners: settings.crossMachineOwners,
      excluded: settings.crossMachineExcluded,
    };
    if (!thread) return yield* backup.open({ ...policy, cwd: project.workspaceRoot });
    if (thread.projectId !== input.projectId) {
      return { status: "stopped", reason: "The thread belongs to another project." } as const;
    }

    const cwd = thread.worktreePath ?? project.workspaceRoot;
    // Threads without a worktree share the project folder, so any of them may be using it.
    for (const other of threads) {
      if (other.activeRunId === null && (other.pendingBackgroundTasks?.length ?? 0) === 0) continue;
      const root =
        other.worktreePath ??
        Option.getOrNull(yield* projects.getShell(other.projectId))?.workspaceRoot;
      if (root !== undefined && overlaps(cwd, root)) {
        return { status: "stopped", reason: "A thread is still working in this folder." } as const;
      }
    }
    return yield* backup.receive({ ...policy, cwd });
  });

  return WorkTakeover.of({
    takeOver: Effect.fn("WorkTakeover.takeOver")((input) =>
      run(input).pipe(
        Effect.map((result) =>
          result.status === "diverged" ? { ...result, status: "stopped" as const } : result,
        ),
        Effect.mapError(
          (cause) =>
            new GitManagerError({
              operation: "takeOverWork",
              cwd: input.projectId,
              detail: "The other machine's work could not be read. Nothing was changed.",
              cause,
            }),
        ),
      ),
    ),
  });
});

export const layer = Layer.effect(WorkTakeover, make);
