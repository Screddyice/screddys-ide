import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CheckpointRef, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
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
  const captureAt = (at: string) => shape.checkpoints.captureCheckpoint({ cwd: at, checkpointRef });
  const capture = captureAt(cwd);
  const backup = yield* WorkBackup.make.pipe(
    Effect.provideService(CheckpointStore.CheckpointStore, {
      captureCheckpoint: shape.checkpoints.captureCheckpoint,
    } as CheckpointStore.CheckpointStore["Service"]),
    Effect.provide(
      Layer.mock(ProcessRunner.ProcessRunner)({
        run: () =>
          Effect.sync(() => {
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
  return { cwd, git, remote, remoteGit, write, capture, captureAt, backup, save, refs };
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

  /** The same repository on a second machine, where the thread continues under another id. */
  const twoMachines = Effect.fn("test.twoMachines")(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const mac = yield* fixture();
    yield* mac.git(["push", "origin", "main"]);
    const cwd = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-work-backup-cloud-" });
    yield* mac.git(["clone", mac.remote, cwd]);
    const at = (args: ReadonlyArray<string>) => mac.git(["-C", cwd, ...args]);
    yield* at(["config", "user.name", "Test"]);
    yield* at(["config", "user.email", "test@test.com"]);
    yield* at(["remote", "set-url", "origin", "git@github.com:acme/ide.git"]);
    yield* at(["config", `url.${mac.remote}.insteadOf`, "git@github.com:acme/ide.git"]);
    const policy = { names: ["Thread"], owners: ["acme"], excluded: [] };
    const cloudThread = ThreadId.make("thread-cloud");
    const read = (root: string, name: string) =>
      fileSystem.readFileString(path.join(root, name)).pipe(Effect.orElseSucceed(() => null));
    const cloud = {
      git: at,
      read: (name: string) => read(cwd, name),
      write: (name: string, text: string) => fileSystem.writeFileString(path.join(cwd, name), text),
      receive: mac.backup.receive({ ...policy, cwd, from: threadId, threadId: cloudThread }),
      open: mac.backup.open({ ...policy, cwd, from: threadId, threadId: cloudThread }),
      save: mac
        .captureAt(cwd)
        .pipe(
          Effect.andThen(mac.backup.save({ ...policy, cwd, checkpointRef, threadId: cloudThread })),
        ),
    };
    return {
      mac: {
        ...mac,
        read: (name: string) => read(mac.cwd, name),
        send: mac.capture.pipe(Effect.andThen(mac.save())),
        check: mac.backup.check({ ...policy, cwd: mac.cwd, from: cloudThread, threadId }),
        receive: mac.backup.receive({ ...policy, cwd: mac.cwd, from: cloudThread, threadId }),
      },
      cloud,
    };
  });

  it.effect("carries unfinished work to another machine and back, twice", () =>
    Effect.gen(function* () {
      const { mac, cloud } = yield* twoMachines();
      yield* mac.write("file.txt", "mac commit\n");
      yield* mac.git(["commit", "-am", "mac"]);
      yield* mac.write("file.txt", "mac edit\n");
      yield* mac.write("new.txt", "mac new\n");
      yield* mac.write(".env.local", "KEY=placeholder\n");
      yield* mac.send;

      assert.strictEqual((yield* cloud.receive).status, "received");
      assert.strictEqual(yield* cloud.read("file.txt"), "mac edit\n");
      assert.strictEqual(yield* cloud.git(["log", "-1", "--format=%s"]), "mac");
      assert.strictEqual(yield* cloud.git(["status", "--porcelain"]), "M file.txt\n?? new.txt");
      assert.strictEqual((yield* cloud.receive).status, "current");

      yield* cloud.git(["add", "."]);
      yield* cloud.git(["commit", "-m", "cloud"]);
      yield* cloud.git(["rm", "-q", "new.txt"]);
      yield* cloud.write("file.txt", "cloud edit\n");
      yield* cloud.save;

      assert.strictEqual((yield* mac.check).status, "received");
      assert.strictEqual(yield* mac.read("file.txt"), "mac edit\n");
      assert.strictEqual((yield* mac.receive).status, "received");
      assert.strictEqual(yield* mac.read("file.txt"), "cloud edit\n");
      assert.isNull(yield* mac.read("new.txt"));
      assert.strictEqual(yield* mac.read(".env.local"), "KEY=placeholder\n");
      assert.strictEqual(yield* mac.git(["log", "-1", "--format=%s"]), "cloud");
      assert.strictEqual(yield* mac.git(["branch", "--show-current"]), "main");

      yield* mac.write("file.txt", "mac again\n");
      yield* mac.send;
      assert.strictEqual((yield* cloud.receive).status, "received");
      assert.strictEqual(yield* cloud.read("file.txt"), "mac again\n");
    }).pipe(Effect.scoped),
  );

  it.effect("keeps receiving while only the other machine works", () =>
    Effect.gen(function* () {
      const { mac, cloud } = yield* twoMachines();
      yield* mac.write("file.txt", "mac 1\n");
      yield* mac.send;
      assert.strictEqual((yield* cloud.receive).status, "received");
      yield* mac.write("file.txt", "mac 2\n");
      yield* mac.send;
      assert.strictEqual((yield* cloud.receive).status, "received");
      assert.strictEqual(yield* cloud.read("file.txt"), "mac 2\n");

      yield* cloud.write("file.txt", "cloud 1\n");
      yield* cloud.save;
      assert.strictEqual((yield* mac.receive).status, "received");
      yield* cloud.write("file.txt", "cloud 2\n");
      yield* cloud.save;
      assert.strictEqual((yield* mac.receive).status, "received");
      assert.strictEqual(yield* mac.read("file.txt"), "cloud 2\n");
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { name: "an uncommitted edit", change: "edit" },
    { name: "a new file", change: "new" },
    { name: "a commit", change: "commit" },
  ])("changes nothing when both machines moved on: $name", ({ change }) =>
    Effect.gen(function* () {
      const { mac, cloud } = yield* twoMachines();
      yield* mac.write("file.txt", "mac edit\n");
      yield* mac.send;
      yield* cloud.receive;
      yield* cloud.write("file.txt", "cloud edit\n");
      yield* cloud.save;
      if (change === "edit") yield* mac.write("file.txt", "mac kept going\n");
      if (change === "new") yield* mac.write("other.txt", "mac only\n");
      if (change === "commit") yield* mac.git(["commit", "-am", "mac kept going"]);
      const state = Effect.all([
        mac.git(["status", "--porcelain=v2", "--branch"]),
        mac.read("file.txt"),
      ]);
      const before = yield* state;

      assert.strictEqual((yield* mac.receive).status, "diverged");
      assert.deepEqual(yield* state, before);
    }).pipe(Effect.scoped),
  );

  it.effect("never overwrites a secret file that stayed behind", () =>
    Effect.gen(function* () {
      const { mac, cloud } = yield* twoMachines();
      yield* mac.write(".npmrc", "mac token\n");
      yield* mac.send;
      yield* cloud.receive;
      yield* cloud.write(".npmrc", "cloud version\n");
      yield* cloud.git(["commit", "-am", "change npmrc"]);
      yield* cloud.git(["push", "origin", "HEAD:main"]);
      yield* cloud.save;

      assert.strictEqual((yield* mac.receive).status, "diverged");
      assert.strictEqual(yield* mac.read(".npmrc"), "mac token\n");
    }).pipe(Effect.scoped),
  );

  it.effect("never overwrites an ignored file the other machine committed", () =>
    Effect.gen(function* () {
      const { mac, cloud } = yield* twoMachines();
      yield* mac.write(".gitignore", "notes.txt\n");
      yield* mac.write("notes.txt", "only on the mac\n");
      yield* mac.send;
      yield* cloud.receive;
      yield* cloud.write("notes.txt", "cloud\n");
      yield* cloud.git(["add", "-f", "notes.txt", ".gitignore"]);
      yield* cloud.git(["commit", "-m", "notes"]);
      yield* cloud.save;
      const before = yield* mac.git(["status", "--porcelain=v2", "--branch"]);

      assert.strictEqual((yield* mac.check).status, "diverged");
      assert.strictEqual((yield* mac.receive).status, "diverged");
      assert.strictEqual(yield* mac.read("notes.txt"), "only on the mac\n");
      assert.strictEqual(yield* mac.git(["status", "--porcelain=v2", "--branch"]), before);
    }).pipe(Effect.scoped),
  );

  it.effect("opens the work in its own worktree, leaving the other checkout alone", () =>
    Effect.gen(function* () {
      const { mac, cloud } = yield* twoMachines();
      yield* mac.write("file.txt", "mac commit\n");
      yield* mac.git(["commit", "-am", "mac"]);
      yield* mac.write("new.txt", "mac new\n");
      yield* mac.send;
      yield* cloud.write("file.txt", "someone else's work\n");

      const opened = yield* cloud.open;

      assert.strictEqual(opened.status, "received");
      if (opened.status !== "received") return;
      const at = (args: ReadonlyArray<string>) => mac.git(["-C", opened.worktreePath, ...args]);
      assert.strictEqual(yield* at(["status", "--porcelain"]), "?? new.txt");
      assert.strictEqual(yield* at(["log", "-1", "--format=%s"]), "mac");
      assert.strictEqual(yield* at(["branch", "--show-current"]), opened.branch);
      // A phone that lost the answer asks again.
      assert.deepEqual(yield* cloud.open, opened);
      assert.strictEqual(yield* cloud.read("file.txt"), "someone else's work\n");
    }).pipe(Effect.scoped),
  );

  it.effect("says when there is no backup to receive", () =>
    Effect.gen(function* () {
      const { cloud } = yield* twoMachines();
      assert.strictEqual((yield* cloud.receive).status, "missing");
      assert.strictEqual((yield* cloud.open).status, "missing");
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
