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
  WORKING_NOTICE,
  autopilotChanges,
  autopilotNote,
  autopilotText,
  assistantWakeReports,
  settledAssistantRun,
  runIdFromRun,
  commandCheckRequest,
  isConfidentCommand,
  recentTextLog,
  sentMessageLog,
  threadArgs,
} from "./core.mjs";

const MAX_BODY_BYTES = 1024 * 1024;
const SEEN_LIMIT = 500;
const COMMAND_CHECK_TIMEOUT_MS = 10_000;
const AUTOPILOT_INTERVAL_MS = 20_000;

const log = (line) => console.log(`[imessage-bridge] ${line}`);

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

/** Which thread each chat is talking to, kept across restarts. */
function threadStore(path) {
  let chats = {};
  try {
    chats = JSON.parse(NodeFS.readFileSync(path, "utf8")).chats ?? {};
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const save = () => {
    const temp = `${path}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temp, JSON.stringify({ chats }, null, 2), { mode: 0o600 });
    NodeFS.renameSync(temp, path);
  };
  return {
    get: (chatGuid) => chats[chatGuid],
    set: (chatGuid, threadId) => {
      chats[chatGuid] = threadId;
      save();
    },
    clear: (chatGuid) => {
      delete chats[chatGuid];
      save();
    },
  };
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

/** Asks JEV whether a text is a command. Any failure, timeout or unsure answer is a no. */
function checkCommand(config, text) {
  if (!config.jevCommand) return Promise.resolve(false);
  return new Promise((resolve) => {
    const child = NodeChildProcess.spawn(config.jevCommand, [], {
      stdio: ["pipe", "pipe", "ignore"],
    });
    let stdout = "";
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, COMMAND_CHECK_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.on("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.on("close", () => {
      clearTimeout(timer);
      const reply = stdout
        .split("\n")
        .map((line) => {
          try {
            return JSON.parse(line);
          } catch {
            return undefined;
          }
        })
        .find((message) => message?.id === 2);
      resolve(isConfidentCommand(reply?.result?.content?.[0]?.text ?? ""));
    });
    const messages = [
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "imessage-bridge", version: "1" },
        },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "jev_decide", arguments: commandCheckRequest(text) },
      },
    ];
    child.stdin.end(messages.map((message) => JSON.stringify(message)).join("\n") + "\n");
  });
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

async function threadStatus(config, threadId) {
  const run = await runT3(config, [
    "thread",
    "show",
    threadId,
    "--messages",
    "1",
    "--json",
    "--base-dir",
    config.baseDir,
    "--log-level",
    "error",
  ]);
  try {
    const { thread } = JSON.parse(run.stdout.trim().split("\n").at(-1) ?? "");
    const waiting =
      thread.pendingRequestCount > 0 ? `, waiting for ${thread.pendingRequestCount} answer(s)` : "";
    return `${thread.title}: ${thread.status}${waiting}.`;
  } catch {
    return `Screddy couldn't read the thread: ${run.stderr.trim() || `exit ${run.code}`}`;
  }
}

async function handle(context, incoming) {
  const { config, password, threads, outbound, brief } = context;
  const reply = (text) => sendText(config, password, incoming.chatGuid, text, outbound);
  const command = parseCommand(incoming.text);
  const key = threadKey(config, incoming.chatGuid);
  const current = threads.get(key);

  if (command.kind === "help") return reply(HELP_TEXT);
  if (command.kind === "forget") {
    threads.clear(key);
    return reply(
      config.operator
        ? "OK. Your next text starts a fresh assistant chat."
        : "OK. Start the next thread with new: <task>.",
    );
  }
  if (command.kind === "status") {
    return reply(
      current
        ? await threadStatus(config, current)
        : "No current thread. Text new: <task> to start one.",
    );
  }
  const action = routeText(config, command, current, brief);
  if (!action) return reply("No current thread. Text new: <task> to start one, or help.");

  let args;
  try {
    args = threadArgs(config, action);
  } catch (error) {
    return reply(error.message);
  }
  if (action.kind === "new" && !config.operator) {
    await reply("Started. I'll text you when the agent finishes.");
  }
  let finished = false;
  if (config.operator) {
    // The working notice only for texts that send the assistant off to work; chit-chat just gets answered.
    void checkCommand(config, command.message).then((isCommand) => {
      if (isCommand && !finished) void reply(WORKING_NOTICE);
    });
  }
  const ran = await runT3(config, args, action.message);
  finished = true;
  context.bridgeRuns.add(runIdFromRun(ran.stdout));
  const result = replyFromRun(ran);
  if (result.threadId) threads.set(key, result.threadId);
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
  let seen = null;
  let busy = false;
  let lastError = "";
  let lastAssistantRun;
  // Assistant runs already texted, or there before the bridge started; null until first read.
  let reported = null;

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
      await sendText(config, password, chatGuid, report.text, outbound);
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
    for (const trigger of next.triggers) {
      const action = routeText(
        config,
        { kind: "send", message: autopilotNote(trigger) },
        threads.get(chatGuid),
        brief,
      );
      const ran = await runT3(config, threadArgs(config, action), action.message);
      bridgeRuns.add(runIdFromRun(ran.stdout));
      const result = replyFromRun(ran);
      if (result.threadId) threads.set(chatGuid, result.threadId);
      const text = autopilotText(result.text);
      if (text) await sendText(config, password, chatGuid, text, outbound);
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
    threads: threadStore(statePath),
    outbound,
    brief,
    bridgeRuns,
  };
  const enqueue = keyedQueue();
  const seen = new Set();
  const expectedPath = webhookPath(config);

  const server = NodeHttp.createServer(async (request, response) => {
    const path = new URL(request.url ?? "/", "http://localhost").pathname;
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
    console.log(`http://${config.listenHost}:${config.listenPort}${webhookPath(config)}`);
  } else {
    serve();
  }
}
