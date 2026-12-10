// @effect-diagnostics nodeBuiltinImport:off -- Reads the configured owner-only SRCOS credential for the desktop feed.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttps from "node:https";
import * as NodePath from "node:path";
import type {
  MissionControlConnectorReconnectResult,
  MissionControlItem,
} from "@t3tools/contracts";
import { bindingsAt, httpsOrigin, obj, saveConnectorSetup, str } from "./sources.ts";
import { personalFocusTerms } from "./context.ts";
import {
  parseSrcosSession,
  refreshSrcos,
  signInToSrcos,
  srcosSignInRefused,
  writeSrcosSignIn,
  type SrcosSession,
} from "./srcosSignIn.ts";

const taskLimit = 200;
const openStatuses = ["todo", "in_progress", "review", "blocked"] as const;

function plain(value: unknown, limit: number) {
  return str(value).replace(/\s+/g, " ").trim().slice(0, limit);
}

/** Reads a file only when it is a regular file that nobody but the current user can read. */
async function readOwnerOnly(file: string) {
  const handle = await NodeFSP.open(
    file,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const info = await handle.stat();
    if (!info.isFile() || (info.mode & 0o077) !== 0 || info.uid !== process.getuid?.()) {
      throw new Error("SRCOS credential file unavailable");
    }
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

/**
 * The value of `KEY=value` in a dotenv file. As dotenv loaders do, the last assignment wins, a
 * quoted value is taken whole, and an unquoted one stops at a ` #` comment.
 */
export function dotenvValue(contents: string, key: string) {
  let value = "";
  for (const line of contents.split(/\r?\n/)) {
    // The space after `=` is kept, so `KEY= # note` reads as empty and not as the note.
    const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/.exec(line);
    if (match?.[1] !== key) continue;
    const rest = match[2] ?? "";
    const raw = /^\s+#/.test(rest) ? "" : rest.trim();
    const quoted = /^(["'])(.*?)\1(?:\s+#.*)?$/.exec(raw);
    value = quoted ? (quoted[2] ?? "") : raw.replace(/\s+#.*$/, "").trim();
  }
  return value;
}

const refreshes = new Map<string, Promise<string>>();
// The newest renewal, kept in case saving it failed: the refresh token on disk is already spent.
const renewed = new Map<string, SrcosSession>();
const newer = (file: string, session: SrcosSession) => {
  const kept = renewed.get(file);
  return kept && kept.expiresAt > session.expiresAt ? kept : session;
};

/**
 * A signed-in access token, renewed a minute before it expires. One renewal runs per file and
 * re-reads it first: SRC OS revokes the whole sign-in when a used refresh token is sent again.
 */
function signedInToken(file: string, origin: string, read: SrcosSession, now: () => number) {
  const current = newer(file, read);
  if (current.expiresAt - now() > 60_000) return Promise.resolve(current.accessToken);
  const pending =
    refreshes.get(file) ??
    (async () => {
      const saved = parseSrcosSession(obj(JSON.parse(await readOwnerOnly(file))).oauth);
      if (!saved) throw new Error("SRCOS sign-in missing");
      const latest = newer(file, saved);
      if (latest.expiresAt - now() > 60_000) return latest.accessToken;
      const next = await refreshSrcos(latest, now());
      renewed.set(file, next);
      await writeSrcosSignIn(file, origin, next);
      return next.accessToken;
    })()
      .catch((error: unknown) => {
        throw error instanceof Error && error.message === srcosSignInRefused
          ? new Error("SRC OS sign-in expired. Press Reconnect on SRC OS to sign in again.")
          : new Error("SRC OS could not renew the sign-in just now; Screddy will try again.");
      })
      .finally(() => refreshes.delete(file));
  refreshes.set(file, pending);
  return pending;
}

/**
 * The SRCOS address and token. The file holds a sign-in from Reconnect, the token itself, or
 * names an owner-only dotenv file and the key to read from it, so a token kept elsewhere need
 * not be copied.
 */
export async function srcosCredentials(file: string, now: () => number = Date.now) {
  const config = obj(JSON.parse(await readOwnerOnly(file)));
  const origin = httpsOrigin(config.origin);
  if (config.oauth !== undefined) {
    const session = parseSrcosSession(config.oauth);
    if (!origin || !session) throw new Error("SRCOS sign-in missing");
    return { origin, token: await signedInToken(file, origin, session, now) };
  }
  const envFile = str(config.tokenEnvFile);
  const envKey = str(config.tokenEnvKey);
  const token =
    envFile && /^[A-Za-z_][A-Za-z0-9_]*$/.test(envKey) && NodePath.isAbsolute(envFile)
      ? dotenvValue(await readOwnerOnly(envFile), envKey)
      : str(config.token);
  if (!origin || !token || token.startsWith("${") || /\s/.test(token))
    throw new Error("SRCOS credential or origin missing");
  return { origin, token };
}

async function readTool(
  credentials: { origin: string; token: string },
  name: "task_list" | "knowledge_search" | "mcp.corpus.corpus_search" | "mcp.corpus.corpus_recent",
  args:
    | { status: (typeof openStatuses)[number]; limit: number }
    | { query: "Mission Control" }
    | { task: string; limit: number }
    | { limit: number },
): Promise<unknown> {
  const payload = JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name, arguments: args },
  });
  const { body, contentType } = await new Promise<{ body: string; contentType: string }>(
    (resolve, reject) => {
      const request = NodeHttps.request(
        credentials.origin + "/api/mcp",
        {
          method: "POST",
          signal: AbortSignal.timeout(12_000),
          headers: {
            Authorization: "Bearer " + credentials.token,
            Accept: "application/json, text/event-stream",
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
          },
        },
        (response) => {
          if (response.statusCode !== 200) {
            response.resume();
            reject(new Error("SRCOS request failed"));
            return;
          }
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("error", reject);
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 4 * 1024 * 1024) {
              response.destroy(new Error("SRCOS response exceeded the limit"));
              return;
            }
            chunks.push(chunk);
          });
          response.once("end", () =>
            resolve({
              body: Buffer.concat(chunks).toString("utf8"),
              contentType: response.headers["content-type"] ?? "",
            }),
          );
        },
      );
      request.on("error", reject);
      request.end(payload);
    },
  );
  const envelope = obj(
    contentType.includes("text/event-stream")
      ? body
          .split(/\r?\n/)
          .filter((line) => line.startsWith("data:"))
          .map((line) => obj(JSON.parse(line.slice(5))))
          .find(({ id }) => id === 1)
      : JSON.parse(body),
  );
  const result = obj(envelope.result);
  if (envelope.error || result.isError || !Array.isArray(result.content)) {
    throw new Error("SRCOS returned an invalid response");
  }
  const inner = obj(JSON.parse(str(obj(result.content[0]).text)));
  if (inner.status !== "ok") throw new Error("SRCOS read unavailable");
  return inner.result;
}

export function srcosItems(
  rows: unknown[],
  tenantId: string,
  origin: string,
): MissionControlItem[] {
  if (rows.some((row) => obj(row).tenantId !== tenantId)) {
    throw new Error("SRCOS tenant does not match the local binding");
  }
  return rows.flatMap((value) => {
    const task = obj(value);
    const status = openStatuses.find((candidate) => candidate === task.status);
    const id = str(task.id);
    const title = plain(task.title, 220);
    if (!status || !id || !title || task.clientId || task.clientVisible !== false) return [];
    const due = str(task.dueDate).slice(0, 10);
    const priority = str(task.priority).toLowerCase();
    return [
      {
        id: `srcos:${id}`,
        source: "srcos",
        account: "Personal",
        title,
        detail: status.replaceAll("_", " "),
        url: origin + "/tasks",
        activity: str(task.updatedAt) || str(task.createdAt),
        due: /^\d{4}-\d{2}-\d{2}$/.test(due) ? due : null,
        urgency:
          priority === "urgent" || priority === "critical"
            ? "urgent"
            : priority === "high" || status === "blocked"
              ? "high"
              : "normal",
      },
    ];
  });
}

const lessonLimit = 12;
// The corpus answers "what applies to this task", not "what is newest", so ask about the kinds
// of work that recur and keep the most recent lessons across the answers.
const lessonTasks = [
  "deploying and releasing software",
  "writing, testing and reviewing code changes",
  "git branches, pull requests and merging",
  "servers, infrastructure and credentials",
  "writing messages, documents and outreach",
];
// Both result formats: a search carries "relevance N", the newest-lessons list does not.
const lessonRow = /^#(\d+) \[([a-z_]+)(?: relevance [\d.]+)? (\d{4}-\d{2}-\d{2})\]\n([\s\S]+)$/;

/** Corpus search results as Mission Control items: each lesson once, with its date, newest first. */
export function lessonItems(
  results: readonly unknown[],
  limit = lessonLimit,
): MissionControlItem[] {
  const lessons = new Map<string, MissionControlItem>();
  for (const result of results) {
    const content = obj(result).content;
    const text = Array.isArray(content) ? str(obj(content[0]).text) : "";
    for (const block of text.split(/\n\n(?=#\d+ \[)/)) {
      const [, id, kind, date, body] = lessonRow.exec(block.trim()) ?? [];
      const title = plain(body, 220);
      if (!id || !kind || !date || !title || lessons.has(id)) continue;
      lessons.set(id, {
        id: `lessons:${id}`,
        source: "lessons",
        account: "Personal",
        title,
        detail: `${date} · ${kind.replaceAll("_", " ")}`,
        url: null,
        activity: `${date}T00:00:00.000Z`,
        due: null,
        urgency: "normal",
      });
    }
  }
  return [...lessons.values()]
    .toSorted((a, b) => b.activity.localeCompare(a.activity))
    .slice(0, limit);
}

/** Recent lessons from the learning corpus, read through the same SRCOS connection as tasks. */
type LessonTool = "mcp.corpus.corpus_recent" | "mcp.corpus.corpus_search";

/**
 * The newest lessons when the server offers a tool for that; otherwise the most recent among
 * lessons relevant to recurring kinds of work, which is all a search-only server can give.
 */
export async function gatherLessons(
  call: (
    name: LessonTool,
    args: { limit: number } | { task: string; limit: number },
  ) => Promise<unknown>,
) {
  const newest = await call("mcp.corpus.corpus_recent", { limit: lessonLimit }).then(
    (value) => lessonItems([value]),
    () => [],
  );
  if (newest.length > 0) return { items: newest };
  const reads = await Promise.allSettled(
    lessonTasks.map((task) => call("mcp.corpus.corpus_search", { task, limit: 10 })),
  );
  const results = reads.flatMap((read) => (read.status === "fulfilled" ? [read.value] : []));
  const items = lessonItems(results);
  // Five broad searches finding nothing means the corpus did not answer, not that it is empty:
  // its search returns an empty result when a dependency is down.
  if (items.length === 0) throw new Error("SRCOS lessons unavailable");
  return {
    items,
    partial: results.length < reads.length,
    degraded: results.length < reads.length,
    note:
      results.length < reads.length
        ? "Some lesson searches failed; showing the most recent relevant lessons from the rest."
        : "Most recent among lessons relevant to common work; this server cannot list the newest.",
  };
}

/** Lessons from the learning corpus, read through the same SRCOS connection as tasks. */
export async function readLessons(credentialFile: string) {
  const credentials = await srcosCredentials(credentialFile);
  return gatherLessons((name, args) => readTool(credentials, name, args));
}

export async function readSrcos(credentialFile: string, tenantId: string) {
  if (!tenantId) throw new Error("SRCOS tenant is not configured");
  const credentials = await srcosCredentials(credentialFile);
  const [taskReads, documents] = await Promise.all([
    Promise.allSettled(
      openStatuses.map(async (status) => {
        const rows = obj(
          await readTool(credentials, "task_list", { status, limit: taskLimit }),
        ).tasks;
        if (!Array.isArray(rows)) throw new Error("SRCOS returned no task list");
        return rows as unknown[];
      }),
    ),
    readTool(credentials, "knowledge_search", { query: "Mission Control" }).then(
      (value) => (Array.isArray(value) ? value.map(obj) : null),
      () => null,
    ),
  ]);
  const records = taskReads.flatMap((read) => (read.status === "fulfilled" ? read.value : []));
  const taskAvailable = taskReads.some((read) => read.status === "fulfilled");
  if (!taskAvailable) throw new Error("SRCOS tasks unavailable");
  const items = srcosItems(records, tenantId, credentials.origin);
  const doc = documents?.find(({ title }) =>
    ["srcos mission control", "mission control"].includes(str(title).trim().toLowerCase()),
  );
  const context = plain(doc?.content, 500) || null;
  const personalFocus = personalFocusTerms(str(doc?.content).slice(0, 8192));
  const partial =
    !documents ||
    taskReads.some((read) => read.status === "rejected" || read.value.length >= taskLimit);
  const taskNote = items.length
    ? "Open personal SRCOS work."
    : "No open personal SRCOS work found.";
  return {
    items,
    context,
    personalFocus,
    partial,
    degraded: !documents || taskReads.some((read) => read.status === "rejected"),
    note: [
      taskNote,
      ...(taskReads.some((read) => read.status === "fulfilled" && read.value.length >= taskLimit)
        ? [`At least one status reached the SRCOS API limit of ${taskLimit} tasks.`]
        : []),
      documents
        ? context
          ? "Knowledge note loaded."
          : "No Mission Control knowledge note found."
        : "Knowledge unavailable.",
    ].join(" "),
  };
}

/**
 * Reconnect for SRC OS and Lessons: signs in to SRC OS in the browser and points the connector at
 * the new sign-in, keeping its tenant. The address comes from the credential file already set up.
 */
export async function reconnectSrcos(
  baseDir: string,
  openUrl: (url: string) => Promise<unknown>,
  now: () => number,
): Promise<MissionControlConnectorReconnectResult> {
  const fail = (error: string) => ({ ok: false as const, error });
  const bindings = await bindingsAt(baseDir);
  const current = bindings?.srcosCredentialFile;
  if (!bindings?.srcosTenant || !current) return fail("Set SRC OS up first, then reconnect it.");
  let origin: string | undefined;
  let clientId: string | undefined;
  try {
    const config = obj(JSON.parse(await readOwnerOnly(current)));
    origin = httpsOrigin(config.origin);
    clientId = parseSrcosSession(config.oauth)?.clientId;
  } catch {
    return fail("SRC OS's credential file could not be read.");
  }
  if (!origin) return fail("SRC OS's credential file has no address.");
  const file = NodePath.join(baseDir, "srcos-sign-in.json");
  try {
    const session = await signInToSrcos(origin, openUrl, now, clientId);
    await NodeFSP.mkdir(baseDir, { recursive: true });
    await writeSrcosSignIn(file, origin, session);
    renewed.delete(file);
  } catch {
    return fail("The SRC OS sign-in was not finished. Press Reconnect to try again.");
  }
  const saved = await saveConnectorSetup(baseDir, {
    connector: "srcos",
    tenant: bindings.srcosTenant,
    credentialFile: file,
  });
  return saved.ok ? { ok: true, signedIn: true } : saved;
}
