import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ThreadId, type ThreadFolderWork } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as FolderWork from "./FolderWork.ts";
import * as WorkBackup from "./WorkBackup.ts";

const layerGit = GitVcsDriver.layer.pipe(
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-folder-work-" })),
  Layer.provideMerge(VcsProcess.layer),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);
const threadId = ThreadId.make("thread-1");
const command = (input: string, output = "") => ({ type: "command_execution", input, output });

/** A folder with one repository per entry of `repositories`, from path to GitHub name. */
const fixture = Effect.fn("test.folderWorkFixture")(function* (
  repositories: Readonly<Record<string, string>>,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const driver = yield* GitVcsDriver.GitVcsDriver;
  const root = yield* fileSystem.makeTempDirectoryScoped({ prefix: "t3-folder-work-src-" });
  const gitIn = (folder: string, ...args: ReadonlyArray<string>) =>
    driver.execute({ operation: "folder-work-test", cwd: path.join(root, folder), args });
  for (const [folder, name] of Object.entries(repositories)) {
    yield* fileSystem.makeDirectory(path.join(root, folder), { recursive: true });
    const git = (...args: ReadonlyArray<string>) => gitIn(folder, ...args);
    yield* git("init", "-b", "main");
    yield* git("config", "user.name", "Test");
    yield* git("config", "user.email", "test@test.com");
    yield* git("remote", "add", "origin", `git@github.com:${name}.git`);
    yield* git("commit", "--allow-empty", "-m", "initial");
    yield* git("update-ref", "refs/remotes/origin/main", "HEAD");
  }
  const edit = (folder: string) =>
    fileSystem.writeFileString(path.join(root, folder, "new.txt"), "new\n");
  const save = Effect.fnUntraced(function* (options: {
    readonly items?: ReadonlyArray<object>;
    readonly helperItems?: ReadonlyArray<object>;
    readonly said?: string;
    readonly previous?: ThreadFolderWork;
    readonly excluded?: null;
  }) {
    const uploads: string[] = [];
    const service = yield* FolderWork.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(CheckpointStore.CheckpointStore)({ captureCheckpoint: () => Effect.void }),
          Layer.mock(WorkBackup.WorkBackup)({
            save: ({ cwd }) =>
              Effect.sync(() => {
                uploads.push(path.relative(root, cwd));
                return { status: "saved", commit: "c", withheld: [] };
              }),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadRecords: ((id: string) =>
              Effect.succeed({
                thread: { folderWork: options.previous },
                messages: [{ text: options.said ?? "" }],
                turnItems: id === "helper" ? options.helperItems : (options.items ?? []),
                subagents:
                  options.helperItems && id !== "helper" ? [{ childThreadId: "helper" }] : [],
              })) as never,
          }),
        ),
      ),
    );
    const result = yield* service.save({
      threadId,
      root,
      names: ["Projects", "Fix the thing"],
      owners: ["acme"],
      excluded: options.excluded === undefined ? ["client9"] : options.excluded,
    });
    return { result, uploads };
  });
  const findClones = FolderWork.make.pipe(
    Effect.flatMap((service) => service.findClones(root)),
    Effect.map((found) => found.map((clone) => path.relative(root, clone.path)).toSorted()),
    Effect.provide(
      Layer.mergeAll(
        Layer.mock(CheckpointStore.CheckpointStore)({}),
        Layer.mock(WorkBackup.WorkBackup)({}),
        Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
      ),
    ),
  );
  return { root, git: gitIn, edit, save, findClones };
});

it.layer(layerGit)("FolderWork", (it) => {
  it.effect("backs up the repositories a thread changed, however it got there", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const f = yield* fixture({
        "org/stepped": "acme/stepped",
        "org/helper": "acme/helper",
        edited: "acme/edited",
        finished: "acme/finished",
        beside: "acme/beside",
        "far/one": "acme/one",
        "far/two": "acme/two",
        listed: "other/listed",
      });
      for (const folder of ["org/stepped", "org/helper", "edited", "beside", "far/two", "listed"])
        yield* f.edit(folder);
      const { result, uploads } = yield* f.save({
        items: [
          command("cd org && ls\ncd stepped", "listed"),
          command("cd edited/src && cat ../../beside/a.txt"),
          command(`cd ${f.root}/far/one && git -C ../two log`),
          { type: "file_change", fileName: `${f.root}/edited/new.txt` },
          { type: "dynamic_tool", input: { path: "finished/a.txt" } },
        ],
        helperItems: [command("git -C org/helper status")],
      });
      assert.deepEqual(uploads.toSorted(), [
        "beside",
        "edited",
        "far/two",
        "org/helper",
        "org/stepped",
      ]);
      assert.deepEqual(
        new Map(result.saved.map((work) => [work.repository, path.relative(f.root, work.path)])),
        new Map([
          ["acme/beside", "beside"],
          ["acme/edited", "edited"],
          ["acme/two", "far/two"],
          ["acme/helper", "org/helper"],
          ["acme/stepped", "org/stepped"],
        ]),
      );
      assert.isNull(result.stays);
    }).pipe(Effect.scoped),
  );

  it.effect("keeps sharing finished work another machine may have an older copy of", () =>
    Effect.gen(function* () {
      const f = yield* fixture({ ide: "acme/ide", copy: "acme/ide", taken: "acme/taken" });
      const items = [command("ls ide/ copy/ taken/")];
      const saved = [{ repository: "acme/ide", path: `${f.root}/copy` }];
      yield* f.git("taken", "switch", "-c", WorkBackup.workBranch(threadId));
      const { uploads } = yield* f.save({ items, previous: { stays: null, saved, left: [] } });
      assert.deepEqual(uploads, ["copy", "taken"]);
    }).pipe(Effect.scoped),
  );

  it.effect("finds the clones in a folder, but not the worktrees made from them", () =>
    Effect.gen(function* () {
      const f = yield* fixture({ "org/ide": "acme/ide", site: "acme/site" });
      yield* f.git("org/ide", "worktree", "add", "-b", "copy", `${f.root}/copies/ide`);
      assert.deepEqual(yield* f.findClones, ["org/ide", "site"]);
    }).pipe(Effect.scoped),
  );

  it.effect("does not let two changed copies of a repository replace each other's backup", () =>
    Effect.gen(function* () {
      const f = yield* fixture({ one: "acme/ide", two: "acme/ide" });
      yield* f.edit("one");
      yield* f.edit("two");
      const { result, uploads } = yield* f.save({ items: [command("diff one/a two/a")] });
      assert.deepEqual(uploads, []);
      assert.deepEqual(result, { stays: null, saved: [], left: ["acme/ide"] });
    }).pipe(Effect.scoped),
  );

  it.effect.each([
    { name: "a message names excluded work", said: "Look at CLIENT-9 next", why: "mentions work" },
    { name: "a command names it", items: [command("ls ../client_9")], why: "mentions work" },
    { name: "another owner's repository", items: [command("cat other/a")], why: "someone/other" },
    { name: "nobody said what must stay", excluded: null, why: "do not say" },
  ])("uploads nothing when $name", ({ name: _name, why, ...options }) =>
    Effect.gen(function* () {
      const f = yield* fixture({ ide: "acme/ide", other: "someone/other" });
      yield* f.edit("ide");
      const items = [command("cd ide"), ...(options.items ?? [])];
      const { result, uploads } = yield* f.save({ ...options, items });
      assert.include(result.stays ?? "", why);
      assert.deepEqual(uploads, []);
    }).pipe(Effect.scoped),
  );
});
