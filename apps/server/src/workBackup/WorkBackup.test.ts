import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CheckpointRef, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as WorkBackup from "./WorkBackup.ts";

const layerGit = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-work-backup-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

const threadId = ThreadId.make("thread-1");
const checkpointRef = CheckpointRef.make("refs/t3/checkpoints/test");
const backupRef = WorkBackup.workBackupRef(threadId);

/** A checkout whose GitHub origin is really a local bare repository. */
const fixture = Effect.fn("test.workBackupFixture")(function* (
  options: { readonly repository?: string; readonly private?: string } = {},
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-work-backup-src-" });
  const remote = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-work-backup-remote-" });
  const git = (args: ReadonlyArray<string>) =>
    driver
      .execute({ operation: "work-backup-test", cwd, args })
      .pipe(Effect.map((result) => result.stdout.trim()));
  const remoteGit = (args: ReadonlyArray<string>) => git([`--git-dir=${remote}`, ...args]);
  const write = (name: string, text: string) =>
    fileSystem.writeFileString(path.join(cwd, name), text);
  const repository = options.repository ?? "acme/ide";
  yield* git(["init", "--bare", remote]);
  yield* git(["init", "-b", "main"]);
  yield* git(["config", "user.name", "Test"]);
  yield* git(["config", "user.email", "test@test.com"]);
  yield* git(["remote", "add", "origin", `git@github.com:${repository}.git`]);
  yield* git(["config", `url.${remote}.insteadOf`, `git@github.com:${repository}.git`]);
  yield* write("file.txt", "initial\n");
  yield* write(".npmrc", "registry=https://example.test\n");
  yield* git(["add", "."]);
  yield* git(["commit", "-m", "initial"]);
  yield* git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
  const shape = yield* GitVcsDriver.makeVcsDriverShape();
  const capture = shape.checkpoints.captureCheckpoint({ cwd, checkpointRef });
  const lookups: Array<ReadonlyArray<string>> = [];
  const backup = yield* WorkBackup.make.pipe(
    Effect.provide(
      Layer.mock(ProcessRunner.ProcessRunner)({
        run: (input) =>
          Effect.sync(() => {
            lookups.push([input.command, ...input.args]);
            return {
              stdout: options.private ?? "true\n",
              stderr: "",
              code: ChildProcessSpawner.ExitCode(0),
              timedOut: false,
              stdoutTruncated: false,
              stderrTruncated: false,
              stdoutInvalidUtf8: false,
              stderrInvalidUtf8: false,
            };
          }),
      }),
    ),
  );
  const save = (
    options: { readonly title?: string; readonly excluded?: ReadonlyArray<string> | null } = {},
  ) =>
    backup.save({
      cwd,
      checkpointRef,
      threadId,
      names: [options.title ?? "Fix the thing"],
      owners: ["Acme", "Other-Org"],
      excluded: options.excluded === undefined ? ["client9"] : options.excluded,
    });
  const refs = remoteGit(["for-each-ref", "--format=%(refname)"]);
  return { cwd, git, remote, remoteGit, write, capture, save, refs, lookups };
});

it.layer(layerGit)("WorkBackup", (it) => {
  it.effect("saves commits and uncommitted work without touching the checkout", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.write("file.txt", "committed here only\n");
      yield* f.git(["commit", "-am", "local"]);
      yield* f.write("file.txt", "staged\n");
      yield* f.git(["add", "file.txt"]);
      yield* f.write("new.txt", "untracked\n");
      const state = Effect.all([
        f.git(["status", "--porcelain=v2", "--branch"]),
        f.git(["rev-parse", "HEAD"]),
        f.git(["for-each-ref", "refs/heads"]),
      ]);
      yield* f.capture;
      const before = yield* state;

      const result = yield* f.save();

      assert.strictEqual(result.status, "saved");
      assert.deepEqual(yield* state, before);
      assert.strictEqual(yield* f.refs, backupRef);
      assert.strictEqual(yield* f.remoteGit(["show", `${backupRef}:file.txt`]), "staged");
      assert.strictEqual(yield* f.remoteGit(["show", `${backupRef}:new.txt`]), "untracked");
      assert.strictEqual(yield* f.remoteGit(["rev-parse", `${backupRef}^`]), before[1]);
    }).pipe(Effect.scoped),
  );

  it.effect("replaces the last backup, even after history was rewritten", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.write("file.txt", "first\n");
      yield* f.git(["commit", "-am", "local"]);
      yield* f.capture;
      yield* f.save();
      yield* f.write("file.txt", "second\n");
      yield* f.git(["commit", "--amend", "-am", "rewritten"]);
      yield* f.capture;

      assert.strictEqual((yield* f.save()).status, "saved");
      assert.strictEqual(yield* f.refs, backupRef);
      assert.strictEqual(yield* f.remoteGit(["show", `${backupRef}:file.txt`]), "second");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps files that usually hold secrets on this machine", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.write(".env.local", "KEY=placeholder\n");
      yield* f.write(".env.example", "KEY=\n");
      yield* f.write("server.pem", "placeholder\n");
      yield* f.write(".npmrc", "changed\n");
      yield* f.capture;

      const result = yield* f.save();

      assert.deepEqual(result, {
        status: "saved",
        commit: yield* f.remoteGit(["rev-parse", backupRef]),
        withheld: [".env.local", ".npmrc", "server.pem"],
      });
      assert.deepEqual((yield* f.remoteGit(["ls-tree", "--name-only", backupRef])).split("\n"), [
        ".env.example",
        ".npmrc",
        "file.txt",
      ]);
      assert.strictEqual(
        yield* f.remoteGit(["show", `${backupRef}:.npmrc`]),
        "registry=https://example.test",
      );
    }).pipe(Effect.scoped),
  );

  it.effect("holds back commits that add a secret file and were never pushed", () =>
    Effect.gen(function* () {
      const f = yield* fixture();
      yield* f.write(".env", "KEY=placeholder\n");
      yield* f.git(["add", "."]);
      yield* f.git(["commit", "-m", "add env"]);
      yield* f.git(["rm", "--cached", ".env"]);
      yield* f.git(["commit", "-m", "remove env"]);
      yield* f.capture;

      assert.strictEqual((yield* f.save()).status, "skipped");
      assert.strictEqual(yield* f.refs, "");
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { name: "a public repository", options: { private: "false\n" } },
    { name: "a repository whose visibility is unknown", options: { private: "" } },
    { name: "another owner's repository", options: { repository: "someone/ide" } },
    { name: "an excluded repository", options: { repository: "acme/Client-9-mirror" } },
    {
      name: "excluded work in an ordinary repository",
      options: { repository: "other-org/app" },
      save: { title: "Client 9 plan" },
    },
    { name: "anything before exclusions are set", options: {}, save: { excluded: null } },
  ])("never uploads $name", ({ options, save }) =>
    Effect.gen(function* () {
      const f = yield* fixture(options);
      yield* f.capture;

      assert.strictEqual((yield* f.save(save)).status, "skipped");
      assert.strictEqual(yield* f.refs, "");
    }).pipe(Effect.scoped),
  );

  it.effect("lets the repository's own pre-push hook refuse a backup", () =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const f = yield* fixture();
      const hook = path.join(f.cwd, ".git", "hooks", "pre-push");
      yield* fileSystem.makeDirectory(path.dirname(hook), { recursive: true });
      yield* fileSystem.writeFileString(hook, "#!/bin/sh\nexit 1\n");
      yield* fileSystem.chmod(hook, 0o755);
      yield* f.capture;

      assert.strictEqual((yield* Effect.flip(f.save()))._tag, "GitCommandError");
      assert.strictEqual(yield* f.refs, "");
    }).pipe(Effect.scoped),
  );
});
