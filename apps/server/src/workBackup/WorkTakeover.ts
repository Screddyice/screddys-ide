import {
  GitManagerError,
  type GitTakeOverWorkInput,
  type GitTakeOverWorkResult,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as FolderWork from "./FolderWork.ts";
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
  const fileSystem = yield* FileSystem.FileSystem;
  const folderWork = yield* FolderWork.FolderWork;

  const overlaps = (left: string, right: string) => {
    const contains = (parent: string, child: string) => {
      const relative = path.relative(parent, child);
      return (
        !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(`..${path.sep}`)
      );
    };
    return contains(left, right) || contains(right, left);
  };

  const stopped = (reason: string) => ({ status: "stopped", reason }) as const;

  /** Every repository is checked before the first one changes, so a stop leaves all as they were. */
  const takeOverFolder = Effect.fn("WorkTakeover.takeOverFolder")(function* (input: {
    readonly root: string;
    readonly repositories: ReadonlyArray<string>;
    readonly thread: OrchestrationV2ThreadShell | undefined;
    readonly threads: ReadonlyArray<OrchestrationV2ThreadShell>;
    readonly policy: Omit<Parameters<WorkBackup.WorkBackup["Service"]["receive"]>[0], "cwd">;
  }) {
    const { root, thread, policy } = input;
    const named = (name: string) => (checkout: FolderWork.FolderCheckout) =>
      checkout.repository !== null &&
      FolderWork.repositoryName(checkout.repository).toLowerCase() === name.toLowerCase();
    const isWorking = (other: OrchestrationV2ThreadShell) =>
      other.activeRunId !== null || (other.pendingBackgroundTasks?.length ?? 0) > 0;
    if (thread && isWorking(thread)) return stopped("The thread is still working.");

    const used = thread ? (yield* folderWork.inspect({ threadId: thread.id, root })).checkouts : [];
    const clones = yield* folderWork.findClones(root);
    const returning: Array<{ repository: string; cwd: string }> = [];
    const opening: Array<{ repository: string; cwd: string }> = [];
    for (const repository of input.repositories) {
      const saved = thread?.folderWork?.saved.find((work) => work.repository === repository)?.path;
      const copies = used.filter(named(repository)).map((checkout) => checkout.path);
      const known = saved ?? (copies.length === 1 ? copies[0] : undefined);
      if (known !== undefined && (yield* fileSystem.exists(known))) {
        returning.push({ repository, cwd: known });
        continue;
      }
      if (copies.length > 1) {
        return stopped(`This thread used ${repository} in more than one folder here.`);
      }
      // Opening adds a worktree and leaves the clone alone, so the one nearest the top will do.
      const clone = clones.find(named(repository));
      if (clone === undefined) {
        return stopped(`${repository} is not in this machine's ${path.basename(root)} folder.`);
      }
      opening.push({ repository, cwd: clone.path });
    }

    for (const other of returning.length === 0 ? [] : input.threads.filter(isWorking)) {
      const folder =
        other.worktreePath ??
        Option.getOrNull(yield* projects.getShell(other.projectId))?.workspaceRoot;
      if (folder === undefined) continue;
      // A thread in a folder of repositories only holds the ones it used, not all below it.
      const isFolder =
        other.worktreePath === null && !(yield* fileSystem.exists(path.join(folder, ".git")));
      const busy = isFolder
        ? (yield* folderWork.inspect({ threadId: other.id, root: folder })).checkouts.map(
            (checkout) => checkout.path,
          )
        : [folder];
      const held = returning.find(({ cwd }) => busy.some((at) => overlaps(cwd, at)));
      if (held) return stopped(`A thread is still working in ${held.repository}.`);
    }

    const opened: Array<{ repository: string; path: string }> = [];
    const stayed: string[] = [];
    for (const { repository, cwd } of returning) {
      const result = yield* backup.check({ ...policy, cwd });
      if (result.status === "diverged") return stopped(`${repository}: ${result.reason}`);
    }
    // New worktrees come first: they touch nobody's files, so a stop here loses nothing either.
    for (const { repository, cwd } of opening) {
      const result = yield* backup.open({ ...policy, cwd });
      if (result.status === "diverged") return stopped(`${repository}: ${result.reason}`);
      if (result.status === "received") opened.push({ repository, path: result.worktreePath });
      else stayed.push(repository);
    }
    for (const { repository, cwd } of returning) {
      const result = yield* backup.receive({ ...policy, cwd });
      if (result.status === "diverged") return stopped(`${repository}: ${result.reason}`);
      if (result.status === "received" || result.status === "current") {
        opened.push({ repository, path: cwd });
      } else stayed.push(repository);
    }
    return { status: "folder", opened, stayed } as const;
  });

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
      return stopped("The project is not on this machine.");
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
    if (thread && thread.projectId !== input.projectId) {
      return stopped("The thread belongs to another project.");
    }
    const { repositories } = input;
    if (repositories !== undefined) {
      const root = project.workspaceRoot;
      return yield* takeOverFolder({ root, repositories, thread, threads, policy });
    }
    if (!thread) return yield* backup.open({ ...policy, cwd: project.workspaceRoot });

    const cwd = thread.worktreePath ?? project.workspaceRoot;
    // Threads without a worktree share the project folder, so any of them may be using it.
    for (const other of threads) {
      if (other.activeRunId === null && (other.pendingBackgroundTasks?.length ?? 0) === 0) continue;
      const root =
        other.worktreePath ??
        Option.getOrNull(yield* projects.getShell(other.projectId))?.workspaceRoot;
      if (root !== undefined && overlaps(cwd, root)) {
        return stopped("A thread is still working in this folder.");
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
