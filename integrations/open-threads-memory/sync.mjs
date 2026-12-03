#!/usr/bin/env node
// Writes the names of the open and most recently used threads in Screddy's IDE to ClaudeMem, so they
// can be read from another device while this one is off (see the README).
//   node integrations/open-threads-memory/sync.mjs [--dry-run] [--base-dir <IDE data folder>]
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { memoryFields, openThreads, recentThreads } from "./threads.mjs";

const LIST = "screddy-ide-open-threads";
const home = NodeOS.homedir();
const baseDirFlag = process.argv.indexOf("--base-dir");
const baseDir =
  baseDirFlag > 0 && process.argv[baseDirFlag + 1]
    ? process.argv[baseDirFlag + 1]
    : NodePath.join(home, ".screddys-ide");
const databasePath = NodePath.join(baseDir, "userdata", "statev2.sqlite");

function workerPort() {
  try {
    const settings = JSON.parse(
      NodeFS.readFileSync(NodePath.join(home, ".claude-mem", "settings.json"), "utf8"),
    );
    return Number(settings.CLAUDE_MEM_WORKER_PORT) || 37701;
  } catch {
    return 37701;
  }
}

function readRows() {
  // Read-only: this is the IDE's live database and nothing here may change it.
  const database = new NodeSqlite.DatabaseSync(databasePath, { readOnly: true });
  try {
    return database
      .prepare(
        `select t.title as title, t.updated_at as updatedAt, t.payload_json as payloadJson,
                p.title as projectTitle
           from orchestration_v2_projection_threads t
           left join projection_projects p on p.project_id = t.project_id
          where t.archived_at is null and t.deleted_at is null`,
      )
      .all();
  } finally {
    database.close();
  }
}

const rows = readRows();
const fields = memoryFields(
  { open: openThreads(rows), recent: recentThreads(rows) },
  { hub: NodeOS.hostname(), now: new Date().toISOString() },
);

if (process.argv.includes("--dry-run")) {
  console.log(fields);
} else {
  // `cwd` picks the ClaudeMem project; the home folder keeps it with the rest of this machine's notes.
  const response = await fetch(`http://127.0.0.1:${workerPort()}/api/work-state/entries`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cwd: home, list: LIST, fields }),
  });
  if (!response.ok) {
    throw new Error(`ClaudeMem refused the write (${response.status}): ${await response.text()}`);
  }
  console.log(
    `Saved ${fields.open_thread_count} open and ${fields.recent_threads.split("\n").filter(Boolean).length} recent thread names to ClaudeMem list "${LIST}".`,
  );
}
