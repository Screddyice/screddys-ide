#!/usr/bin/env node
// Lets you text Screddy over iMessage through a BlueBubbles server on the same Mac.
//   node integrations/imessage-bridge/bridge.mjs            run the bridge
//   node integrations/imessage-bridge/bridge.mjs webhook-url print the URL to add in BlueBubbles
// Config: ~/.screddys-ide/imessage-bridge.json, or the file after --config <path>.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import {
  HELP_TEXT,
  directChatGuidCandidates,
  incomingFromWebhook,
  isAllowedSender,
  keyedQueue,
  loadConfig,
  parseCommand,
  preferredReplyChatGuid,
  replyFromRun,
  routeText,
  threadKey,
  autopilotChanges,
  autopilotNote,
  autopilotText,
  assistantWakeReports,
  settledAssistantRun,
  runIdFromRun,
  recentTextLog,
  sentMessageLog,
  threadArgs,
  outgoingParts,
  loadConversation,
  recordTurn,
  ideStateFromThreads,
  naturalStatusTexts,
  applyProactiveEvent,
  isInternalWork,
  isMeaningfulProactiveEvent,
  humanizeTitle,
  OPERATOR_TITLE,
  proactiveDecision,
  flushProactiveQueue,
  proactiveEventId,
  eventNeedsYou,
  ACTIVE_RUN_STATUSES,
  redactLogText,
} from "./core.mjs";
import {
  PROVIDERS,
  allProvidersFailedText,
  failedProviderKey,
  fallbackChain,
  fallbackNote,
  isProviderSessionFailure,
  parseProviderSwitch,
  switchedText,
} from "./providers.mjs";
import { notifyHandler } from "./notify.mjs";

const MAX_BODY_BYTES = 1024 * 1024;
const SEEN_LIMIT = 500;
const AUTOPILOT_INTERVAL_MS = 20_000;

const log = (line) => console.log(`[imessage-bridge] ${redactLogText(line)}`);

function readConfig() {
  const home = NodeOS.homedir();
  const flag = process.argv.indexOf("--config");
  const path =
    flag === -1
      ? NodePath.join(home, ".screddys-ide", "imessage-bridge.json")
      : process.argv[flag + 1];
  if (!path) throw new Error("imessage-bridge: --config needs a path");
  const config = loadConfig(JSON.parse(NodeFS.readFileSync(path, "utf8")), home);
  const password = NodeFS.readFileSync(config.blueBubblesPasswordFile, "utf8").trim();
  if (!password) throw new Error(`imessage-bridge: ${config.blueBubblesPasswordFile} is empty`);
  return {
    config,
    password,
    // The assistant chat's opening instructions; edit operator-brief.md to change them.
    brief: config.operator
      ? NodeFS.readFileSync(
          NodePath.join(
            NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)),
            "operator-brief.md",
          ),
          "utf8",
        )
      : "",
    statePath: NodePath.join(config.baseDir, "imessage-bridge-state.json"),
  };
}

function webhookPath(config) {
  return `/bluebubbles/${config.webhookToken}`;
}

/** Thread map, conversation memory and proactive queue, kept across restarts. */
function bridgeState(path) {
  let data = {
    chats: {},
    conversations: {},
    proactive: { sent: [], queue: [], seen: null },
  };
  try {
    const raw = JSON.parse(NodeFS.readFileSync(path, "utf8"));
    data = {
      chats: raw.chats ?? {},
      conversations: raw.conversations ?? {},
      proactive: {
        sent: Array.isArray(raw.proactive?.sent) ? raw.proactive.sent : [],
        queue: Array.isArray(raw.proactive?.queue) ? raw.proactive.queue : [],
        seen: raw.proactive?.seen ?? null,
      },
    };
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const save = () => {
    const temp = `${path}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
    NodeFS.renameSync(temp, path);
  };
  return {
    get: (chatGuid) => data.chats[chatGuid],
    set: (chatGuid, threadId) => {
      data.chats[chatGuid] = threadId;
      save();
    },
    clear: (chatGuid) => {
      delete data.chats[chatGuid];
      delete data.conversations[chatGuid];
      save();
    },
    conversation: (chatGuid) => loadConversation(data.conversations[chatGuid]),
    setConversation: (chatGuid, memory) => {
      data.conversations[chatGuid] = memory;
      save();
    },
    proactive: () => data.proactive,
    setProactive: (next) => {
      data.proactive = next;
      save();
    },
  };
}

async function collectIdeState(config, assistantThreadId) {
  const listed = await runT3(config, [
    "thread",
    "list",
    "--all-projects",
    "--json",
    "--base-dir",
    config.baseDir,
    "--log-level",
    "error",
  ]);
  let threads = [];
  try {
    const data = JSON.parse(listed.stdout.trim().split("\n").at(-1) ?? "");
    if (Array.isArray(data)) threads = data;
  } catch {
    threads = [];
  }
  const pending = [];
  const finished = [];
  const now = Date.now();
  const windowMs = 12 * 60 * 60 * 1000;
  for (const thread of threads) {
    const title = (thread.title ?? "").trim() || "Untitled thread";
    if (thread.threadId === assistantThreadId || title === OPERATOR_TITLE) continue;
    if (isInternalWork(title, thread.goal ?? "")) continue;
    if (thread.status === "waiting") {
      pending.push({
        title,
        need:
          thread.pendingRequestCount > 0
            ? "it needs an answer or an approval"
            : "it's waiting for you",
      });
    }
    if (thread.status === "completed" || thread.status === "failed") {
      const at = threadTimestamp(thread);
      if (at && now - at <= windowMs) {
        finished.push({
          title,
          outcome:
            thread.status === "failed"
              ? `${humanizeTitle(title)} failed`
              : thread.goal && thread.goal !== title
                ? thread.goal
                : `${humanizeTitle(title)} finished`,
        });
      }
    }
  }
  return ideStateFromThreads(threads, {
    assistantThreadIds: assistantThreadId ? [assistantThreadId] : [],
    pending,
    finished,
  });
}

function threadTimestamp(thread) {
  const raw =
    thread.updatedAt ??
    thread.updated_at ??
    thread.completedAt ??
    thread.completed_at ??
    thread.lastActiveAt ??
    thread.latestActivityAt ??
    thread.endedAt ??
    thread.updated;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
  const parsed = Date.parse(raw ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function runT3(config, args, stdin) {
  return new Promise((resolve) => {
    const [command, ...prefix] = config.t3Command;
    const child = NodeChildProcess.spawn(command, [...prefix, ...args], {
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("error", (error) => resolve({ code: 1, stdout: "", stderr: error.message }));
    child.on("close", (code) => resolve({ code: code ?? 1, stdout, stderr }));
    child.stdin.end(stdin ?? "");
  });
}

async function blueBubblesJson(config, password, method, path, body) {
  const url = new URL(path, config.blueBubblesUrl);
  url.searchParams.set("password", password);
  const response = await fetch(
    url,
    body === undefined
      ? { method, headers: { accept: "application/json" } }
      : {
          method,
          headers: { accept: "application/json", "content-type": "application/json" },
          body: JSON.stringify(body),
        },
  );
  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = undefined;
  }
  return { ok: response.ok, status: response.status, payload };
}

function chatGuidFrom(payload) {
  const data = payload?.data;
  if (typeof data?.guid === "string" && data.guid) return data.guid;
  if (typeof payload?.guid === "string" && payload.guid) return payload.guid;
  return undefined;
}

/**
 * Finds the 1:1 BlueBubbles chat for config.replyTo, or keeps the inbound chat.
 * Looks up existing GUIDs first. If none exist, asks BlueBubbles to open a chat
 * with that address (this does not send a message). Last resort: the usual any;-; GUID.
 */
async function resolveReplyChatGuid(config, password, incomingChatGuid) {
  if (!config.replyTo) return incomingChatGuid;
  const candidates = directChatGuidCandidates(config.replyTo);
  for (const guid of candidates) {
    const { ok, payload } = await blueBubblesJson(
      config,
      password,
      "GET",
      `/api/v1/chat/${encodeURIComponent(guid)}`,
    );
    const found = ok ? chatGuidFrom(payload) : undefined;
    if (found) return found;
  }
  const created = await blueBubblesJson(config, password, "POST", "/api/v1/chat/new", {
    addresses: [config.replyTo],
  });
  const guid = created.ok ? chatGuidFrom(created.payload) : undefined;
  if (guid) return guid;
  log("no existing chat for replyTo; sending with a constructed chat GUID");
  return preferredReplyChatGuid(config, incomingChatGuid);
}

async function sendText(config, password, incomingChatGuid, message, outbound) {
  const chatGuid = await resolveReplyChatGuid(config, password, incomingChatGuid);
  // Record the text before the request so a webhook cannot race the reply.
  outbound?.remember(chatGuid, message);
  const url = new URL("/api/v1/message/text", config.blueBubblesUrl);
  url.searchParams.set("password", password);
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chatGuid,
        tempGuid: NodeCrypto.randomUUID(),
        message,
        method: "apple-script",
      }),
    });
  } catch (error) {
    // Nothing was sent, so the same words from the user must not look like an echo.
    outbound?.forget(chatGuid, message);
    throw error;
  }
  if (!response.ok) {
    outbound?.forget(chatGuid, message);
    // The URL holds the password, so only the status is logged.
    log(`BlueBubbles refused a reply: HTTP ${response.status}`);
    return;
  }
  try {
    const payload = await response.json();
    const guid = payload?.data?.guid ?? payload?.guid;
    if (typeof guid === "string" && guid) outbound?.remember(chatGuid, message, guid);
  } catch {
    // The reply already went out; a missing guid only weakens loop detection.
  }
}

async function replyParts(context, incomingChatGuid, memoryKey, text, options) {
  const { config, password, outbound, threads } = context;
  const parts = outgoingParts(text, options);
  for (const part of parts) {
    await sendText(config, password, incomingChatGuid, part, outbound);
    if (memoryKey && threads.setConversation) {
      threads.setConversation(
        memoryKey,
        recordTurn(threads.conversation(memoryKey), "assistant", part, Date.now()),
      );
    }
  }
  return parts;
}

function rememberUser(threads, key, memory, text) {
  if (!threads.setConversation) return;
  threads.setConversation(key, recordTurn(memory, "user", text, Date.now()));
}

/** Which provider each chat asked for ("use Claude"), kept apart from the chat state file. */
function providerPrefs(path) {
  let data = {};
  try {
    data = JSON.parse(NodeFS.readFileSync(path, "utf8")) ?? {};
  } catch (error) {
    if (error.code !== "ENOENT") log(`ignored an unreadable ${NodePath.basename(path)}`);
  }
  return {
    get: (chatKey) => (PROVIDERS[data[chatKey]] ? data[chatKey] : undefined),
    set: (chatKey, provider) => {
      data = { ...data, [chatKey]: provider };
      const temp = `${path}.${process.pid}.tmp`;
      NodeFS.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
      NodeFS.renameSync(temp, path);
    },
  };
}

const withProvider = (action, key) =>
  action.kind === "new" && PROVIDERS[key]
    ? { ...action, provider: PROVIDERS[key].instanceId, model: PROVIDERS[key].model }
    : action;

/**
 * Runs one assistant turn. A new chat starts on the provider you picked. When the provider can't
 * open a session (signed out, crashed, quota), the turn is retried in a fresh chat on Claude,
 * then Cursor, and later texts stay on whichever one worked.
 * `fresh()` builds the same turn as a brand-new chat, opening brief included.
 */
async function runAssistant(context, chatKey, action, fresh) {
  const { config, threads, bridgeRuns, providers } = context;
  const preferred = providers.get(chatKey);
  const first = preferred ? withProvider(action, preferred) : action;
  let args;
  try {
    args = threadArgs(config, first);
  } catch (error) {
    return { text: error.message };
  }
  const ran = await runT3(config, args, first.message);
  bridgeRuns.add(runIdFromRun(ran.stdout));
  if (!isProviderSessionFailure(ran)) {
    const result = replyFromRun(ran);
    if (result.threadId) threads.set(chatKey, result.threadId);
    return result;
  }
  const failed = failedProviderKey(ran) ?? preferred ?? "grok";
  const tried = [failed];
  for (const next of fallbackChain(failed)) {
    tried.push(next);
    const from = PROVIDERS[failed]?.label ?? failed;
    log(`${from} could not open a session; retrying on ${PROVIDERS[next].label}`);
    const retry = withProvider(fresh(), next);
    const again = await runT3(config, threadArgs(config, retry), retry.message);
    bridgeRuns.add(runIdFromRun(again.stdout));
    if (isProviderSessionFailure(again)) continue;
    const result = replyFromRun(again);
    if (result.threadId) {
      threads.set(chatKey, result.threadId);
      providers.set(chatKey, next);
    }
    return { ...result, text: `${fallbackNote(failed, next)}\n---\n${result.text}` };
  }
  log(`no provider could open a session (${tried.join(", ")})`);
  return { text: allProvidersFailedText(tried) };
}

async function handle(context, incoming) {
  const { config, password, threads, brief } = context;
  const command = parseCommand(incoming.text);
  const key = threadKey(config, incoming.chatGuid);
  const reply = (text, options) => replyParts(context, incoming.chatGuid, key, text, options);
  const memory = threads.conversation ? threads.conversation(key) : { summary: "", turns: [] };

  if (command.kind === "help") {
    rememberUser(threads, key, memory, incoming.text);
    return reply(HELP_TEXT, { allowHelp: true });
  }
  if (command.kind === "forget") {
    threads.clear(key);
    return reply(
      config.operator
        ? "OK. Your next text starts a fresh assistant chat."
        : "OK. Start the next thread with new: <task>.",
    );
  }

  const switchTo = config.operator ? parseProviderSwitch(incoming.text) : undefined;
  if (switchTo) {
    context.providers.set(key, switchTo.provider);
    // Detach the old chat so the next turn opens a fresh one on the new provider; the
    // conversation memory stays, so the new chat still has the context.
    if (threads.get(key)) threads.set(key, undefined);
    if (!switchTo.rest) return reply(switchedText(switchTo.provider));
  }

  const current = threads.get(key);
  const ideState = await collectIdeState(config, current);

  if (command.kind === "status") {
    rememberUser(threads, key, memory, incoming.text);
    return reply(naturalStatusTexts(ideState).join("\n\n"));
  }

  const action = routeText(
    config,
    command,
    current,
    brief,
    config.operator ? { summary: memory.summary, turns: memory.turns, ideState } : undefined,
  );
  if (!action) return reply("No current thread. Text new: <task> to start one, or help.");

  if (threads.setConversation && command.kind === "send") {
    threads.setConversation(key, recordTurn(memory, "user", incoming.text, Date.now()));
  }

  if (action.kind === "new" && !config.operator) {
    await reply("Started. I'll text you when the agent finishes.");
  }
  const fresh = () =>
    action.kind === "new"
      ? action
      : (routeText(config, { kind: "send", message: incoming.text }, undefined, brief, {
          summary: memory.summary,
          turns: memory.turns,
          ideState,
        }) ?? action);
  const result = await runAssistant(context, key, action, fresh);
  return reply(result.text);
}

/**
 * Autopilot: every chat whose run just ended is handed to the assistant chat, which sends the
 * next prompt itself or answers with a question or a "done" report that is texted to you.
 */
function startAutopilot(context, enqueue) {
  const { config, password, threads, outbound, brief, bridgeRuns } = context;
  const handle = config.replyTo ?? config.botHandle;
  if (!handle) {
    log("autopilot is off: set replyTo or botHandle so it knows where to text you");
    return;
  }
  const chatGuid = directChatGuidCandidates(handle)[0];
  let seen = threads.proactive?.().seen ?? null;
  let busy = false;
  let lastError = "";
  let lastAssistantRun;
  // Assistant runs already texted, or there before the bridge started; null until first read.
  let reported = null;

  const persistProactive = (patch) => {
    if (!threads.setProactive) return;
    threads.setProactive({ ...threads.proactive(), ...patch });
  };

  const deliver = async (event, text, ideState) => {
    const packed = { ...event, text, title: event.title };
    const id = proactiveEventId(packed);
    const state = threads.proactive ? threads.proactive() : { sent: [], queue: [], seen };
    const decision = proactiveDecision({
      enabled: config.proactive,
      event: packed,
      text,
      now: new Date(),
      alreadySent: (state.sent ?? []).includes(id),
    });
    if (decision.action === "drop") return;
    if (decision.action === "queue") {
      persistProactive({
        queue: [
          ...(state.queue ?? []),
          { event: packed, text, queuedAt: Date.now() },
        ],
      });
      return;
    }
    if (!isMeaningfulProactiveEvent(packed)) return;
    const snapshot = ideState ?? (await collectIdeState(config, threads.get(chatGuid)));
    const parts = naturalStatusTexts(applyProactiveEvent(snapshot, packed, text));
    if (parts.length === 0) return;
    for (const part of parts) {
      await sendText(config, password, chatGuid, part, outbound);
      if (threads.setConversation) {
        const key = threadKey(config, chatGuid);
        threads.setConversation(key, recordTurn(threads.conversation(key), "assistant", part, Date.now()));
      }
    }
    persistProactive({
      sent: [...(state.sent ?? []).filter((item) => item !== id), id].slice(-200),
      queue: (state.queue ?? []).filter((item) => proactiveEventId(item.event) !== id),
    });
  };

  const flushQueued = async () => {
    if (!threads.proactive) return;
    const state = threads.proactive();
    const { send, queue } = flushProactiveQueue(state.queue ?? [], new Date());
    if (send.length !== (state.queue ?? []).length) persistProactive({ queue });
    for (const item of send) {
      await deliver({ ...item.event, needsYou: eventNeedsYou(item.event) }, item.text);
    }
  };

  // Reports the assistant wrote on its own, such as a swarm's, when its parts finished.
  const textAssistantReports = async (thread) => {
    const shown = await runT3(config, [
      "thread",
      "show",
      thread.threadId,
      "--messages",
      "12",
      "--json",
      "--base-dir",
      config.baseDir,
      "--log-level",
      "error",
    ]);
    let messages = [];
    try {
      messages = JSON.parse(shown.stdout.trim().split("\n").at(-1) ?? "").messages ?? [];
    } catch {
      log("autopilot could not read the assistant chat's latest reply");
      return;
    }
    if (reported === null) {
      reported = new Set(messages.map((message) => message.runId));
      return;
    }
    for (const report of assistantWakeReports(thread, bridgeRuns, reported, messages)) {
      reported.add(report.runId);
      await deliver(
        {
          threadId: thread.threadId,
          title: thread.title,
          latestRunId: report.runId,
          kind: "completed",
          needsYou: /\b(need you|waiting|approv|sign-in|sign in|question)\b/i.test(report.text),
        },
        report.text,
      );
    }
  };

  const tick = async () => {
    const listed = await runT3(config, [
      "thread",
      "list",
      "--all-projects",
      "--json",
      "--base-dir",
      config.baseDir,
      "--log-level",
      "error",
    ]);
    let list;
    try {
      list = JSON.parse(listed.stdout.trim().split("\n").at(-1) ?? "");
    } catch {
      const error = listed.stderr.trim().split("\n").at(-1) || `exit ${listed.code}`;
      // Say it once, not every 20 seconds.
      if (error !== lastError) log(`autopilot could not list chats: ${error}`);
      lastError = error;
      return;
    }
    lastError = "";
    await flushQueued();
    const assistant = threads.get(chatGuid);
    const assistantThread = list.find((thread) => thread.threadId === assistant);
    if (
      assistantThread &&
      (reported === null || assistantThread.latestRunId !== lastAssistantRun)
    ) {
      await textAssistantReports(assistantThread);
    }
    if (assistantThread) lastAssistantRun = settledAssistantRun(assistantThread, lastAssistantRun);
    const next = autopilotChanges(list, seen, assistant ? [assistant] : []);
    seen = next.seen;
    persistProactive({ seen });
    const memory = threads.conversation ? threads.conversation(chatGuid) : { summary: "", turns: [] };
    const ideState = await collectIdeState(config, assistant);
    for (const trigger of next.triggers) {
      const action = routeText(
        config,
        { kind: "send", message: autopilotNote(trigger) },
        threads.get(chatGuid),
        brief,
        { summary: memory.summary, turns: memory.turns, ideState },
      );
      const note = { kind: "send", message: autopilotNote(trigger) };
      const result = await runAssistant(context, chatGuid, action, () =>
        routeText(config, note, undefined, brief, {
          summary: memory.summary,
          turns: memory.turns,
          ideState,
        }),
      );
      const text = autopilotText(result.text);
      if (text) {
        await deliver(
          {
            threadId: trigger.threadId,
            title: trigger.title,
            latestRunId: trigger.latestRunId,
            kind: trigger.status,
            needsYou: trigger.status === "waiting",
          },
          text,
          ideState,
        );
      }
    }
  };

  setInterval(() => {
    if (busy) return;
    busy = true;
    // Shares your chat's queue, so autopilot and your own texts never reach the assistant at once.
    enqueue(chatGuid, tick)
      .catch((error) => log(`autopilot failed: ${error.message}`))
      .finally(() => {
        busy = false;
      });
  }, AUTOPILOT_INTERVAL_MS);
  log("autopilot is on");
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    request.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error("body too large"));
        request.destroy();
      } else chunks.push(chunk);
    });
    request.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    request.on("error", reject);
  });
}

const sameToken = (a, b) => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && NodeCrypto.timingSafeEqual(left, right);
};

function serve() {
  const { config, password, statePath, brief } = readConfig();
  const outbound = sentMessageLog();
  const recentTexts = recentTextLog();
  // Runs the bridge started itself; their replies are texted when they end.
  const bridgeRuns = new Set();
  const context = {
    config,
    password,
    threads: bridgeState(statePath),
    providers: providerPrefs(
      NodePath.join(NodePath.dirname(statePath), "imessage-bridge-providers.json"),
    ),
    outbound,
    brief,
    bridgeRuns,
  };
  const enqueue = keyedQueue();
  const seen = new Set();
  const expectedPath = webhookPath(config);
  const notifyPath = `${expectedPath}/notify`;
  const notify = notifyHandler({
    send: (text) => sendText(config, password, undefined, text, outbound),
    replyTo: config.replyTo,
    log,
  });

  const server = NodeHttp.createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
    if (request.method === "POST" && sameToken(path, notifyPath)) {
      const result = await notify(request.socket.remoteAddress, await readBody(request).catch(() => ""));
      response.writeHead(result.status, { "content-type": "application/json" }).end(JSON.stringify(result.body));
      return;
    }
    if (request.method !== "POST" || !sameToken(path, expectedPath)) {
      response.writeHead(404).end();
      return;
    }
    let body;
    try {
      body = JSON.parse(await readBody(request));
    } catch {
      response.writeHead(400).end();
      return;
    }
    // Answer BlueBubbles at once; agent runs take minutes.
    response.writeHead(204).end();

    const incoming = incomingFromWebhook(body, config);
    if (!incoming || seen.has(incoming.guid)) return;
    seen.add(incoming.guid);
    if (seen.size > SEEN_LIMIT) seen.delete(seen.values().next().value);
    if (outbound.has(incoming.chatGuid, incoming.text, incoming.guid)) {
      log("ignored a message the bridge just sent");
      return;
    }
    if (recentTexts.isRepeat(threadKey(config, incoming.chatGuid), incoming.text)) {
      log("ignored the second copy of a text");
      return;
    }
    if (!isAllowedSender(incoming.sender, config.allowedSenders)) {
      log("ignored a message from a sender not in allowedSenders");
      return;
    }
    enqueue(incoming.chatGuid, () => handle(context, incoming)).catch((error) =>
      log(`a message failed: ${error.message}`),
    );
  });

  if (config.autopilot) startAutopilot(context, enqueue);

  server.listen(config.listenPort, config.listenHost, () =>
    log(`listening on http://${config.listenHost}:${config.listenPort}`),
  );
}

const isMain =
  process.argv[1] &&
  NodeURL.fileURLToPath(import.meta.url) === NodeFS.realpathSync(process.argv[1]);
if (isMain) {
  if (process.argv.includes("webhook-url")) {
    const { config } = readConfig();
    console.log(redactLogText(`http://${config.listenHost}:${config.listenPort}${webhookPath(config)}`));
  } else {
    serve();
  }
}
