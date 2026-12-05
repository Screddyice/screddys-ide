#!/usr/bin/env node
// Prints a usage-only copy of Claude Code or Codex transcripts (no prompts, replies or paths).
// No dependencies, so pull.mjs can run it on another machine over ssh:
//   node strip.mjs --strip <claude|codex> <transcript folder> <days>
// Each output line is {"f": "<file, relative to the folder>", "l": "<stripped line or null>"}.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";

// The fields Screddy's usage readers select (claudeUsage.ts, codexUsage.ts); a test keeps them equal.
export const SELECT = {
  claude: {
    type: true,
    timestamp: true,
    requestId: true,
    sessionId: true,
    costUSD: true,
    message: { id: true, model: true, usage: true },
  },
  codex: {
    type: true,
    timestamp: true,
    payload: {
      type: true,
      id: true,
      session_id: true,
      model_provider: true,
      turn_id: true,
      model: true,
      thread_settings: { service_tier: true },
      forked_from_id: true,
      source: { subagent: { thread_spawn: { parent_thread_id: true } } },
      info: { last_token_usage: true, total_token_usage: true },
      usage: true,
    },
  },
};

// A line without one of these cannot change a usage count, so it is never copied.
const MARKERS = {
  claude: ['"usage"'],
  codex: [
    '"token_count"',
    '"token_usage_record"',
    '"turn_context"',
    '"thread_settings_applied"',
    '"session_meta"',
  ],
};

function project(value, select) {
  if (select === true) return value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const kept = {};
  for (const [key, inner] of Object.entries(select)) {
    const picked = project(value[key], inner);
    if (picked !== undefined) kept[key] = picked;
  }
  return Object.keys(kept).length > 0 ? kept : undefined;
}

/** The usage-only form of one transcript line, or null when it carries no usage or cannot be read. */
export function stripLine(provider, line) {
  if (!MARKERS[provider].some((marker) => line.includes(marker))) return null;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    return null;
  }
  const kept = project(record, SELECT[provider]);
  if (kept === undefined) return null;
  // Claude: only assistant lines with a usage block count; a user line quoting "usage" does not.
  if (provider === "claude" && kept.message?.usage === undefined) return null;
  return JSON.stringify(kept);
}

function* transcriptFiles(dir, sinceMs) {
  let entries;
  try {
    entries = NodeFS.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) yield* transcriptFiles(path, sinceMs);
    else if (entry.isFile() && entry.name.endsWith(".jsonl")) {
      try {
        if (NodeFS.statSync(path).mtimeMs >= sinceMs) yield path;
      } catch {
        // Deleted while listing: nothing to copy.
      }
    }
  }
}

async function main([provider, root, days]) {
  if (!(provider in SELECT) || !root || !(Number(days) > 0)) {
    process.stderr.write("usage: strip.mjs --strip <claude|codex> <transcript folder> <days>\n");
    process.exit(2);
  }
  const sinceMs = Date.now() - Number(days) * 86_400_000;
  for (const file of transcriptFiles(root, sinceMs)) {
    const relative = NodePath.relative(root, file);
    // An unchanged file with no usage still gets one frame, so the copy on the other side is emptied.
    process.stdout.write(`${JSON.stringify({ f: relative, l: null })}\n`);
    const lines = NodeReadline.createInterface({ input: NodeFS.createReadStream(file) });
    for await (const line of lines) {
      const stripped = stripLine(provider, line);
      if (stripped !== null)
        process.stdout.write(`${JSON.stringify({ f: relative, l: stripped })}\n`);
    }
  }
}

// Explicit, because the script also arrives over stdin, where there is no file name to compare.
const flag = process.argv.indexOf("--strip");
if (flag >= 0) await main(process.argv.slice(flag + 1));
