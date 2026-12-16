import * as NodeOS from "node:os";

import type {
  OrchestrationV2ThreadProjection,
  ThreadFolderWork,
  ThreadId,
} from "@t3tools/contracts";
import {
  type CrossMachinePolicy,
  hasExcludedName,
  whyWorkStays,
} from "@t3tools/shared/crossMachineWork";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as WorkBackup from "./WorkBackup.ts";

const MAX_REPOSITORIES = 10;

export interface FolderCheckout {
  readonly path: string;
  /** Null when the checkout has no GitHub origin, so nobody can say who owns it. */
  readonly repository: { readonly owner: string; readonly name: string } | null;
}
export const repositoryName = (repository: { readonly owner: string; readonly name: string }) =>
  `${repository.owner}/${repository.name}`;

type TurnItem = OrchestrationV2ThreadProjection["turnItems"][number];

/** What the agent asked for. Output is left out: a listing names folders nobody opened. */
const askedFor = (item: TurnItem): string => {
  switch (item.type) {
    case "file_change":
      return JSON.stringify([item.fileName, item.changes]);
    case "command_execution":
    case "dynamic_tool":
      return JSON.stringify(item.input);
    case "file_search":
      return JSON.stringify(item.pattern);
    default:
      return "";
  }
};

/** Finds the repositories a thread used in a folder that holds many, and backs them up. */
export class FolderWork extends Context.Service<
  FolderWork,
  {
    /** The checkouts the thread's commands and edits name. */
    readonly inspect: (input: {
      readonly threadId: ThreadId;
      readonly root: string;
    }) => Effect.Effect<
      {
        readonly checkouts: ReadonlyArray<FolderCheckout>;
        readonly texts: ReadonlyArray<string>;
        readonly previous: ThreadFolderWork | undefined;
      },
      ProjectionStore.ProjectionStoreV2Error
    >;
    /** Every clone below the folder, nearest first, without the worktrees made from them. */
    readonly findClones: (root: string) => Effect.Effect<ReadonlyArray<FolderCheckout>>;
    readonly save: (
      input: CrossMachinePolicy & {
        readonly threadId: ThreadId;
        readonly root: string;
        readonly names: ReadonlyArray<string>;
      },
    ) => Effect.Effect<ThreadFolderWork, ProjectionStore.ProjectionStoreV2Error>;
  }
>()("t3/workBackup/FolderWork") {}

const stay = (reason: string): ThreadFolderWork => ({ stays: reason, saved: [], left: [] });

export const make = Effect.gen(function* () {
  const backup = yield* WorkBackup.WorkBackup;
  const checkpoints = yield* CheckpointStore.CheckpointStore;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const read = (cwd: string, args: ReadonlyArray<string>) =>
    git
      .execute({ operation: "FolderWork", cwd, args, allowNonZeroExit: true })
      .pipe(Effect.map((result) => (result.exitCode === 0 ? result.stdout.trim() : "")));

  const identify = (checkout: string): Effect.Effect<FolderCheckout> =>
    read(checkout, ["config", "--get", "remote.origin.url"]).pipe(
      Effect.orElseSucceed(() => ""),
      Effect.map((url) => ({ path: checkout, repository: WorkBackup.githubRepository(url) })),
    );

  const findCheckouts = Effect.fn("FolderWork.findCheckouts")(function* (
    root: string,
    texts: ReadonlyArray<string>,
  ) {
    const home = NodeOS.homedir();
    const words = new Set(
      texts.flatMap((text) => text.replace(/\\[nrt"]/g, " ").match(/[\w.@~$/+-]+/g) ?? []),
    );
    const isCheckout = new Map<string, boolean>();
    const exists = (file: string) =>
      fileSystem.exists(file).pipe(Effect.orElseSucceed(() => false));
    const isFolder = (file: string) =>
      fileSystem.stat(file).pipe(
        Effect.map((info) => info.type === "Directory"),
        Effect.orElseSucceed(() => false),
      );
    const checkoutOf = Effect.fnUntraced(function* (start: string) {
      for (let at = start; at !== path.dirname(at) && at !== home; at = path.dirname(at)) {
        let found = isCheckout.get(at);
        if (found === undefined) {
          found = yield* exists(path.join(at, ".git"));
          isCheckout.set(at, found);
        }
        if (found) return at;
      }
      return null;
    });
    const checkouts = new Set<string>();
    // Nobody knows which folder a command ran in, so its paths are tried from every likely one.
    const climbs = [...words].flatMap((word) => /^(?:\.\.\/)+(.+)$/.exec(word)?.[1] ?? []);
    const folders = new Set([root]);
    const besides = new Set<string>();
    const look = Effect.fnUntraced(function* (base: string, names: Iterable<string>) {
      const entries = new Set(
        yield* fileSystem.readDirectory(base).pipe(Effect.orElseSucceed((): string[] => [])),
      );
      for (const name of names) {
        const first = name.split("/", 1)[0]!;
        if (!/^(?:|~|\$HOME|\.\.?)$/.test(first) && !entries.has(first)) continue;
        const file = path.resolve(base, name.replace(/^(?:~|\$HOME)(?=\/|$)/, home));
        const checkout = yield* checkoutOf(file);
        if (checkout !== null) {
          checkouts.add(checkout);
          besides.add(path.dirname(checkout));
        } else if (
          name.length > 1 &&
          folders.size < 20 &&
          file.startsWith(root + path.sep) &&
          (yield* isFolder(file))
        ) {
          folders.add(file);
        }
      }
    });
    for (const base of folders) yield* look(base, words);
    // From inside a checkout, "../other" names one beside it.
    for (const base of besides) yield* look(base, climbs);
    return yield* Effect.forEach(checkouts, identify);
  });

  const findClones: FolderWork["Service"]["findClones"] = Effect.fn("FolderWork.findClones")(
    function* (root) {
      const clones: string[] = [];
      let folders = [root];
      for (let depth = 0; depth < 4 && folders.length > 0; depth++) {
        const below = yield* Effect.forEach(
          folders,
          Effect.fnUntraced(function* (folder) {
            // A worktree has a file there, and belongs to a clone that is found on its own.
            const kind = yield* fileSystem.stat(path.join(folder, ".git")).pipe(
              Effect.map((info) => info.type),
              Effect.orElseSucceed(() => null),
            );
            if (kind === "Directory") clones.push(folder);
            if (kind !== null) return [];
            const names = yield* fileSystem
              .readDirectory(folder)
              .pipe(Effect.orElseSucceed((): string[] => []));
            return names
              .filter((name) => !name.startsWith(".") && name !== "node_modules")
              .map((name) => path.join(folder, name));
          }),
          { concurrency: 16 },
        );
        folders = below.flat();
      }
      return yield* Effect.forEach(clones, identify, { concurrency: 8 });
    },
  );

  const inspect: FolderWork["Service"]["inspect"] = Effect.fn("FolderWork.inspect")(function* ({
    threadId,
    root,
  }) {
    const asked: string[] = [];
    const said: string[] = [];
    let previous: ThreadFolderWork | undefined;
    // Helper agents work in threads of their own, and what they touched counts as well.
    const threadIds = new Set([threadId]);
    for (const id of threadIds) {
      const fields = ["messages", "turnItems", "subagents"] as const;
      const records = yield* projections.getThreadRecords(id, fields);
      if (id === threadId) previous = records.thread.folderWork;
      said.push(...records.messages.map((message) => message.text));
      asked.push(...records.turnItems.map(askedFor).filter((text) => text !== ""));
      for (const { childThreadId } of records.subagents) {
        if (childThreadId !== null) threadIds.add(childThreadId);
      }
    }
    return {
      checkouts: yield* findCheckouts(root, asked),
      texts: [...said, ...asked],
      previous,
    };
  });

  const save: FolderWork["Service"]["save"] = Effect.fn("FolderWork.save")(function* (input) {
    const { excluded, owners, threadId, root } = input;
    if (excluded === null) {
      return stay("Its machine's settings do not say which work must stay there.");
    }
    const { checkouts, texts, previous } = yield* inspect(input);
    if (hasExcludedName(excluded, [...input.names, root, ...texts])) {
      return stay("This thread mentions work that never leaves its machine.");
    }
    for (const { path: folder, repository } of checkouts) {
      const reason = whyWorkStays(
        { owners, excluded },
        { owner: repository?.owner ?? null, names: [folder, repository?.name ?? ""] },
      );
      if (reason !== null) {
        return stay(
          reason === "excluded"
            ? "This thread used a repository that never leaves its machine."
            : `This thread used ${repository ? repositoryName(repository) : path.basename(folder)}, which is not from an allowed account.`,
        );
      }
    }
    if (checkouts.length > MAX_REPOSITORIES) {
      return stay(`This thread used more than ${MAX_REPOSITORIES} repositories.`);
    }

    const saved: Array<ThreadFolderWork["saved"][number]> = [];
    const left: string[] = [];
    const byName = Map.groupBy(checkouts, ({ repository }) =>
      repository === null ? "" : repositoryName(repository),
    );
    for (const [name, copies] of byName) {
      const result = yield* Effect.gen(function* () {
        const changed: string[] = [];
        let shared = previous?.saved.find((work) => work.repository === name)?.path;
        for (const { path: cwd } of copies) {
          const isChanged =
            (yield* read(cwd, ["status", "--porcelain"])) !== "" ||
            (yield* read(cwd, [
              "log",
              "-1",
              "--format=%H",
              "HEAD",
              "--not",
              "--remotes=origin",
            ])) !== "";
          if (isChanged) changed.push(cwd);
          const branch = yield* read(cwd, ["branch", "--show-current"]);
          if (branch === WorkBackup.workBranch(threadId)) shared ??= cwd;
        }
        // Once another machine has a copy, finishing the work here is news for it as well.
        if (changed.length === 0 && shared !== undefined) changed.push(shared);
        if (changed.length === 0) return "finished";
        // A thread has one backup per repository, so a second copy would replace the first.
        if (changed.length > 1) return "left";
        const cwd = changed[0]!;
        const checkpointRef = WorkBackup.workSnapshotRef(threadId);
        yield* checkpoints.captureCheckpoint({ cwd, checkpointRef });
        const names = input.names;
        const work = { cwd, checkpointRef, threadId, names, owners, excluded };
        return (yield* backup.save(work)).status === "saved" ? { path: cwd } : "left";
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("unfinished work backup failed", { threadId, name, cause }).pipe(
            Effect.as("left" as const),
          ),
        ),
      );
      if (result === "left") left.push(name);
      else if (result !== "finished") saved.push({ repository: name, path: result.path });
    }
    return { stays: null, saved, left };
  });

  return FolderWork.of({ inspect, findClones, save });
});

export const layer = Layer.effect(FolderWork, make);
