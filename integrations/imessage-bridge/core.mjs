// Pure logic for the iMessage bridge: config, BlueBubbles payloads, commands, and replies.
// bridge.mjs does the I/O.
import * as NodePath from "node:path";

const MAX_REPLY_CHARS = 4000;
const MORE = "\n\n… Open Screddy for the rest.";

export const HELP_TEXT = [
  "Text me to drive Screddy:",
  "new: <task> — start a thread in your default project",
  "new <project>: <task> — start one in a named project",
  "status — the current thread's state",
  "forget — stop sending texts to the current thread",
  "Anything else goes to the current thread.",
].join("\n");

const fail = (field, why) => {
  throw new Error(`imessage-bridge config: ${field} ${why}`);
};

const absolute = (value, field) => {
  if (typeof value !== "string" || !NodePath.isAbsolute(value))
    fail(field, "must be an absolute path");
  return value;
};

/** Validates the config file. Every setting that decides who gets in or what runs is required. */
export function loadConfig(raw, home) {
  if (raw === null || typeof raw !== "object") fail("file", "must hold a JSON object");
  if (typeof raw.blueBubblesUrl !== "string" || !/^https?:\/\//.test(raw.blueBubblesUrl)) {
    fail("blueBubblesUrl", "must be the BlueBubbles server's http(s) URL");
  }
  if (typeof raw.webhookToken !== "string" || raw.webhookToken.length < 32) {
    fail("webhookToken", "must be a random string of at least 32 characters");
  }
  if (
    !Array.isArray(raw.allowedSenders) ||
    raw.allowedSenders.length === 0 ||
    !raw.allowedSenders.every((sender) => typeof sender === "string" && normalizeHandle(sender))
  ) {
    fail("allowedSenders", "must list the phone numbers or emails allowed to text Screddy");
  }
  const baseDir = absolute(raw.baseDir ?? NodePath.join(home, ".screddys-ide"), "baseDir");
  // The desktop app writes this launcher for its bundled CLI.
  const rawCommand = raw.t3Command ?? NodePath.join(baseDir, "bin", "t3");
  const t3Command = Array.isArray(rawCommand) ? rawCommand : [rawCommand];
  absolute(t3Command[0], "t3Command");
  if (!t3Command.every((part) => typeof part === "string")) fail("t3Command", "must be strings");
  const listenHost = raw.listenHost ?? "127.0.0.1";
  if (listenHost !== "127.0.0.1" && listenHost !== "::1") {
    fail("listenHost", "must be 127.0.0.1 or ::1, because webhooks carry no signature");
  }
  const projects = {};
  for (const [name, dir] of Object.entries(raw.projects ?? {})) {
    projects[name.toLowerCase()] = absolute(dir, `projects.${name}`);
  }
  const listenPort = raw.listenPort ?? 4319;
  if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
    fail("listenPort", "must be a port number");
  }
  // Every address that reaches you, for when your iPhone sends from your number or an email.
  const rawHandles =
    raw.botHandle === undefined
      ? []
      : Array.isArray(raw.botHandle)
        ? raw.botHandle
        : [raw.botHandle];
  if (
    raw.botHandle !== undefined &&
    (rawHandles.length === 0 ||
      !rawHandles.every((handle) => typeof handle === "string" && normalizeHandle(handle)))
  ) {
    fail(
      "botHandle",
      "must be the phone number or email people text to reach Screddy, or a list of them",
    );
  }
  const botHandles = rawHandles.map(normalizeHandle);
  const botHandle = botHandles[0];
  let replyTo;
  if (raw.replyTo !== undefined) {
    if (typeof raw.replyTo !== "string" || !normalizeHandle(raw.replyTo)) {
      fail("replyTo", "must be the phone number or email that should receive replies");
    }
    replyTo = normalizeHandle(raw.replyTo);
  }
  if (raw.operator !== undefined && typeof raw.operator !== "boolean") {
    fail("operator", "must be true or false");
  }
  if (raw.autopilot !== undefined && typeof raw.autopilot !== "boolean") {
    fail("autopilot", "must be true or false");
  }
  if (raw.autopilot === true && raw.operator !== true) {
    fail("autopilot", "needs operator on, because the assistant chat decides each next step");
  }
  return {
    blueBubblesUrl: raw.blueBubblesUrl.replace(/\/+$/, ""),
    blueBubblesPasswordFile: absolute(raw.blueBubblesPasswordFile, "blueBubblesPasswordFile"),
    webhookToken: raw.webhookToken,
    allowedSenders: raw.allowedSenders.map(normalizeHandle),
    t3Command,
    baseDir,
    defaultProject: absolute(raw.defaultProject, "defaultProject"),
    projects,
    listenHost,
    listenPort,
    botHandle,
    botHandles,
    replyTo,
    operator: raw.operator === true,
    autopilot: raw.autopilot === true,
    jevCommand: raw.jevCommand === undefined ? undefined : absolute(raw.jevCommand, "jevCommand"),
  };
}

/** Phone numbers compare by digits, so "+1 (555) 555-0123" matches "+15555550123". Emails compare without case. */
function normalizeHandle(handle) {
  const value = handle.trim().toLowerCase();
  if (value.includes("@")) return value;
  const digits = value.replace(/[^\d]/g, "");
  return digits.length >= 7 ? `+${digits}` : "";
}

export function isAllowedSender(sender, allowedSenders) {
  if (typeof sender !== "string") return false;
  const handle = normalizeHandle(sender);
  return handle !== "" && allowedSenders.includes(handle);
}

/**
 * True when `chat` is the 1:1 iMessage thread with `handle`.
 * Group chats that merely include the handle are not a match.
 * BlueBubbles uses guids such as "any;-;name@icloud.com" or "iMessage;-;+15555550123".
 */
export function isDirectChatWithHandle(chat, handle) {
  const wanted = normalizeHandle(handle);
  if (!wanted || !chat || typeof chat !== "object") return false;
  if (
    normalizeHandle(typeof chat.chatIdentifier === "string" ? chat.chatIdentifier : "") === wanted
  ) {
    return true;
  }
  if (typeof chat.guid === "string") {
    const parts = chat.guid.split(";");
    // parts[1] === "-" is a direct chat; "+" is a group.
    if (
      parts.length >= 3 &&
      parts[1] === "-" &&
      normalizeHandle(parts.slice(2).join(";")) === wanted
    ) {
      return true;
    }
  }
  const participants = Array.isArray(chat.participants) ? chat.participants : [];
  const addresses = participants
    .map((participant) =>
      normalizeHandle(typeof participant === "string" ? participant : (participant?.address ?? "")),
    )
    .filter(Boolean);
  return addresses.length === 1 && addresses[0] === wanted;
}

/**
 * Chat GUID forms BlueBubbles may use for a 1:1 thread with `handle`.
 * This server stores direct chats as "any;-;<handle>" and also resolves
 * iMessage/SMS prefixes to that same row.
 */
export function directChatGuidCandidates(handle) {
  const normalized = normalizeHandle(handle);
  if (!normalized) return [];
  const guids = [`any;-;${normalized}`];
  if (normalized.startsWith("+")) {
    // Only ";-;" forms: ";+;" names a group chat, which must never receive a reply.
    guids.push(`iMessage;-;${normalized}`, `SMS;-;${normalized}`);
  } else {
    guids.push(`iMessage;-;${normalized}`);
  }
  return guids;
}

/** The chat to send a reply in, before a live BlueBubbles lookup. */
export function preferredReplyChatGuid(config, incomingChatGuid) {
  if (config.replyTo) return directChatGuidCandidates(config.replyTo)[0];
  return incomingChatGuid;
}

/** Where a chat's thread is saved: the chat replies go to, so every address shares one thread. */
export function threadKey(config, incomingChatGuid) {
  return preferredReplyChatGuid(config, incomingChatGuid);
}

/** Who typed the message. In a same-account self-chat, handle is often empty and isFromMe is true. */
export function senderFromMessage(data) {
  if (data?.isFromMe) {
    const addressed = data.chats?.[0]?.lastAddressedHandle;
    if (typeof addressed === "string" && normalizeHandle(addressed)) return addressed;
  }
  const address = data?.handle?.address;
  return typeof address === "string" ? address : undefined;
}

/**
 * The incoming text from a BlueBubbles webhook, or undefined to ignore it.
 * Without `botHandle`, isFromMe is dropped; with it, only the 1:1 chat with that address
 * counts, isFromMe included. The caller must drop the bridge's own replies or they loop.
 */
export function incomingFromWebhook(body, config = {}) {
  if (body?.type !== "new-message") return undefined;
  const data = body.data;
  if (!data) return undefined;
  const botHandles = config.botHandles ?? (config.botHandle ? [config.botHandle] : []);
  const chat = data.chats?.[0];
  if (data.isFromMe && botHandles.length === 0) return undefined;
  if (botHandles.length > 0 && !botHandles.some((handle) => isDirectChatWithHandle(chat, handle))) {
    return undefined;
  }
  const text = typeof data.text === "string" ? data.text.trim() : "";
  const sender = senderFromMessage(data);
  if (!text || typeof sender !== "string" || typeof data.guid !== "string") return undefined;
  // BlueBubbles adds `chats` to most message events; a direct chat's guid is
  // derived from the sender when it does not.
  const chatGuid = chat?.guid ?? `iMessage;-;${sender}`;
  return { guid: data.guid, text, sender, chatGuid };
}

/**
 * Remembers texts the bridge just sent so their webhooks can be ignored.
 * In a same-account chat, those webhooks look like any other isFromMe message.
 */
export function sentMessageLog({ ttlMs = 10 * 60 * 1000, now = Date.now } = {}) {
  const sent = new Map();
  const keyFor = (chatGuid, text) => `${chatGuid}\n${text}`;
  const prune = (t) => {
    for (const [key, exp] of sent) if (exp <= t) sent.delete(key);
  };
  return {
    remember(chatGuid, text, guid) {
      const exp = now() + ttlMs;
      sent.set(keyFor(chatGuid, text), exp);
      if (typeof guid === "string" && guid) sent.set(`guid:${guid}`, exp);
    },
    /** Drops a text whose send failed, so the user sending the same words is not mistaken for an echo. */
    forget(chatGuid, text) {
      sent.delete(keyFor(chatGuid, text));
    },
    has(chatGuid, text, guid) {
      prune(now());
      if (typeof guid === "string" && guid && sent.has(`guid:${guid}`)) return true;
      return sent.has(keyFor(chatGuid, text));
    },
  };
}

/**
 * Messages keeps two copies of a text you send yourself, the sent one and the received one, under
 * different ids. The second copy of the same words in the same chat within `windowMs` is a repeat.
 */
export function recentTextLog({ windowMs = 30_000, now = Date.now } = {}) {
  const seen = new Map();
  return {
    isRepeat(chatKey, text) {
      const t = now();
      for (const [key, at] of seen) if (t - at > windowMs) seen.delete(key);
      const key = `${chatKey}\n${text.trim()}`;
      if (seen.has(key)) return true;
      seen.set(key, t);
      return false;
    },
  };
}

export function parseCommand(text) {
  const lower = text.trim().toLowerCase();
  if (lower === "help" || lower === "?") return { kind: "help" };
  if (lower === "status") return { kind: "status" };
  if (lower === "forget") return { kind: "forget" };
  const start = /^new(?:\s+([\w.-]+))?\s*:\s*([\s\S]*)$/i.exec(text.trim());
  if (start) {
    const message = start[2].trim();
    return message ? { kind: "new", project: start[1], message } : { kind: "help" };
  }
  return { kind: "send", message: text.trim() };
}

export const OPERATOR_TITLE = "Texting assistant";
export const WORKING_NOTICE = "Okay, I'll look into it. Give me a min.";

/**
 * Which thread a text goes to. With `operator` on, your first plain text starts one assistant
 * chat that opens with `brief`, and every later plain text goes to it unchanged.
 * Returns null when a plain text has no thread to go to.
 */
export function routeText(config, command, current, brief) {
  if (command.kind === "new") return command;
  if (command.kind !== "send") throw new Error(`"${command.kind}" does not run a thread.`);
  if (current) return { ...command, threadId: current };
  if (!config.operator) return null;
  return {
    kind: "new",
    project: undefined,
    title: OPERATOR_TITLE,
    message: `${brief.trim()}\n\n---\n\nMy text: ${command.message}`,
  };
}

/** Arguments for `t3`. The message itself goes on stdin ("-"), never on the command line. */
export function threadArgs(config, action) {
  // Without --log-level the CLI can print migration logs to stdout ahead of its JSON.
  const tail = ["-", "--wait", "--json", "--base-dir", config.baseDir, "--log-level", "error"];
  if (action.kind === "send") return ["thread", "send", action.threadId, ...tail];
  if (action.kind !== "new") throw new Error(`"${action.kind}" does not run a thread.`);
  let project = config.defaultProject;
  if (action.project !== undefined) {
    project = config.projects[action.project.toLowerCase()];
    if (project === undefined)
      throw new Error(`No project named "${action.project}" in the bridge config.`);
  }
  const title = action.title ? ["--title", action.title] : [];
  return ["thread", "start", project, ...title, ...tail];
}

const shorten = (text) =>
  text.length <= MAX_REPLY_CHARS ? text : text.slice(0, MAX_REPLY_CHARS - MORE.length) + MORE;

/**
 * Turns a finished `t3 thread … --wait --json` into the text to send back.
 * Exit 2 means the agent is waiting for an answer; exit 1 with no JSON means the CLI itself failed.
 */
export function replyFromRun({ code, stdout, stderr }) {
  // The result is the last line; anything a log printed before it is skipped.
  const last = stdout.trim().split("\n").at(-1) ?? "";
  let result;
  try {
    result = last.startsWith("{") ? JSON.parse(last) : undefined;
  } catch {
    result = undefined;
  }
  const threadId = typeof result?.threadId === "string" ? result.threadId : undefined;
  if (result === undefined) {
    const detail = stderr.trim().split("\n").at(-1) || `t3 exited with code ${code}`;
    return { threadId, text: `Screddy couldn't run that: ${detail}` };
  }
  if (code === 2 || result.status === "waiting") {
    return { threadId, text: "The agent is waiting for your answer. Open Screddy to respond." };
  }
  if (result.status === "completed") {
    return { threadId, text: shorten(result.reply?.trim() || "Done, with no reply text.") };
  }
  const reason = result.error ? `: ${result.error}` : ".";
  return { threadId, text: shorten(`The run stopped (${result.status})${reason}`) };
}

/** The run id a finished `t3 thread … --json` printed on its last line. */
export function runIdFromRun(stdout) {
  try {
    const runId = JSON.parse(stdout.trim().split("\n").at(-1) ?? "")?.runId;
    return typeof runId === "string" ? runId : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The assistant chat also wakes without you: when a swarm's parts or a delegated task finish, it
 * writes a report in a run the bridge never started. Returns every such finished run in
 * `messages` not yet in `reported`, oldest first, with the text to send you. Runs the bridge
 * started (already texted), a run still going, and NONE replies are left out.
 */
export function assistantWakeReports(thread, bridgeRuns, reported, messages) {
  const lastByRun = new Map();
  for (const message of messages) {
    if (message.role === "assistant" && typeof message.runId === "string") {
      lastByRun.set(message.runId, message.text);
    }
  }
  const reports = [];
  for (const [runId, text] of lastByRun) {
    if (bridgeRuns.has(runId) || reported.has(runId)) continue;
    if (runId === thread.latestRunId && thread.status !== "completed") continue;
    const reply = autopilotText(text);
    if (reply) reports.push({ runId, text: reply });
  }
  return reports;
}

const ASSISTANT_RUN_ACTIVE = new Set(["preparing", "queued", "starting", "running"]);

/**
 * The assistant run the bridge has finished looking at. A run still going stays unsettled, so
 * the next check reads it again instead of missing the report it ends with.
 */
export function settledAssistantRun(thread, previous) {
  return ASSISTANT_RUN_ACTIVE.has(thread.status) ? previous : thread.latestRunId;
}

const COMMAND_CONFIDENCE = 0.8;

/** The JEV request asking whether a text sends the assistant off to look into or do something. */
export function commandCheckRequest(text) {
  return {
    state: { text },
    questions: {
      is_command: {
        type: "noul",
        instructions:
          "A text message to a coding assistant that can look things up and act on my computer. Does answering it mean the assistant has to go look into, check, find or do something?",
        criteria: {
          true: "It asks the assistant to do, check, find, look into, show or change something, including polite questions like 'can you help me see...' or 'what's waiting on me?'.",
          false:
            "It is a greeting, thanks, small talk, a reaction, or a short reply like yes, no or ok that needs no work.",
        },
      },
    },
  };
}

/** True only for a confident yes; an error or an unsure answer counts as no. */
export function isConfidentCommand(resultText) {
  try {
    const score = JSON.parse(resultText)?.answers?.is_command?.noul;
    return typeof score === "number" && score >= COMMAND_CONFIDENCE;
  } catch {
    return false;
  }
}

const AUTOPILOT_STATUSES = new Set(["completed", "waiting", "failed"]);

/**
 * Chats whose latest run ended (finished, failed or waiting on you) since the last look.
 * With no earlier look (`seen` null) it only records where every chat is, so a restart doesn't
 * act on old runs. Running, settled and snoozed chats and those in `skip` are left alone.
 */
export function autopilotChanges(threads, seen, skip) {
  const next = { ...seen };
  const triggers = [];
  for (const thread of threads) {
    if (!thread.latestRunId || thread.settled || thread.snoozed || skip.includes(thread.threadId)) {
      continue;
    }
    if (!AUTOPILOT_STATUSES.has(thread.status)) continue;
    if (seen && seen[thread.threadId] !== thread.latestRunId) {
      triggers.push({ threadId: thread.threadId, title: thread.title, status: thread.status });
    }
    next[thread.threadId] = thread.latestRunId;
  }
  return { triggers, seen: next };
}

/** What the assistant chat is told when another chat stops. */
export function autopilotNote({ threadId, title, status }) {
  const why =
    status === "waiting"
      ? "is waiting for an answer or an approval"
      : status === "failed"
        ? "failed its last run"
        : "finished a step";
  return [
    `[autopilot] The chat "${title}" (${threadId}) ${why}. Read its latest messages with t3_thread_read, then do exactly one:`,
    "- If it has a clear next step, send that next prompt to it yourself with t3_thread_send (approve a safe pending prompt instead, if that is what it waits on), then reply with only NONE.",
    `- If it needs a decision, information or an approval that only I can give, reply "ASK ${title}: <one short question>".`,
    '- If the whole task is done, reply "DONE: Hey, I just completed <what>. <PR links> are merged in and <what> is live." (say "live" only if you checked).',
    "If you already texted DONE for this chat and this step adds nothing new, reply with only NONE.",
    "Follow the ask-first and merging rules from your instructions.",
  ].join("\n");
}

/** The text to send you for the assistant's autopilot reply; null when it handled it alone. */
export function autopilotText(reply) {
  const text = reply.trim();
  if (/^none\.?$/i.test(text)) return null;
  const ask = /^ASK\s+([\s\S]+)$/.exec(text);
  if (ask) return ask[1].trim();
  const done = /^DONE:\s*([\s\S]+)$/.exec(text);
  if (done) return done[1].trim();
  return text;
}

/** Runs jobs one at a time per key, so two texts in one chat never race. */
export function keyedQueue() {
  const tails = new Map();
  return (key, job) => {
    const run = (tails.get(key) ?? Promise.resolve()).then(job);
    const tail = run.then(
      () => {},
      () => {},
    );
    tails.set(key, tail);
    void tail.then(() => {
      if (tails.get(key) === tail) tails.delete(key);
    });
    return run;
  };
}
