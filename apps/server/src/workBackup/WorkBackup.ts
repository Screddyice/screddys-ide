import { CheckpointRef, type GitCommandError, type ThreadId } from "@t3tools/contracts";
import { type CrossMachinePolicy, whyWorkStays } from "@t3tools/shared/crossMachineWork";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Base64Url from "effect/encoding/Base64Url";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import type { CheckpointStoreError } from "../checkpointing/Errors.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

const CONTINUES = "Continues: ";
const SECRET_FILES = [
  /^\.env(?!\.(?:example|sample|template)$)(?:\..+)?$/i,
  /\.(?:pem|key|p12|pfx|jks|keystore|kdbx|tfstate)$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)$/i,
  /^\.(?:npmrc|pypirc|netrc|pgpass)$/i,
  /^(?:credentials|service[-_]?account.*)\.json$/i,
  /^secrets?\.(?:json|ya?ml|toml)$/i,
];

export type WorkBackupResult =
  | {
      readonly status: "saved";
      readonly commit: string;
      /** Changed files that stayed on this machine because they usually hold secrets. */
      readonly withheld: ReadonlyArray<string>;
    }
  | { readonly status: "skipped"; readonly reason: string };

export type WorkReceiveResult =
  /** The checkout now holds the other machine's work. */
  | { readonly status: "received"; readonly commit: string }
  /** Nothing new since the last time. */
  | { readonly status: "current"; readonly commit: string }
  | { readonly status: "missing" }
  /** Both machines changed, or the change cannot be applied safely. Nothing was touched. */
  | { readonly status: "diverged"; readonly reason: string }
  | { readonly status: "skipped"; readonly reason: string };

export type WorkOpenResult =
  | (Extract<WorkReceiveResult, { status: "received" }> & {
      readonly worktreePath: string;
      readonly branch: string;
    })
  | Exclude<WorkReceiveResult, { status: "received" | "current" }>;

/** Which work may cross between machines, and the names that decide it. */
interface WorkPolicy extends CrossMachinePolicy {
  /** Where the work belongs: titles and folders that may hold an excluded name. */
  readonly names: ReadonlyArray<string>;
}

interface WorkToReceive extends WorkPolicy {
  readonly cwd: string;
  readonly from: ThreadId;
  readonly threadId: ThreadId;
}

const backupKey = (threadId: ThreadId) => Base64Url.encode(threadId);
/** Outside refs/heads, so it is not a branch, starts no CI and opens no pull request. */
export const workBackupRef = (threadId: ThreadId) => `refs/screddy/backup/${backupKey(threadId)}`;
/** Local only: the backup this machine's thread last took over. */
const receivedRef = (threadId: ThreadId) => `refs/screddy/received/${backupKey(threadId)}`;
export const workSnapshotRef = (threadId: ThreadId) =>
  CheckpointRef.make(`refs/screddy/snapshot/${backupKey(threadId)}`);

/** The branch another machine's work is opened on. */
export const workBranch = (threadId: ThreadId) =>
  `screddy/${backupKey(threadId).slice(-12).toLowerCase()}`;

type WorkBackupError =
  | CheckpointStoreError
  | GitCommandError
  | ProcessRunner.ProcessRunError
  | PlatformError.PlatformError;

/** Saves a thread's unfinished work where another machine can fetch it, and takes it over there. */
export class WorkBackup extends Context.Service<
  WorkBackup,
  {
    readonly save: (
      input: WorkPolicy & {
        readonly cwd: string;
        readonly checkpointRef: CheckpointRef;
        readonly threadId: ThreadId;
      },
    ) => Effect.Effect<WorkBackupResult, WorkBackupError>;
    /**
     * Moves the checkout to the work `from` saved on another machine. It only does so when the
     * checkout still holds what this machine last sent, or nothing of its own.
     */
    readonly receive: (input: WorkToReceive) => Effect.Effect<WorkReceiveResult, WorkBackupError>;
    /** What `receive` would answer, without changing the checkout. */
    readonly check: (input: WorkToReceive) => Effect.Effect<WorkReceiveResult, WorkBackupError>;
    /** Opens the work `from` saved in a new worktree of the repository at `cwd`. */
    readonly open: (input: WorkToReceive) => Effect.Effect<WorkOpenResult, WorkBackupError>;
  }
>()("t3/workBackup/WorkBackup") {}

const STAYS = {
  undecided: "This machine's settings do not say which work must stay on it.",
  owner: "The repository's owner is not on this machine's allowed list.",
  excluded: "This work is on the machine's excluded list.",
};

const skipped = (reason: string) => ({ status: "skipped", reason }) as const;
const diverged = (reason: string) => ({ status: "diverged", reason }) as const;

/** Owner and name, only for a plain github.com remote. */
export function githubRepository(remoteUrl: string): { owner: string; name: string } | null {
  const match =
    /^(?:git@github\.com:|ssh:\/\/git@github\.com\/|https:\/\/(?:[^/@]+@)?github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(
      remoteUrl,
    );
  return match ? { owner: match[1]!, name: match[2]! } : null;
}

export const make = Effect.gen(function* () {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const processRunner = yield* ProcessRunner.ProcessRunner;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const checkpoints = yield* CheckpointStore.CheckpointStore;

  const gitAt =
    (cwd: string) =>
    (args: ReadonlyArray<string>, options: Partial<GitVcsDriver.ExecuteGitInput> = {}) =>
      git.execute({ operation: "WorkBackup", cwd, args, ...options });
  type Run = ReturnType<typeof gitAt>;

  const commitOf = (run: Run, revision: string) =>
    run(["rev-parse", "--verify", "--quiet", `${revision}^{commit}`], {
      allowNonZeroExit: true,
    }).pipe(Effect.map((result) => result.stdout.trim()));

  /** The repository this work belongs to, or why it must stay where it is. */
  const judge = Effect.fn("WorkBackup.judge")(function* (
    run: Run,
    input: WorkPolicy & { readonly cwd: string },
  ) {
    const read = (key: string) =>
      run(["config", "--get-all", key], { allowNonZeroExit: true }).pipe(
        Effect.map((result) => result.stdout.split("\n").filter((line) => line !== "")),
      );
    // A push goes to pushurl when one is set, so that is the address to judge.
    const pushUrls = yield* read("remote.origin.pushurl");
    const urls = pushUrls.length > 0 ? pushUrls : yield* read("remote.origin.url");
    const repository = urls.length === 1 ? githubRepository(urls[0]!) : null;
    const root = (yield* run(["rev-parse", "--show-toplevel"])).stdout.trim();
    const stays = whyWorkStays(input, {
      owner: repository?.owner ?? null,
      names: [repository?.name ?? "", root, input.cwd, ...input.names],
    });
    if (repository === null || stays !== null) {
      return skipped(STAYS[stays ?? "owner"]);
    }
    return { status: "allowed", repository, root } as const;
  });

  const secretFiles = (names: string) =>
    names
      .split("\0")
      .filter((file) => SECRET_FILES.some((pattern) => pattern.test(path.basename(file))));

  /** A commit of a snapshot's files without the secret ones, on the commit it was taken from. */
  const commitSnapshot = Effect.fn("WorkBackup.commitSnapshot")(function* (
    run: Run,
    input: { readonly snapshot: string; readonly root: string; readonly threadId: ThreadId },
  ) {
    const base = yield* commitOf(run, `${input.snapshot}^1`);
    if (base === "") return skipped("The repository has no commits yet.");
    const changed = yield* run(["diff", "--name-only", "-z", "--no-renames", base, input.snapshot]);
    if (changed.stdoutTruncated) return skipped("Too many files changed to check for secrets.");
    const withheld = secretFiles(changed.stdout);
    const received = yield* commitOf(run, receivedRef(input.threadId));
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-work-backup-" });
        const env = {
          GIT_INDEX_FILE: path.join(directory, "index"),
          GIT_AUTHOR_NAME: "T3 Code",
          GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
          GIT_COMMITTER_NAME: "T3 Code",
          GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
        };
        yield* run(["read-tree", input.snapshot], { env });
        if (withheld.length > 0) {
          yield* run(
            ["reset", "--quiet", base, "--", ...withheld.map((file) => `:(top,literal)${file}`)],
            { cwd: input.root, env },
          );
        }
        const tree = (yield* run(["write-tree"], { env })).stdout.trim();
        const message = [
          "Unfinished work, saved automatically",
          "",
          ...withheld.map((file) => `Not included: ${file}`),
          `Thread: ${input.threadId}`,
          ...(received === "" ? [] : [`${CONTINUES}${received}`]),
        ].join("\n");
        const commit = (yield* run(["commit-tree", tree, "-p", base, "-F", "-"], {
          env,
          stdin: message,
        })).stdout.trim();
        return { status: "committed", commit, tree, base, withheld } as const;
      }),
    );
  });

  const save: WorkBackup["Service"]["save"] = Effect.fn("WorkBackup.save")(function* (input) {
    const run = gitAt(input.cwd);
    const allowed = yield* judge(run, input);
    if (allowed.status === "skipped") return allowed;
    const { repository, root } = allowed;

    const visibility = yield* processRunner.run({
      command: "gh",
      args: ["api", `repos/${repository.owner}/${repository.name}`, "--jq", ".private"],
      timeout: "30 seconds",
    });
    // Anyone can fetch any ref of a public repository, so only a clear yes continues.
    if (visibility.code !== 0 || visibility.stdout.trim() !== "true") {
      return skipped("The repository is public, or GitHub did not confirm that it is private.");
    }

    const work = yield* commitSnapshot(run, {
      snapshot: input.checkpointRef,
      root,
      threadId: input.threadId,
    });
    if (work.status === "skipped") return work;
    // The backup carries its parent commits, so a secret in one of them would go up too.
    const unpushed = yield* run([
      "log",
      "--format=",
      "--name-only",
      "-z",
      work.base,
      "--not",
      "--remotes=origin",
    ]);
    if (unpushed.stdoutTruncated || secretFiles(unpushed.stdout).length > 0) {
      return skipped("A commit that was never pushed has a file that usually holds secrets.");
    }

    // Only this thread writes this ref, so replacing it cannot lose anyone else's work.
    yield* run(["push", "--quiet", "origin", `+${work.commit}:${workBackupRef(input.threadId)}`], {
      env: { GIT_TERMINAL_PROMPT: "0" },
      timeoutMs: 120_000,
    });
    return { status: "saved", commit: work.commit, withheld: work.withheld };
  });

  const network = { env: { GIT_TERMINAL_PROMPT: "0" }, timeoutMs: 120_000 };

  /** The other thread's newest backup, fetched; null when it never saved one. */
  const fetchBackup = Effect.fn("WorkBackup.fetchBackup")(function* (run: Run, from: ThreadId) {
    const ref = workBackupRef(from);
    const listed = (yield* run(["ls-remote", "origin", ref], network)).stdout;
    const commit = listed.split("\t")[0]!.trim();
    if (commit === "") return null;
    yield* run(["fetch", "--quiet", "--no-tags", "origin", ref], network);
    return { commit, base: yield* commitOf(run, `${commit}^1`) };
  });

  interface Move {
    readonly root: string;
    readonly threadId: ThreadId;
    readonly head: string;
    readonly shared: string;
    readonly incoming: { readonly commit: string; readonly base: string };
  }

  const findObstacle = Effect.fn("WorkBackup.findObstacle")(function* (input: Move) {
    const run = gitAt(input.root);
    // Git overwrites ignored files without a word, so look before it writes.
    const added = yield* run([
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      "--diff-filter=A",
      input.shared,
      input.incoming.commit,
    ]);
    if (added.stdoutTruncated) return diverged("Too many new files to check for ones in the way.");
    const occupied = yield* Effect.forEach(
      added.stdout.split("\0").filter((file) => file !== ""),
      // Unlike stat, readLink also notices a dangling link and a file where a folder should go.
      (file) =>
        fileSystem.readLink(path.join(input.root, file)).pipe(
          Effect.as(true),
          Effect.catch((error) => Effect.succeed(error.reason._tag !== "NotFound")),
        ),
      { concurrency: 16 },
    );
    return occupied.includes(true)
      ? diverged("A file here is in the way of the other machine's work.")
      : null;
  });

  /** Moves a checkout that holds exactly `shared` to `incoming`, or changes nothing. */
  const apply = Effect.fn("WorkBackup.apply")(function* (input: Move) {
    const run = gitAt(input.root);
    const obstacle = yield* findObstacle(input);
    if (obstacle !== null) return obstacle;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-work-receive-" });
    const index = (yield* run([
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    ])).stdout.trim();
    const saved = path.join(directory, "index");
    yield* fileSystem.copyFile(index, saved);
    yield* run(["read-tree", input.shared]);
    yield* run(["update-index", "-q", "--refresh"], { allowNonZeroExit: true });
    // Git checks every tracked file before it writes one, so a late local change stops this.
    const applied = yield* run(["read-tree", "-m", "-u", input.shared, input.incoming.commit], {
      allowNonZeroExit: true,
    });
    if (applied.exitCode !== 0) {
      yield* fileSystem.copyFile(saved, index);
      return diverged("A file here is in the way of the other machine's work.");
    }
    yield* run(["update-ref", "-m", "take over work", "HEAD", input.incoming.base, input.head]);
    yield* run(["reset", "--quiet"]);
    yield* run(["update-ref", receivedRef(input.threadId), input.incoming.commit]);
    return { status: "received", commit: input.incoming.commit } as const;
  }, Effect.scoped);

  const plan = Effect.fn("WorkBackup.plan")(function* (input: WorkToReceive) {
    const run = gitAt(input.cwd);
    const allowed = yield* judge(run, input);
    if (allowed.status === "skipped") return allowed;
    const incoming = yield* fetchBackup(run, input.from);
    if (incoming === null) return { status: "missing" } as const;
    if ((yield* commitOf(run, receivedRef(input.threadId))) === incoming.commit) {
      return { status: "current", commit: incoming.commit } as const;
    }

    const snapshot = workSnapshotRef(input.threadId);
    yield* checkpoints.captureCheckpoint({ cwd: allowed.root, checkpointRef: snapshot });
    const here = yield* commitSnapshot(run, {
      snapshot,
      root: allowed.root,
      threadId: input.threadId,
    });
    if (here.status === "skipped") return here;

    // This checkout may only move on from work the other machine already had: what it was sent
    // from here, what it sent here, or, when nothing was exchanged yet, the plain commit.
    const continues = (yield* run(["log", "-1", "--format=%B", incoming.commit])).stdout
      .split("\n")
      .findLast((line) => line.startsWith(CONTINUES))
      ?.slice(CONTINUES.length);
    const exchanged = [
      continues ? yield* commitOf(run, continues) : "",
      yield* commitOf(run, receivedRef(input.threadId)),
    ].filter((commit) => commit !== "");
    if (continues && exchanged.length === 0) {
      return diverged("The work both machines last shared is gone from here.");
    }
    let shared: string | null = null;
    for (const commit of exchanged.length > 0 ? exchanged : [here.base]) {
      const tree = (yield* run(["rev-parse", `${commit}^{tree}`])).stdout.trim();
      if (tree === here.tree) shared = commit;
    }
    if (shared === null) return diverged("Its files also changed while the work was elsewhere.");
    const forward = yield* run(["merge-base", "--is-ancestor", here.base, incoming.base], {
      allowNonZeroExit: true,
    });
    if (forward.exitCode !== 0) {
      return diverged("The commits here are not part of the other machine's work.");
    }
    const { threadId } = input;
    const move: Move = { root: allowed.root, threadId, head: here.base, shared, incoming };
    return { status: "ready", move } as const;
  });

  const receive: WorkBackup["Service"]["receive"] = Effect.fn("WorkBackup.receive")(
    function* (input) {
      const planned = yield* plan(input);
      return planned.status === "ready" ? yield* apply(planned.move) : planned;
    },
  );

  const check: WorkBackup["Service"]["check"] = Effect.fn("WorkBackup.check")(function* (input) {
    const planned = yield* plan(input);
    if (planned.status !== "ready") return planned;
    const { commit } = planned.move.incoming;
    return (yield* findObstacle(planned.move)) ?? { status: "received", commit };
  });

  const open: WorkBackup["Service"]["open"] = Effect.fn("WorkBackup.open")(function* (input) {
    const run = gitAt(input.cwd);
    const allowed = yield* judge(run, input);
    if (allowed.status === "skipped") return allowed;
    const branch = workBranch(input.threadId);
    // The same request can arrive twice when a phone loses the answer.
    const opened = (yield* run(["worktree", "list", "--porcelain", "-z"])).stdout
      .split("\0\0")
      .map((entry) => entry.split("\0"))
      .find((lines) => lines.includes(`branch refs/heads/${branch}`))
      ?.find((line) => line.startsWith("worktree "))
      ?.slice("worktree ".length);
    if (opened !== undefined) {
      const again = yield* receive({ ...input, cwd: opened });
      return again.status === "received" || again.status === "current"
        ? { status: "received", commit: again.commit, worktreePath: opened, branch }
        : again;
    }
    const incoming = yield* fetchBackup(run, input.from);
    if (incoming === null) return { status: "missing" };
    const { worktree } = yield* git.createWorktree({
      cwd: input.cwd,
      refName: incoming.base,
      newRefName: branch,
      path: null,
    });
    const result = yield* apply({
      root: worktree.path,
      threadId: input.threadId,
      head: incoming.base,
      shared: incoming.base,
      incoming,
    });
    return result.status === "received"
      ? { ...result, worktreePath: worktree.path, branch }
      : result;
  });

  return WorkBackup.of({ save, receive, check, open });
});

export const layer = Layer.effect(WorkBackup, make);
