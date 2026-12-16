import type { CheckpointRef, GitCommandError, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type * as PlatformError from "effect/PlatformError";
import * as Base64Url from "effect/encoding/Base64Url";

import * as ProcessRunner from "../processRunner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";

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

/** Outside refs/heads, so it is not a branch, starts no CI and opens no pull request. */
export const workBackupRef = (threadId: ThreadId) =>
  `refs/screddy/backup/${Base64Url.encode(threadId)}`;

/** "Acme-1", "acme 1" and "ACME_1" are the same name. */
const comparable = (value: string) => value.toLowerCase().replace(/[-_\s]/g, "");

/** Saves a thread's unfinished work where another machine can fetch it. */
export class WorkBackup extends Context.Service<
  WorkBackup,
  {
    readonly save: (input: {
      readonly cwd: string;
      readonly checkpointRef: CheckpointRef;
      readonly threadId: ThreadId;
      /** Where the work belongs: titles and folders that may hold an excluded name. */
      readonly names: ReadonlyArray<string>;
      readonly owners: ReadonlyArray<string>;
      readonly excluded: ReadonlyArray<string> | null;
    }) => Effect.Effect<
      WorkBackupResult,
      GitCommandError | ProcessRunner.ProcessRunError | PlatformError.PlatformError
    >;
  }
>()("t3/workBackup/WorkBackup") {}

const skipped = (reason: string): WorkBackupResult => ({ status: "skipped", reason });

/** Owner and name, only for a plain github.com remote. */
function githubRepository(remoteUrl: string): { owner: string; name: string } | null {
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

  const save: WorkBackup["Service"]["save"] = Effect.fn("WorkBackup.save")(function* (input) {
    const run = (
      args: ReadonlyArray<string>,
      options: Partial<GitVcsDriver.ExecuteGitInput> = {},
    ) => git.execute({ operation: "WorkBackup.save", cwd: input.cwd, args, ...options });
    const read = (key: string) =>
      run(["config", "--get-all", key], { allowNonZeroExit: true }).pipe(
        Effect.map((result) => result.stdout.split("\n").filter((line) => line !== "")),
      );

    if (input.excluded === null) {
      return skipped("This machine's settings do not say which work must stay on it.");
    }
    // A push goes to pushurl when one is set, so that is the address to judge.
    const pushUrls = yield* read("remote.origin.pushurl");
    const urls = pushUrls.length > 0 ? pushUrls : yield* read("remote.origin.url");
    const repository = urls.length === 1 ? githubRepository(urls[0]!) : null;
    const owner = repository?.owner.toLowerCase();
    if (!repository || !input.owners.some((allowed) => allowed.toLowerCase() === owner)) {
      return skipped("The repository's owner is not on this machine's allowed list.");
    }
    const root = (yield* run(["rev-parse", "--show-toplevel"])).stdout.trim();
    const names = [repository.name, root, input.cwd, ...input.names].map(comparable);
    const excluded = input.excluded.map(comparable).filter((name) => name !== "");
    if (excluded.some((name) => names.some((value) => value.includes(name)))) {
      return skipped("This work is on the machine's excluded list.");
    }

    const base = (yield* run(["rev-parse", "--verify", "--quiet", `${input.checkpointRef}^1`], {
      allowNonZeroExit: true,
    })).stdout.trim();
    if (base === "") return skipped("The repository has no commits yet.");

    const visibility = yield* processRunner.run({
      command: "gh",
      args: ["api", `repos/${repository.owner}/${repository.name}`, "--jq", ".private"],
      timeout: "30 seconds",
    });
    // Anyone can fetch any ref of a public repository, so only a clear yes continues.
    if (visibility.code !== 0 || visibility.stdout.trim() !== "true") {
      return skipped("The repository is public, or GitHub did not confirm that it is private.");
    }

    const changed = yield* run([
      "diff",
      "--name-only",
      "-z",
      "--no-renames",
      base,
      input.checkpointRef,
    ]);
    if (changed.stdoutTruncated) return skipped("Too many files changed to check for secrets.");
    const secretFiles = (names: string) =>
      names
        .split("\0")
        .filter((file) => SECRET_FILES.some((pattern) => pattern.test(path.basename(file))));
    const withheld = secretFiles(changed.stdout);
    // The backup carries its parent commits, so a secret in one of them would go up too.
    const unpushed = yield* run([
      "log",
      "--format=",
      "--name-only",
      "-z",
      base,
      "--not",
      "--remotes=origin",
    ]);
    if (unpushed.stdoutTruncated || secretFiles(unpushed.stdout).length > 0) {
      return skipped("A commit that was never pushed has a file that usually holds secrets.");
    }

    const commit = yield* Effect.scoped(
      Effect.gen(function* () {
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-work-backup-" });
        const env = {
          GIT_INDEX_FILE: path.join(directory, "index"),
          GIT_AUTHOR_NAME: "T3 Code",
          GIT_AUTHOR_EMAIL: "t3code@users.noreply.github.com",
          GIT_COMMITTER_NAME: "T3 Code",
          GIT_COMMITTER_EMAIL: "t3code@users.noreply.github.com",
        };
        yield* run(["read-tree", input.checkpointRef], { env });
        if (withheld.length > 0) {
          yield* run(
            ["reset", "--quiet", base, "--", ...withheld.map((file) => `:(top,literal)${file}`)],
            { cwd: root, env },
          );
        }
        const tree = (yield* run(["write-tree"], { env })).stdout.trim();
        const message = [
          "Unfinished work, saved automatically",
          "",
          `Thread: ${input.threadId}`,
          ...withheld.map((file) => `Not included: ${file}`),
        ].join("\n");
        return (yield* run(["commit-tree", tree, "-p", base, "-F", "-"], {
          env,
          stdin: message,
        })).stdout.trim();
      }),
    );

    // Only this thread writes this ref, so replacing it cannot lose anyone else's work.
    yield* run(["push", "--quiet", "origin", `+${commit}:${workBackupRef(input.threadId)}`], {
      env: { GIT_TERMINAL_PROMPT: "0" },
      timeoutMs: 120_000,
    });
    return { status: "saved", commit, withheld };
  });

  return WorkBackup.of({ save });
});

export const layer = Layer.effect(WorkBackup, make);
