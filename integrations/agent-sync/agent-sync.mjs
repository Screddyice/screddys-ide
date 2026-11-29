#!/usr/bin/env node
// Screddy Agent Sync. Claude Code, Codex and Cursor run this from their hooks with the provider
// as the only argument and the hook's JSON on stdin. It appends one line per session or turn
// event to <T3 home>/userdata/agent-sync/<UTC day>.jsonl, which Screddy's Usage page reads.
// It records no prompt or reply text, never blocks the agent, and always exits 0.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const PROVIDERS = new Set(["claude", "codex", "cursor"]);
const EVENTS = new Map([
  ["sessionstart", "sessionStart"],
  ["userpromptsubmit", "promptSubmit"],
  ["beforesubmitprompt", "promptSubmit"],
  ["stop", "stop"],
  ["sessionend", "sessionEnd"],
]);
const MAX_INPUT_BYTES = 1024 * 1024;
const RETENTION_DAYS = 93;
const DAY_FILE = /^(\d{4}-\d{2}-\d{2})\.jsonl$/u;

const text = (value, max) =>
  typeof value === "string" && value.trim() && !/\p{Cc}/u.test(value)
    ? value.trim().slice(0, max)
    : undefined;
const absolutePath = (value) => {
  const path = text(value, 1024);
  return path && NodePath.isAbsolute(path) ? path : undefined;
};

export function syncDirectory(env = process.env) {
  const configured = env.T3CODE_HOME?.trim();
  const home =
    configured && NodePath.isAbsolute(configured)
      ? configured
      : NodePath.join(NodeOS.homedir(), ".screddys-ide");
  return NodePath.join(home, "userdata", "agent-sync");
}

/** The line to record for one hook call, or undefined when the call is not one Screddy tracks. */
export function eventFromHook(provider, input, at) {
  if (!PROVIDERS.has(provider) || input === null || typeof input !== "object") return undefined;
  // Cursor also runs the hooks in ~/.claude/settings.json. Its own hook already records the
  // session, so a Cursor call reaching the Claude Code or Codex hook would count it twice.
  if (provider !== "cursor" && input.cursor_version !== undefined) return undefined;
  const event = EVENTS.get(String(input.hook_event_name ?? "").toLowerCase());
  const sessionId = text(input.session_id ?? input.conversation_id ?? input.thread_id, 200);
  if (!event || !sessionId) return undefined;
  const roots = Array.isArray(input.workspace_roots) ? input.workspace_roots : [];
  const cwd = absolutePath(input.cwd) ?? absolutePath(roots[0]);
  const model = text(input.model, 120);
  const transcriptPath = absolutePath(input.transcript_path);
  return {
    v: 1,
    provider,
    event,
    sessionId,
    at,
    ...(cwd ? { cwd } : {}),
    ...(model ? { model } : {}),
    ...(transcriptPath ? { transcriptPath } : {}),
  };
}

function pruneOldDays(directory, now) {
  const cutoff = new Date(now - RETENTION_DAYS * 86_400_000).toISOString().slice(0, 10);
  for (const name of NodeFS.readdirSync(directory)) {
    const day = DAY_FILE.exec(name)?.[1];
    if (day && day < cutoff) NodeFS.unlinkSync(NodePath.join(directory, name));
  }
}

function main() {
  const provider = process.argv[2];
  // Cursor waits for a JSON answer; an empty object or `continue` leaves the agent untouched.
  const reply = (event) => {
    if (provider !== "cursor") return;
    process.stdout.write(event === "promptSubmit" ? '{"continue":true}\n' : "{}\n");
  };
  let input;
  try {
    if (!process.stdin.isTTY) {
      const raw = NodeFS.readFileSync(0);
      if (raw.length <= MAX_INPUT_BYTES) input = JSON.parse(raw.toString("utf8"));
    }
  } catch {}
  const now = Date.now();
  const line = eventFromHook(provider, input, now);
  try {
    if (line) {
      const directory = syncDirectory();
      NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
      // One short append per call stays whole when several agents write at once.
      NodeFS.appendFileSync(
        NodePath.join(directory, `${new Date(now).toISOString().slice(0, 10)}.jsonl`),
        `${JSON.stringify(line)}\n`,
        { mode: 0o600 },
      );
      if (line.event === "sessionStart") pruneOldDays(directory, now);
    }
  } catch {}
  reply(line?.event);
}

const invokedPath = process.argv[1] ? NodeFS.realpathSync(process.argv[1]) : "";
if (invokedPath === NodeFS.realpathSync(NodeURL.fileURLToPath(import.meta.url))) main();
