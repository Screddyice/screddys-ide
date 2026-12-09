import type { UsageAgentSession, UsageProviderKind } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

/** Where `integrations/agent-sync/agent-sync.mjs` appends, below the server's state directory. */
export const AGENT_SYNC_DIRECTORY = "agent-sync";
export const AGENT_SYNC_DAY_FILE = /^\d{4}-\d{2}-\d{2}\.jsonl$/u;

// A turn has no events between its prompt and its stop, so a working session stays listed
// longer than an idle one; past that it most likely crashed without a stop.
const IDLE_LISTED_MS = 60 * 60 * 1000;
const WORKING_LISTED_MS = 6 * 60 * 60 * 1000;
const MAX_LISTED_SESSIONS = 50;

const AgentSyncEvent = Schema.Struct({
  v: Schema.Literal(1),
  provider: Schema.Literals(["claude", "codex", "cursor"]),
  event: Schema.Literals(["sessionStart", "promptSubmit", "stop", "sessionEnd"]),
  sessionId: Schema.String.check(Schema.isMinLength(1)),
  at: Schema.Finite,
  cwd: Schema.optionalKey(Schema.String),
  model: Schema.optionalKey(Schema.String),
  transcriptPath: Schema.optionalKey(Schema.String),
});
export type AgentSyncEvent = typeof AgentSyncEvent.Type;

const decodeLine = Schema.decodeUnknownOption(Schema.fromJsonString(AgentSyncEvent));

// Devin runs Claude Code's hooks under word-pair names (`oval-safflower`); Claude Code uses UUIDs.
// Devin's own usage feed already lists those sessions, and they have no transcript to measure.
const DEVIN_SESSION = /^[a-z]+-[a-z]+$/u;

/** Every well-formed line; a torn or foreign line is skipped. */
export function parseAgentSyncLines(text: string): AgentSyncEvent[] {
  const events: AgentSyncEvent[] = [];
  for (const line of text.split("\n")) {
    if (line.length === 0) continue;
    const decoded = decodeLine(line);
    if (decoded._tag !== "Some") continue;
    const event = decoded.value;
    if (event.provider === "claude" && DEVIN_SESSION.test(event.sessionId)) continue;
    events.push(event);
  }
  return events;
}

/**
 * The folder a provider's usage reader scans that holds this transcript: the deepest ancestor
 * named `folder` (`projects` for Claude, `sessions` for Codex) with something below it.
 */
export function transcriptRoot(
  transcriptPath: string,
  folder: string,
  separator: string,
): string | undefined {
  const parts = transcriptPath.split(separator);
  const index = parts.lastIndexOf(folder, parts.length - 2);
  return index > 0 ? parts.slice(0, index + 1).join(separator) : undefined;
}

/** The transcript folders Agent Sync saw for `provider`, for usage readers to scan. */
export function transcriptRoots(
  events: readonly AgentSyncEvent[],
  provider: UsageProviderKind,
  folder: string,
  separator: string,
): ReadonlySet<string> {
  const roots = new Set<string>();
  for (const event of events) {
    if (event.provider !== provider || event.transcriptPath === undefined) continue;
    const root = transcriptRoot(event.transcriptPath, folder, separator);
    if (root !== undefined) roots.add(root);
  }
  return roots;
}

const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
/** Peer reviews run in throwaway `agent-peer-*` folders: checks on your work, not your agents. */
export const isPeerReviewFolder = (cwd: string | null | undefined) =>
  cwd != null && /[\\/]agent-peer-[^\\/]*[\\/]?$/u.test(cwd);

const nonEmpty = (value: string | undefined) => (value?.trim() ? value.trim() : undefined);

const GROK_TRANSCRIPT = /[/\\]\.grok[/\\]/u;

/**
 * Grok Build reuses Claude Code's hooks, so Agent Sync records those sessions as `claude`.
 * Their transcripts live under `.grok`.
 */
export function providerFromSyncEvent(event: {
  readonly provider: AgentSyncEvent["provider"];
  readonly transcriptPath?: string | undefined;
}): UsageProviderKind {
  if (GROK_TRANSCRIPT.test(event.transcriptPath ?? "")) return "grok";
  return event.provider;
}

/** Sessions still open: working ones for a few hours, idle ones for an hour, newest first. */
export function agentSessions(
  events: readonly AgentSyncEvent[],
  nowMs: number,
  screddySessions: ReadonlySet<string> = new Set(),
): UsageAgentSession[] {
  const bySession = new Map<string, AgentSyncEvent[]>();
  for (const event of events) {
    const key = `${event.provider}\0${event.sessionId}`;
    const list = bySession.get(key);
    if (list === undefined) bySession.set(key, [event]);
    else list.push(event);
  }
  const sessions: Array<UsageAgentSession & { readonly lastMs: number }> = [];
  for (const list of bySession.values()) {
    list.sort((a, b) => a.at - b.at);
    const first = list[0]!;
    const last = list.at(-1)!;
    if (last.event === "sessionEnd") continue;
    const state = last.event === "promptSubmit" ? "working" : "idle";
    const age = nowMs - last.at;
    if (age > (state === "working" ? WORKING_LISTED_MS : IDLE_LISTED_MS)) continue;
    let cwd: string | undefined;
    let model: string | undefined;
    let transcriptPath: string | undefined;
    let turns = 0;
    for (const event of list) {
      cwd = nonEmpty(event.cwd) ?? cwd;
      model = nonEmpty(event.model) ?? model;
      transcriptPath = nonEmpty(event.transcriptPath) ?? transcriptPath;
      if (event.event === "promptSubmit") turns++;
    }
    if (isPeerReviewFolder(cwd)) continue;
    sessions.push({
      provider: providerFromSyncEvent({ provider: first.provider, transcriptPath }),
      sessionId: first.sessionId,
      cwd: cwd ?? null,
      model: model ?? null,
      state,
      startedAt: iso(first.at),
      lastEventAt: iso(last.at),
      turns,
      ...(screddySessions.has(first.sessionId) ? { screddyThread: true } : {}),
      lastMs: last.at,
    });
  }
  return sessions
    .sort((a, b) => b.lastMs - a.lastMs)
    .slice(0, MAX_LISTED_SESSIONS)
    .map(({ lastMs: _, ...session }) => session);
}
