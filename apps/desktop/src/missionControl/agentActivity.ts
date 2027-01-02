// @effect-diagnostics nodeBuiltinImport:off -- Reads same-user agent history and activity feeds.
import * as NodeFSP from "node:fs/promises";
import * as NodeHttps from "node:https";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import type {
  MissionControlAgentActivity,
  MissionControlAgentRow,
  MissionControlAgentStatus,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

import { CodexCloudError, readCodexCloud } from "./codexCloud.ts";
import {
  isPersonalCloudError,
  PersonalCloudError,
  readPersonalCloudAgents,
} from "./personalCloudAgents.ts";
import { bindingsAt, connector, obj, rows, str, type Bindings } from "./sources.ts";
import { safeProviderUrl } from "./triage.ts";

type Source = MissionControlAgentActivity["sources"][number];
type Feed = { rows: MissionControlAgentRow[]; partial?: boolean; detail?: string };
const isCodexCloudError = Schema.is(CodexCloudError);
const codexUrl = "https://chatgpt.com/codex";
const cursorUrl = "https://cursor.com/agents";
const claudeUrl = "https://claude.ai/code";
const grokUrl = "https://grok.com/";

function trim(value: unknown, maxLength = 180) {
  return str(value).replace(/\s+/g, " ").trim().slice(0, maxLength);
}

function timestamp(value: unknown): string | null {
  const ms =
    typeof value === "number" ? (value > 1e12 ? value : value * 1_000) : Date.parse(str(value));
  return Number.isFinite(ms) && ms > 0 ? DateTime.formatIso(DateTime.makeUnsafe(ms)) : null;
}

export function providerStatus(value: unknown): MissionControlAgentStatus {
  switch (str(value).toLowerCase().replaceAll("-", "_")) {
    case "running":
    case "busy":
    case "working":
    case "in_progress":
    case "active":
      return "running";
    case "creating":
    case "starting":
    case "queued":
    case "pending":
    case "enqueued":
    case "waiting_for_background_work":
      return "queued";
    case "waiting_for_input":
    case "waiting_for_user":
    case "blocked":
    case "permission":
      return "needs-input";
    case "completed":
    case "complete":
    case "finished":
    case "succeeded":
    case "success":
    case "ok":
    case "ready":
      return "completed";
    case "errored":
    case "error":
    case "failed":
    case "expired":
      return "failed";
    case "stopped":
    case "cancelled":
    case "canceled":
    case "interrupted":
    case "archived":
      return "stopped";
    default:
      return "recent";
  }
}

export function workstreamStatus(
  status: unknown,
  claimedAt: unknown,
  now: number,
): MissionControlAgentStatus {
  if (status !== "pending") return providerStatus(status);
  const claim = Date.parse(str(claimedAt));
  return Number.isFinite(claim) && claim <= now && now - claim < 30 * 60_000 ? "running" : "queued";
}

export function codexCloudFeed(result: unknown): Feed {
  const page = obj(result);
  if (!Array.isArray(page.data))
    throw new CodexCloudError({ message: "Codex Cloud returned an unreadable session list." });
  let incomplete = false;
  let hasThread = false;
  const sessions: MissionControlAgentRow[] = [];
  for (const thread of rows(page.data)) {
    if (sessions.length === 20) break;
    const id = str(thread.id);
    const environments = rows(thread.environments);
    if (id) hasThread = true;
    if (!id || !environments.length) {
      incomplete = true;
      continue;
    }
    // The hosted list can also include Mac sessions already reported by Agent Sync.
    if (!environments.every((env) => str(env.environmentId).startsWith("ccaren"))) continue;
    const state = obj(thread.status);
    const waiting =
      Array.isArray(state.activeFlags) &&
      state.activeFlags.some(
        (flag) => flag === "waitingOnApproval" || flag === "waitingOnUserInput",
      );
    const folder = NodePath.basename(str(thread.cwd));
    sessions.push({
      id: `codex-cloud:${id}`,
      provider: "openai",
      source: "Codex Cloud",
      title: trim(thread.name) || `${trim(folder, 80) || "Cloud session"} · ${id.slice(-6)}`,
      detail: trim(thread.model, 80),
      status:
        state.type === "systemError"
          ? "failed"
          : state.type === "active" && waiting
            ? "needs-input"
            : providerStatus(state.type),
      updatedAt: timestamp(thread.updatedAt ?? thread.createdAt),
      url: safeProviderUrl(thread.url, "chatgpt.com") ?? codexUrl,
    });
  }
  if (incomplete && !hasThread)
    throw new CodexCloudError({ message: "Codex Cloud didn’t identify the session environments." });
  const partial = incomplete || (sessions.length < 20 && Boolean(page.nextCursor));
  return {
    rows: sessions,
    partial,
    detail:
      incomplete && !sessions.length
        ? "Codex returned recent sessions but could not confirm their environments."
        : partial
          ? "Some recent cloud sessions could not be checked."
          : sessions.length
            ? `Latest ${sessions.length} cloud ${sessions.length === 1 ? "session" : "sessions"} from the signed-in Codex account.`
            : "No recent cloud sessions on the signed-in Codex account.",
  };
}

const LIVE_WINDOW_MS = 10 * 60_000;
const PROMPT_WINDOW_MS = 60 * 60_000;
const TURN_MARKERS = {
  codex: { open: ["task_started"], closed: ["task_complete", "turn_aborted"] },
  grok: { open: ["turn_started"], closed: ["turn_ended"] },
} as const;

type TurnLogKind = keyof typeof TURN_MARKERS;

function turnLogEvent(kind: TurnLogKind, line: string): { type: string; phase: string } | null {
  if (!line.includes('"type"')) return null;
  try {
    const entry = obj(JSON.parse(line));
    if (kind === "grok") return { type: str(entry.type), phase: str(entry.phase) };
    // A marker quoted inside a message is a string, not the event payload.
    return entry.type === "event_msg" ? { type: str(obj(entry.payload).type), phase: "" } : null;
  } catch {
    return null;
  }
}

/** Whether the newest turn in a CLI session log is still open, and waiting on the user or working. */
export function turnLogStatus(input: {
  readonly kind: TurnLogKind;
  readonly log: string;
  readonly lastWriteMs: number;
  readonly now: number;
}): MissionControlAgentStatus | null {
  const markers = TURN_MARKERS[input.kind];
  const lines = input.log.split("\n");
  let phase = "";
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const event = turnLogEvent(input.kind, lines[index]!);
    if (!event) continue;
    if (!phase && event.type === "phase_changed") phase = event.phase;
    if ((markers.closed as readonly string[]).includes(event.type)) return "recent";
    if (!(markers.open as readonly string[]).includes(event.type)) continue;
    const quietMs = input.now - input.lastWriteMs;
    if (phase === "permission_prompt") {
      return quietMs <= PROMPT_WINDOW_MS ? "needs-input" : "recent";
    }
    // A killed CLI leaves its turn open, so a quiet log stops counting as running.
    return quietMs <= LIVE_WINDOW_MS ? "running" : "recent";
  }
  return null;
}

/** A turn marker can sit megabytes back in a long turn, so widen the tail until one is found. */
async function liveTurnStatus(
  kind: TurnLogKind,
  path: string,
  now: number,
): Promise<MissionControlAgentStatus> {
  try {
    const file = await NodeFSP.open(path, "r");
    try {
      const { size, mtimeMs } = await file.stat();
      if (now - mtimeMs > PROMPT_WINDOW_MS) return "recent";
      for (let bytes = 256 * 1024; ; bytes *= 8) {
        const length = Math.min(bytes, size);
        const buffer = Buffer.alloc(length);
        await file.read(buffer, 0, length, size - length);
        const status = turnLogStatus({
          kind,
          log: buffer.toString("utf8"),
          lastWriteMs: mtimeMs,
          now,
        });
        if (status !== null || length === size || bytes >= 16 * 1024 * 1024) {
          return status ?? "recent";
        }
      }
    } finally {
      await file.close();
    }
  } catch {
    return "recent";
  }
}

async function grokHistory(home: string, now: number): Promise<Feed> {
  const sessionsDir = NodePath.join(home, ".grok", "sessions");
  const db = new NodeSqlite.DatabaseSync(NodePath.join(sessionsDir, "session_search.sqlite"), {
    readOnly: true,
  });
  let records: Record<string, unknown>[];
  try {
    records = db
      .prepare(
        "SELECT session_id, title, updated_at, cwd FROM session_docs ORDER BY updated_at DESC LIMIT 20",
      )
      .all();
  } finally {
    db.close();
  }
  const sessions = records.flatMap((entry) => {
    const title = trim(entry.title);
    return entry.session_id && title ? [{ id: str(entry.session_id), title, entry }] : [];
  });
  const statuses = await Promise.all(
    sessions.map(({ id, entry }) =>
      liveTurnStatus(
        "grok",
        NodePath.join(sessionsDir, encodeURIComponent(str(entry.cwd)), id, "events.jsonl"),
        now,
      ),
    ),
  );
  return {
    rows: sessions.map(
      ({ id, title, entry }, index) =>
        ({
          id: `grok-local:${id}`,
          provider: "grok",
          source: "Grok Build on this Mac",
          title,
          detail:
            statuses[index] === "running"
              ? "Turn in progress"
              : statuses[index] === "needs-input"
                ? "Waiting on a permission prompt"
                : "Session history",
          status: statuses[index]!,
          updatedAt: timestamp(entry.updated_at),
          url: null,
        }) satisfies MissionControlAgentRow,
    ),
    detail: "Local Grok Build sessions. A session is running while its newest turn is open.",
  };
}

export function personalCloudFeeds(output: string): { grok: Feed; cursor: Feed } {
  const latest = new Map<string, Record<string, unknown>>();
  let incomplete = false;
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    let run: Record<string, unknown>;
    try {
      run = obj(JSON.parse(line));
    } catch {
      throw new PersonalCloudError({
        message: "The Cursor CLI returned an unreadable agent list.",
      });
    }
    const id = str(run.bcId);
    if (
      !/^bc-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id) ||
      !str(run.source) ||
      !str(run.status)
    ) {
      incomplete = true;
      continue;
    }
    const prior = latest.get(id);
    if (!prior || Number(run.updatedAtMs) > Number(prior.updatedAtMs)) latest.set(id, run);
  }
  if (incomplete && !latest.size)
    throw new PersonalCloudError({ message: "The cloud agent list was missing run details." });
  const grok: MissionControlAgentRow[] = [];
  const cursor: MissionControlAgentRow[] = [];
  for (const [id, run] of latest) {
    if (run.isArchived || run.status === "ARCHIVED") continue;
    const bot = run.source === "GROK_BOT";
    const target = bot ? grok : cursor;
    target.push({
      id: "cursor-cloud:" + id,
      provider: bot ? "grok" : "cursor",
      source: bot ? "Hosted Grok Bots" : "Cursor Cloud",
      title: trim(run.name) || (bot ? "Grok Bot run" : "Cursor Cloud agent"),
      detail: trim(run.modelName, 80),
      status: run.isKilled ? "stopped" : providerStatus(run.status),
      updatedAt: timestamp(run.updatedAtMs ?? run.createdAtMs),
      url: cursorUrl + "/" + id,
    });
  }
  const active = (row: MissionControlAgentRow) =>
    Number(["running", "queued", "needs-input"].includes(row.status));
  const feed = (items: MissionControlAgentRow[], label: string): Feed => {
    const visible = items
      .sort((a, b) => active(b) - active(a) || (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""))
      .slice(0, 20);
    return {
      rows: visible,
      partial: incomplete,
      detail: `${label} · ${visible.length} shown from ${latest.size} recent personal cloud runs.`,
    };
  };
  return {
    grok: feed(grok, "Cloud jobs launched by Grok Bots"),
    cursor: feed(cursor, "Cursor agents excluding Grok Bot jobs"),
  };
}

function cursorRead(key: string, path: string) {
  return new Promise<unknown>((resolve, reject) => {
    const request = NodeHttps.get(
      `https://api.cursor.com${path}`,
      {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error("Cursor Cloud request failed"));
          return;
        }
        response.setEncoding("utf8");
        let body = "";
        response.on("data", (chunk: string) => {
          body += chunk;
          if (body.length > 2 * 1024 * 1024)
            request.destroy(new Error("Cursor response too large"));
        });
        response.on("error", reject);
        response.on("end", () => {
          try {
            resolve(JSON.parse(body));
          } catch (error) {
            reject(error);
          }
        });
      },
    );
    request.on("error", reject);
  });
}

async function cursorCloud(key: string): Promise<Feed> {
  const data = obj(await cursorRead(key, "/v1/agents?limit=30&includeArchived=false"));
  if (!Array.isArray(data.items)) throw new Error("Cursor Cloud returned no agent list");
  const agents = rows(data.items).filter((agent) => /^[\w-]{1,160}$/.test(str(agent.id)));
  const active = agents.filter((agent) => agent.status === "ACTIVE");
  const runs = new Map<string, unknown>();
  await Promise.all(
    active.slice(0, 10).map(async (agent) => {
      if (!/^[\w-]{1,160}$/.test(str(agent.latestRunId))) return;
      const latest = await cursorRead(
        key,
        `/v1/agents/${str(agent.id)}/runs/${str(agent.latestRunId)}`,
      ).catch(() => null);
      if (latest) runs.set(str(agent.id), obj(latest).status);
    }),
  );
  return {
    rows: agents.map((agent): MissionControlAgentRow => {
      const runStatus = runs.get(str(agent.id));
      return {
        id: `cursor-cloud:${str(agent.id)}`,
        provider: "cursor",
        source: "Cursor Cloud",
        title: trim(agent.name) || "Cursor Cloud agent",
        detail:
          agent.status === "ACTIVE" && !runStatus
            ? "Active agent · run state unavailable"
            : "Cloud agent",
        status: providerStatus(runStatus),
        updatedAt: timestamp(agent.updatedAt ?? agent.createdAt),
        url: safeProviderUrl(agent.url, "cursor.com", true) ?? cursorUrl,
      };
    }),
    partial: Boolean(data.nextCursor) || runs.size < active.length,
    detail: "Latest cloud agents available to the configured Cursor account.",
  };
}

async function nebosRuns(home: string, config: Bindings, now: number): Promise<Feed> {
  const api = connector(home);
  const workstreams = (await api.action("CUSTOM_NEBOS_LIST_WORKSTREAMS", config.nebos)).result;
  if (!Array.isArray(workstreams)) throw new Error("NEBOS returned no workstream list");
  const work = rows(workstreams).filter((entry) => /^[0-9a-f-]{36}$/i.test(str(entry.id)));
  const runs: PromiseSettledResult<MissionControlAgentRow[]>[] = [];
  for (let start = 0; start < Math.min(30, work.length); start += 6) {
    runs.push(
      ...(await Promise.allSettled(
        work.slice(start, start + 6).map(async (stream) => {
          const entries = (
            await api.action("CUSTOM_NEBOS_LIST_WORKSTREAM_RUNS", config.nebos, {
              id: str(stream.id),
              limit: 6,
            })
          ).result;
          if (!Array.isArray(entries)) throw new Error("NEBOS returned no run list");
          return rows(entries).flatMap((run) => {
            if (!run.id || run.workstreamId !== stream.id) return [];
            const claim = str(run.claimedBy).toLowerCase();
            const provider = /^(?:grok|xai)(?:$|[:/])/.test(claim)
              ? "grok"
              : /^cursor(?:$|[:/])/.test(claim)
                ? "cursor"
                : "nebos";
            return [
              {
                id: `nebos:${str(run.id)}`,
                provider,
                source: "NEBOS workstreams",
                title: trim(stream.title ?? run.taskName) || "NEBOS workstream",
                detail: [trim(stream.agent, 70), trim(run.triggeredBy, 30)]
                  .filter(Boolean)
                  .join(" · "),
                status: workstreamStatus(run.status, run.claimedAt, now),
                updatedAt: timestamp(run.createdAt),
                url: config.nebosUrl ?? null,
              } satisfies MissionControlAgentRow,
            ];
          });
        }),
      )),
    );
  }
  if (runs.length && runs.every((outcome) => outcome.status === "rejected"))
    throw new Error("NEBOS runs unavailable");
  return {
    rows: runs.flatMap((outcome) => (outcome.status === "fulfilled" ? outcome.value : [])),
    partial: work.length > 30 || runs.some((outcome) => outcome.status === "rejected"),
    detail:
      "Recent NEBOS run records. Provider attribution is shown when NEBOS identifies the executor.",
  };
}

export async function loadAgentActivity(
  home: string,
  baseDir: string,
  now: number,
): Promise<MissionControlAgentActivity> {
  const config = await bindingsAt(baseDir);
  const operations: { source: Omit<Source, "coverage" | "detail">; read: Promise<Feed> }[] = [
    {
      source: { provider: "openai", label: "Codex Cloud", url: codexUrl },
      read: readCodexCloud(home, now).then(codexCloudFeed),
    },
    {
      source: { provider: "grok", label: "Grok Build on this Mac", url: null },
      read: Promise.resolve().then(() => grokHistory(home, now)),
    },
  ];
  if (config?.nebos) {
    operations.push({
      source: { provider: "nebos", label: "NEBOS workstreams", url: config.nebosUrl ?? null },
      read: nebosRuns(home, config, now),
    });
  }
  const dashboardSources: Source[] = [
    {
      provider: "claude",
      label: "Claude cloud sessions",
      coverage: "dashboard",
      detail: "Open the account’s hosted session list.",
      url: claudeUrl,
    },
  ];
  if (config?.personalCloudAgents) {
    const feeds = readPersonalCloudAgents(home).then(personalCloudFeeds);
    operations.push(
      {
        source: { provider: "grok", label: "Hosted Grok Bots", url: grokUrl },
        read: feeds.then((result) => result.grok),
      },
      {
        source: { provider: "cursor", label: "Cursor Cloud", url: cursorUrl },
        read: feeds.then((result) => result.cursor),
      },
    );
  } else {
    dashboardSources.push({
      provider: "grok",
      label: "Hosted Grok Bots",
      coverage: "dashboard",
      detail: "Direct hosted bot activity is available through the Grok account.",
      url: grokUrl,
    });
    const cursorKey = config?.cursorCloud ? process.env.CURSOR_API_KEY?.trim() : undefined;
    if (cursorKey) {
      operations.push({
        source: { provider: "cursor", label: "Cursor Cloud", url: cursorUrl },
        read: cursorCloud(cursorKey),
      });
    } else {
      dashboardSources.push({
        provider: "cursor",
        label: "Cursor Cloud",
        coverage: "dashboard",
        detail:
          "Open the account’s cloud agents. Enable Cursor Cloud and configure an API key for in-app coverage.",
        url: cursorUrl,
      });
    }
  }
  const outcomes = await Promise.allSettled(operations.map(({ read }) => read));
  return {
    checkedAt: DateTime.formatIso(DateTime.makeUnsafe(now)),
    rows: outcomes.flatMap((outcome) => (outcome.status === "fulfilled" ? outcome.value.rows : [])),
    sources: [
      ...outcomes.map((outcome, index): Source =>
        outcome.status === "fulfilled"
          ? {
              ...operations[index]!.source,
              coverage: outcome.value.partial ? "partial" : "connected",
              detail: outcome.value.detail ?? "",
            }
          : {
              ...operations[index]!.source,
              coverage: "unavailable",
              detail:
                isCodexCloudError(outcome.reason) || isPersonalCloudError(outcome.reason)
                  ? outcome.reason.message
                  : "The local or account feed could not be read.",
            },
      ),
      ...dashboardSources,
    ],
  };
}
