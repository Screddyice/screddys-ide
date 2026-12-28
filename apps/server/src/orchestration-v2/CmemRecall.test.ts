// @effect-diagnostics nodeBuiltinImport:off -- use an isolated native SQLite fixture with synchronous cleanup.
import { assert, it } from "@effect/vitest";
import { ProviderDriverKind } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { recallCmem } from "./CmemRecall.ts";

it.effect.skipIf(!NodeFS.existsSync("/usr/bin/sqlite3"))(
  "reads only the latest eligible local session summary and tolerates an absent database",
  () =>
    Effect.gen(function* () {
      const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ide-recall-"));
      try {
        const file = NodePath.join(dir, "memory.db");
        const driver = ProviderDriverKind.make("codex");
        const thread = {
          driver,
          createdAt: DateTime.makeUnsafe(10),
          nativeThreadRef: { strength: "strong" as const, driver, nativeId: "one" },
        };
        const read = (cwd: string) => recallCmem(thread, cwd, 30, file);
        assert.equal(yield* read("/repo"), "");
        const db = new NodeSqlite.DatabaseSync(file);
        try {
          db.exec(`CREATE TABLE sdk_sessions(memory_session_id,project,content_session_id,platform_source,cwd);
        CREATE TABLE session_summaries(id,memory_session_id,project,completed,next_steps,merged_into_project,created_at_epoch);
        INSERT INTO sdk_sessions VALUES ('a','p','one','codex','/repo'),('b','p','one','claude','/repo'),('c','p','other','codex','/repo');
        INSERT INTO session_summaries VALUES (1,'a','p','old',null,null,5),(2,'a','p','ok','follow up',null,20),(3,'b','p','other driver',null,null,25),(4,'c','p','other thread',null,null,26),(5,'a','p','future',null,null,40),(6,'a','q','other project',null,null,28),(7,'a','p','merged',null,'other',29);`);
        } finally {
          db.close();
        }
        assert.deepEqual(JSON.parse(yield* read("/repo")), { completed: "ok", next: "follow up" });
        assert.equal(yield* read("/repo' OR 1=1 --"), "");
      } finally {
        NodeFS.rmSync(dir, { recursive: true, force: true });
      }
    }),
);
