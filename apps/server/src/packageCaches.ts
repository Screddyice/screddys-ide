import type { StorageCleanupReportEntry } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Result from "effect/Result";

import * as ProcessRunner from "./processRunner.ts";

// Each tool prunes its own download cache; none of these touch a project, a lockfile or an installed
// environment, so everything they remove downloads again on next use.
const CACHE_TOOLS = [
  { command: "uv", args: ["cache", "prune"] },
  { command: "pnpm", args: ["store", "prune"] },
  { command: "npm", args: ["cache", "verify"] },
] as const;

const UNIT_BYTES: Record<string, number> = {
  B: 1,
  KB: 1e3,
  KIB: 1024,
  MB: 1e6,
  MIB: 1024 ** 2,
  GB: 1e9,
  GIB: 1024 ** 3,
  TB: 1e12,
  TIB: 1024 ** 4,
};

/** Bytes a prune command says it freed, or null when it prints no total. */
export function freedBytesFromOutput(output: string): number | null {
  const npm = /garbage-collected:\s*\d+\s*\((\d+)\s*bytes\)/i.exec(output);
  if (npm) return Number(npm[1]);
  const sized = /removed\s+[\d,]+\s+\w+\s*\(([\d.]+)\s*([KMGT]i?B|B)\)/i.exec(output);
  if (!sized) return null;
  const unit = UNIT_BYTES[sized[2]!.toUpperCase()];
  return unit === undefined ? null : Math.round(Number(sized[1]) * unit);
}

function summary(output: string): string {
  const line = output
    .split(/\r?\n/)
    .map((text) => text.trim())
    .find((text) => /removed|garbage-collected|nothing|no unused/i.test(text));
  return (line ?? "Cache checked").slice(0, 160);
}

const entry = (
  outcome: StorageCleanupReportEntry["outcome"],
  reason: string,
  bytes: number | null,
): StorageCleanupReportEntry => ({
  kind: "cache",
  outcome,
  reason,
  path: null,
  projectPath: null,
  threadId: null,
  threadTitle: null,
  bytes,
  files: null,
});

/** Prunes the uv, pnpm and npm download caches that are installed on this machine. */
export const prunePackageCaches = Effect.fn("StorageCleanup.prunePackageCaches")(function* (
  runner: Option.Option<ProcessRunner.ProcessRunner["Service"]>,
) {
  if (Option.isNone(runner)) return [];
  const entries: StorageCleanupReportEntry[] = [];
  for (const tool of CACHE_TOOLS) {
    const result = yield* runner.value
      .run({ command: tool.command, args: tool.args, timeout: "15 minutes" })
      .pipe(Effect.result);
    if (Result.isFailure(result)) {
      // A tool that is not installed has no cache to prune.
      if (result.failure._tag === "ProcessSpawnError") continue;
      entries.push(entry("failed", `${tool.command}: ${result.failure.message}`, null));
      continue;
    }
    const output = `${result.success.stdout}\n${result.success.stderr}`;
    if (result.success.code !== 0) {
      entries.push(entry("failed", `${tool.command}: ${summary(output)}`, null));
      continue;
    }
    const bytes = freedBytesFromOutput(output);
    const freed = bytes === null ? /removed\s+[1-9]/i.test(output) : bytes > 0;
    entries.push(entry(freed ? "removed" : "kept", `${tool.command}: ${summary(output)}`, bytes));
  }
  return entries;
});
