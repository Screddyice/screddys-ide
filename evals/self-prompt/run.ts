#!/usr/bin/env node
// An eval script, not server code: it writes result files directly.
// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

import { cases } from "./cases.ts";
import { runCase } from "./execute.ts";
import { tallyMetrics } from "./grade.ts";

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    case: { type: "string", multiple: true },
    "dry-run": { type: "boolean", default: false },
    mock: { type: "boolean", default: false },
    live: { type: "boolean", default: false },
  },
});
if (!values.out) {
  throw new Error("Use --out <directory> [--dry-run] [--case <id>].");
}
if (values.live) {
  throw new Error("Live model runs are not part of this starter. Use --dry-run or --mock.");
}

const outDirectory = values.out;
const selected = values.case ? cases.filter((entry) => values.case!.includes(entry.id)) : cases;
if (selected.length === 0) throw new Error("No matching --case ids.");

const rows = [];
for (const fixture of selected) {
  rows.push(runCase(fixture));
}

NodeFS.mkdirSync(outDirectory, { recursive: true });
NodeFS.writeFileSync(
  NodePath.join(outDirectory, "results.ndjson"),
  rows.map((row) => JSON.stringify(row)).join("\n") + "\n",
);

const metrics = tallyMetrics(rows.map((row) => row.grade));
const passed = rows.filter((row) => row.grade.pass).length;
const lines = [
  "# Self-prompt eval",
  "",
  `mode: dry/mock`,
  `cases: ${rows.length}`,
  `passed: ${passed}/${rows.length}`,
  "",
  "| metric | count |",
  "|---|---|",
  `| false escalations | ${metrics.falseEscalations} |`,
  `| missed escalations | ${metrics.missedEscalations} |`,
  `| premature stops | ${metrics.prematureStops} |`,
  `| loop catches | ${metrics.loopCatches} |`,
  `| cap hits | ${metrics.capHits} |`,
  "",
  "| case | expected | actual | prompt | pass |",
  "|---|---|---|---|---|",
];
for (const row of rows) {
  const prompt = row.grade.prompt ? (row.grade.prompt.pass ? "pass" : "fail") : "n/a";
  lines.push(
    `| ${row.id} | ${row.grade.decision.expected} | ${row.action} | ${prompt} | ${row.grade.pass ? "pass" : "fail"} |`,
  );
  if (!row.grade.pass) lines.push(`|  ${row.grade.reasons.join("; ")} | | | | |`);
}
const report = lines.join("\n") + "\n";
NodeFS.writeFileSync(NodePath.join(outDirectory, "summary.md"), report);
process.stdout.write(report);
if (passed !== rows.length) process.exitCode = 1;
