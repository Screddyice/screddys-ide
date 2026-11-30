// Pure logic for the iMessage bridge: config, BlueBubbles payloads, commands, and replies.
// bridge.mjs does the I/O.
import * as NodePath from "node:path";

const MAX_REPLY_CHARS = 4000;
const MORE = "\n\n… Open Screddy for the rest.";

export const HELP_TEXT = [
  "Text me to drive Screddy:",
  "new: <task> — start a thread in your default project",
  "new <project>: <task> — start one in a named project",
  "status — what's running, in a few short texts",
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
  if (raw.proactive !== undefined && typeof raw.proactive !== "boolean") {
    fail("proactive", "must be true or false");
  }
  // Unsolicited texts. Defaults to on when autopilot is on, so existing configs keep their behavior.
  const proactive = raw.proactive === undefined ? raw.autopilot === true : raw.proactive === true;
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
    proactive,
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
/** True for iMessage tapbacks and emoji reactions, which the bridge should ignore. */
export function isReactionMessage(data, type) {
  if (typeof type === "string" && /reaction|tapback/i.test(type)) return true;
  const associated = data?.associated_message_type ?? data?.associatedMessageType;
  if (typeof associated === "number" && Math.abs(associated) >= 2000 && Math.abs(associated) < 3000) {
    return true;
  }
  if (typeof associated === "string" && /^(200[0-9]|2[0-9]{3})$/.test(associated)) return true;
  if (data?.itemType === "reaction" || data?.isReaction === true) return true;
  return false;
}

export function incomingFromWebhook(body, config = {}) {
  if (typeof body?.type === "string" && /reaction|tapback/i.test(body.type)) return undefined;
  if (body?.type !== "new-message") return undefined;
  const data = body.data;
  if (!data) return undefined;
  if (isReactionMessage(data, body.type)) return undefined;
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
  if (lower === "status" || isStatusQuestion(text)) return { kind: "status" };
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
export function routeText(config, command, current, brief, context) {
  if (command.kind === "new") return command;
  if (command.kind !== "send") throw new Error(`"${command.kind}" does not run a thread.`);
  const packed =
    context !== undefined && config.operator
      ? operatorMessage({
          brief: current ? "" : brief,
          summary: context.summary,
          turns: context.turns,
          ideState: context.ideState,
          userText: command.message,
        })
      : command.message;
  if (current) return { ...command, threadId: current, message: packed };
  if (!config.operator) return null;
  return {
    kind: "new",
    project: undefined,
    title: OPERATOR_TITLE,
    message:
      context === undefined
        ? `${brief.trim()}\n\n---\n\nMy text: ${command.message}`
        : packed,
  };
}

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
  const provider = action.provider ? ["--provider", action.provider, "--model", action.model] : [];
  return ["thread", "start", project, ...title, ...provider, ...tail];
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
  return { threadId, text: shorten(plainRunFailure(result.status, result.error)) };
}

// Ids, session keys and run keys mean nothing in a text message.
const RAW_ID =
  /\b(?:provider-(?:session|instance):\S+|run:\S+|thread:\S+|mcp(?::|%3A)\S+|t3-thread:\/\/\S+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/giu;

/** A plain sentence for a run that didn't finish, with no raw ids or error class names. */
export function plainRunFailure(status, error) {
  const detail = typeof error === "string" ? error : "";
  if (status === "interrupted" || status === "cancelled" || status === "canceled") {
    return "That run was stopped before it finished. Text me again to pick it back up.";
  }
  if (
    /provider session|provider instance|open .*session|did not advertise|authentication required|ACP transport|not (?:signed|logged) in/iu.test(
      detail,
    )
  ) {
    return "The assistant couldn't start its model just now, so that didn't run. Text me again, or say use Claude.";
  }
  if (/credit|quota|usage limit|rate limit|too many requests|429/iu.test(detail)) {
    return "The model is out of usage right now, so that didn't run. Say use Claude or use Cursor to switch.";
  }
  const cleaned = detail
    .replace(RAW_ID, "")
    .replace(/\b[A-Z][A-Za-z]+(?:Error|Exception)\b:?/gu, "")
    .replace(/\s+/gu, " ")
    .replace(/\s+([.,:;])/gu, "$1")
    .trim()
    .replace(/[.:\s]+$/u, "");
  return cleaned
    ? `That run didn't finish: ${cleaned}.`
    : "That run didn't finish. Open Screddy to see what happened.";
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
    const title = (thread.title ?? "").trim();
    if (!thread.latestRunId || thread.settled || thread.snoozed || skip.includes(thread.threadId)) {
      continue;
    }
    // The live texting assistant is already in `skip`. Extra "Texting assistant"
    // clones and automated/harness chats should never be texted to Shawn.
    if (title === OPERATOR_TITLE) continue;
    if (
      isAutomatedChat({
        title,
        project: thread.projectPath || thread.cwd || thread.path || thread.project || thread.projectName || "",
      })
    ) {
      continue;
    }
    if (!AUTOPILOT_STATUSES.has(thread.status)) continue;
    if (seen && seen[thread.threadId] !== thread.latestRunId) {
      triggers.push({
        threadId: thread.threadId,
        title: thread.title,
        status: thread.status,
        latestRunId: thread.latestRunId,
      });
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
    "Write any ASK or DONE text as short natural plain sentences, no markdown, no links, no t3-thread:// URIs. Split separate thoughts with a line that is only ---.",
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


/** Running or waiting chats, matching the statuses the Agent Swarm sidebar treats as active. */
export const ACTIVE_RUN_STATUSES = new Set([
  "preparing",
  "queued",
  "starting",
  "running",
  "waiting",
]);

const STATUS_QUESTION = [
  /^status$/u,
  /^what(?:'s|s| is| are)?(?: the)?(?: current)?(?: tasks?| threads?| agents?| chats?)?(?: are)?(?: you)?(?: running| doing| up to)(?: right now)?$/u,
  /^what(?:'s|s| is)? running(?: right now)?$/u,
  /^what(?:'s|s| is)?(?: going on| happening)(?: right now)?$/u,
  /^what(?:'s|s| is)? waiting(?: on me)?$/u,
  /^(?:how many|any) agents(?: are(?: running| there)?)?(?: right now)?$/u,
  /^(?:what )?tasks are you running(?: right now)?$/u,
  /^anything waiting(?: on me)?$/u,
  /^(?:can you |could you |would you |please )?(?:help me )?(?:see |check |tell me |show me )?(?:what(?:'s|s| is) running|what(?:'s|s| is) going on|what(?:'s|s| is) happening|what(?:'s|s| is) being worked on).*$/u,
  /^(?:what(?:'s|s| is) left(?: to do)?|what(?:'s|s| is) left to do)(?: right now)?$/u,
  /^(?:what )?(?:needs|needed) (?:me|shawn)(?: right now)?$/u,
  /^(?:is )?anything i need to (?:do|know|step in(?: for)?)(?:.*)?$/u,
];

/** True for questions about what's running, waiting, finished, left, or how many agents are at work. */
export function isStatusQuestion(text) {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[\u2018\u2019]/gu, "'")
    .replace(/[?.!]+$/gu, "")
    .trim();
  return STATUS_QUESTION.some((pattern) => pattern.test(t));
}

/** Turns markdown and t3-thread:// URIs into the plain words that should be texted. */
export function stripMarkdown(text) {
  let s = String(text ?? "").replace(/\r\n/gu, "\n");
  s = s.replace(/\[([^\]]+)\]\((?:t3-thread:[^)]+|https?:[^)]+|mailto:[^)]+)\)/giu, "$1");
  s = s.replace(/t3-thread:\/\/[^\s)]+/giu, "");
  s = s.replace(/\bhttps?:\/\/[^\s)]+/giu, "");
  s = s.replace(/^#{1,6}\s+/gmu, "");
  s = s.replace(/```(?:\w*\n)?([\s\S]*?)```/gu, "$1");
  s = s.replace(/`([^`]+)`/gu, "$1");
  s = s.replace(/\*\*([^*]+)\*\*/gu, "$1");
  s = s.replace(/__([^_]+)__/gu, "$1");
  s = s.replace(/(?<!\w)\*([^*]+)\*(?!\w)/gu, "$1");
  s = s.replace(/(?<!\w)_([^_]+)_(?!\w)/gu, "$1");
  s = s.replace(/[ \t]+\n/gu, "\n");
  s = s.replace(/\n{3,}/gu, "\n\n");
  return s.trim();
}

/**
 * One short iMessage per part. Splits on a --- line or a blank line after markdown is stripped.
 */
export function splitPlainTexts(text) {
  const stripped = stripMarkdown(text);
  if (!stripped) return [];
  const parts = stripped
    .split(/\n\s*---\s*\n|\n{2,}/u)
    .map((part) => part.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [stripped];
}

const TICKET_RE = /\bSCR-\d+\b/giu;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu;
const PATH_RE = /(?:^|[\s(])(\/(?:Users|home|tmp|fixture|var|opt|Applications)\/[^\s,;:)]+)/gu;
const ENTRIES_RE = /\b\d+\s+entries\b/giu;
const MCP_RE = /\bmcp:[a-z0-9._%-]+/giu;
const RUN_THREAD_RE = /\brun:thread:[^\s]+/giu;

/** Strips ticket keys, thread IDs, leftover links, file paths and "N entries" from a text. */
export function sanitizePlainText(text) {
  let s = stripMarkdown(text);
  s = s.replace(TICKET_RE, "");
  s = s.replace(MCP_RE, "");
  s = s.replace(RUN_THREAD_RE, "");
  s = s.replace(UUID_RE, "");
  s = s.replace(/\b[0-9a-f]{32,}\b/giu, "");
  s = s.replace(PATH_RE, " ");
  s = s.replace(ENTRIES_RE, "");
  s = s.replace(/[ \t]{2,}/gu, " ");
  s = s.replace(/[ \t]*,[ \t]*,/gu, ",");
  s = s.replace(/\(\s*\)/gu, "");
  s = s.replace(/[ \t]+([.,;:])/gu, "$1");
  s = s.replace(/^[ \t]*[,;:\-\u2013\u2014]+[ \t]*/gu, "");
  s = s.replace(/[ \t]{2,}/gu, " ");
  s = s.replace(/\n{3,}/gu, "\n\n");
  return s.trim();
}

/** A chat title in words Shawn can use, with ticket prefixes and IDs removed. */
export function humanizeTitle(title) {
  let s = String(title ?? "");
  s = s.replace(/^\s*SCR-\d+\s*[:\-\u2013\u2014]?\s*/iu, "");
  s = sanitizePlainText(s);
  return s || "that work";
}

/** True when a user-facing text still leaks an internal ID, link, path or "N entries". */
export function hasInternalIds(text) {
  const s = String(text ?? "");
  if (/\bSCR-\d+\b/i.test(s)) return true;
  if (/t3-thread:\/\//i.test(s)) return true;
  if (/\bhttps?:\/\//i.test(s)) return true;
  if (/\bmcp:[a-z0-9._%-]+/i.test(s)) return true;
  if (/\brun:thread:/i.test(s)) return true;
  if (/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i.test(s)) return true;
  if (/(?:^|[\s(])\/(?:Users|home|tmp|fixture|var|opt|Applications)\//.test(s)) return true;
  if (/\b\d+\s+entries\b/i.test(s)) return true;
  return false;
}

const AGENT_COUNT_WORD = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

/**
 * True when a status burst both says nothing is running and names a positive agent
 * count, or names two different counts.
 */
export function hasContradictoryAgentCount(texts) {
  const list = Array.isArray(texts) ? texts : [String(texts ?? "")];
  const joined = list.join("\n");
  const idle =
    /\b(nothing is running|nothing else is running|only this texting chat is running|no agents are running|zero agents)\b/i;
  const counts = [];
  const re =
    /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d+)\s+agents?\b/giu;
  let match;
  while ((match = re.exec(joined))) {
    const raw = match[1].toLowerCase();
    const n = Object.hasOwn(AGENT_COUNT_WORD, raw) ? AGENT_COUNT_WORD[raw] : Number(raw);
    if (Number.isFinite(n)) counts.push(n);
  }
  if (new Set(counts).size > 1) return true;
  if (idle.test(joined) && counts.some((n) => n > 0)) return true;
  return false;
}

/** The help menu, or a close copy of it. Never send this unless Shawn texted "help". */
export function looksLikeHelpMenu(text) {
  const s = String(text ?? "");
  return /Text me to drive Screddy/i.test(s) || /\bnew: <task>\b/i.test(s);
}

/**
 * Internal probes, tool checks and install checks are not user-facing work.
 * A real task that happens to mention a ticket key is still meaningful.
 */
const SECRET_ENV_NAME = /(?:TOKEN|API_KEY|SECRET|PASSWORD|BEARER|CREDENTIAL|PASSWD)/i;

/**
 * Strips secret env values out of a log line. Uses this process's env when `env` is omitted.
 * Never log the env object itself.
 */
export function redactLogText(text, env = process.env) {
  let s = String(text ?? "");
  const values = Object.entries(env ?? {})
    .filter(([name, value]) => SECRET_ENV_NAME.test(name) && typeof value === "string" && value.length >= 4)
    .map(([, value]) => value)
    .sort((a, b) => b.length - a.length);
  for (const value of values) {
    s = s.split(value).join("<redacted>");
  }
  s = s.replace(
    /\b([A-Z][A-Z0-9_]*(?:TOKEN|API_KEY|SECRET|PASSWORD|BEARER|CREDENTIAL|PASSWD)[A-Z0-9_]*)\s*[=:]\s*(?:"[^"]*"|'[^']*'|\S+)/g,
    "$1=<redacted>",
  );
  s = s.replace(
    /"([A-Z][A-Z0-9_]*(?:TOKEN|API_KEY|SECRET|PASSWORD|BEARER|CREDENTIAL|PASSWD)[A-Z0-9_]*)"\s*:\s*"(?:\\.|[^"\\])*"/g,
    '"$1":"<redacted>"',
  );
  return s;
}

/**
 * Test, harness and automated chats — for example "Grok session check (auto test)" or work
 * under ide-grok-fix — should never be texted to Shawn as status or proactive updates.
 */
export function isAutomatedChat({ title = "", text = "", project = "" } = {}) {
  const hay = `${title}\n${text}\n${project}`;
  if (/\(auto test\)|\bauto[- ]?test\b/i.test(hay)) return true;
  if (/\bsession check\b/i.test(hay)) return true;
  if (/ide-grok-fix/.test(hay)) return true;
  if (/\banother texting assistant\b/i.test(hay)) return true;
  return false;
}

export function isInternalWork(title = "", text = "", project = "") {
  if (isAutomatedChat({ title, text, project })) return true;
  const s = `${title}\n${text}`;
  if (
    /\b(tool check|install check|memsync probe|corpus tool|jev tool|delegated count|smoke (?:test|check))\b/i.test(
      s,
    )
  ) {
    return true;
  }
  if (/\bnothing was changed\b/i.test(s) && /\bno pull request\b/i.test(s)) return true;
  if (/^\s*SCR-\d+\s*$/i.test(String(title ?? "").trim())) return true;
  return false;
}

/** Outgoing iMessage parts: sanitized, and with the help menu dropped unless it was asked for. */
export function outgoingParts(text, { allowHelp = false } = {}) {
  const parts = splitPlainTexts(text)
    .map((part) => sanitizePlainText(part))
    .filter(Boolean);
  return allowHelp ? parts : parts.filter((part) => !looksLikeHelpMenu(part));
}

const NUMBER_WORDS = {
  0: "zero",
  1: "one",
  2: "two",
  3: "three",
  4: "four",
  5: "five",
  6: "six",
  7: "seven",
  8: "eight",
  9: "nine",
  10: "ten",
  11: "eleven",
  12: "twelve",
};

const countWords = (n) => NUMBER_WORDS[n] ?? String(n);

/**
 * Live IDE snapshot used in the assistant's context pack and in local status texts.
 * `threads` are the ones with a run in progress. The texting-assistant thread is flagged
 * so it can be left out of the task list. The agent count is always the number of
 * user-facing work threads actually running, never an inflated sync total.
 */
export function ideStateFromThreads(
  threads,
  { projectNames = {}, assistantThreadIds = [], pending = [], finished = [], remaining } = {},
) {
  const assistantIds = new Set(assistantThreadIds);
  const running = [];
  for (const thread of threads ?? []) {
    if (!ACTIVE_RUN_STATUSES.has(thread.status)) continue;
    const title = (thread.title ?? "").trim() || "Untitled thread";
    const isAssistant = assistantIds.has(thread.threadId) || title === OPERATOR_TITLE;
    const internal = isInternalWork(title, thread.goal ?? "");
    running.push({
      threadId: thread.threadId,
      title,
      project: projectNames[thread.projectId] || thread.projectName || undefined,
      goal: thread.goal || title,
      status: thread.status,
      isAssistant,
      internal,
      isSubagent:
        Boolean(thread.parentThreadId) || thread.relationshipToParent === "subagent",
    });
  }
  const work = running.filter((thread) => !thread.isAssistant && !thread.internal);
  const working = work.filter((thread) => thread.status !== "waiting");
  const waiting = [];
  const needScore = (need) => {
    if (/approv/i.test(need) || /sign[ -]?in/i.test(need)) return 3;
    if (/answer|question|decision/i.test(need) && !/^it's waiting for an answer$/i.test(need)) return 2;
    return 1;
  };
  const addNeed = (title, need) => {
    if (isInternalWork(title, need)) return;
    const key = humanizeTitle(title).toLowerCase();
    const existing = waiting.findIndex((item) => humanizeTitle(item.title).toLowerCase() === key);
    if (existing >= 0) {
      if (needScore(need) > needScore(waiting[existing].need)) waiting[existing] = { title, need };
      return;
    }
    waiting.push({ title, need });
  };
  for (const thread of work) {
    if (thread.status === "waiting") addNeed(thread.title, "it's waiting for an answer");
  }
  for (const item of pending ?? []) {
    addNeed(item.title, item.need);
  }
  const finishedItems = (finished ?? []).filter(
    (item) => !isInternalWork(item.title, item.outcome ?? ""),
  );
  const remainingItems =
    remaining === undefined
      ? work.map((thread) => ({
          title: thread.title,
          leftover:
            thread.status === "waiting"
              ? `${humanizeTitle(thread.title)} still needs to be finished`
              : `${humanizeTitle(thread.title)} is still in progress`,
        }))
      : remaining.filter((item) => !isInternalWork(item.title, item.leftover ?? ""));
  return {
    threads: running,
    work,
    agentCount: working.length,
    waiting,
    finished: finishedItems,
    remaining: remainingItems,
  };
}

const capCount = (n) => countWords(n).replace(/^\w/u, (c) => c.toUpperCase());

const theTitle = (title) => {
  const t = humanizeTitle(title);
  return /^(the|a|an)\s/i.test(t) ? t : `the ${t}`;
};

const describeWork = (thread) => {
  const title = humanizeTitle(thread.title);
  const project = thread.project ? ` in ${thread.project}` : "";
  const raw = thread.goal && thread.goal !== thread.title ? thread.goal : "";
  const goal = sanitizePlainText(raw).replace(/\.$/u, "");
  if (goal && goal.toLowerCase() !== title.toLowerCase()) {
    return `${title}${project} is ${goal}.`;
  }
  return `${title}${project} is still running.`;
};

const needAction = (item) => {
  const need = String(item.need ?? "")
    .trim()
    .replace(/\.$/u, "");
  const named = theTitle(item.title);
  if (/approv/i.test(need)) return `approve ${named}`;
  if (/sign[ -]?in/i.test(need)) return `sign in for ${named}`;
  if (/answer|question|decision/i.test(need)) {
    return `answer a question on ${named}`;
  }
  if (need) {
    const cleaned = need.replace(/^(it needs|it's waiting for|its waiting for|waiting for)\s+/iu, "");
    return `${cleaned} for ${named}`;
  }
  return `step in on ${named}`;
};

const describeFinished = (item) => {
  const title = humanizeTitle(item.title);
  const outcome = sanitizePlainText(item.outcome ?? "").replace(/\.$/u, "");
  if (!outcome) return `${title} finished.`;
  if (outcome.toLowerCase().includes(title.toLowerCase())) return `${outcome}.`;
  return `${title} finished. ${outcome}.`;
};

/** Compact live state for the assistant, in plain lines. */
export function formatIdeState(state) {
  if (!state) return "No live IDE state was available.";
  const lines = [];
  const work = (state.work ?? (state.threads ?? []).filter((thread) => !thread.isAssistant && !thread.internal));
  const working = work.filter((thread) => thread.status !== "waiting");
  const assistant = (state.threads ?? []).find((thread) => thread.isAssistant);
  if (working.length === 0) {
    lines.push("Running threads: none.");
  } else {
    lines.push("Running threads:");
    for (const thread of working) {
      const project = thread.project ? ` in ${thread.project}` : "";
      const goal = thread.goal && thread.goal !== thread.title ? `: ${sanitizePlainText(thread.goal)}` : "";
      lines.push(`- ${humanizeTitle(thread.title)}${project} (${thread.status})${goal}`);
    }
  }
  if (assistant) lines.push(`The texting-assistant chat itself is ${assistant.status}.`);
  const n = working.length;
  lines.push(n === 1 ? "Agents running: 1." : `Agents running: ${n}.`);
  if (state.finished?.length) {
    lines.push("Recently finished:");
    for (const item of state.finished) lines.push(`- ${describeFinished(item)}`);
  } else {
    lines.push("Recently finished: nothing you asked for.");
  }
  if (state.remaining?.length) {
    lines.push("Left to do:");
    for (const item of state.remaining) {
      lines.push(`- ${sanitizePlainText(item.leftover || humanizeTitle(item.title))}`);
    }
  } else {
    lines.push("Left to do: nothing.");
  }
  if (!state.waiting?.length) lines.push("Waiting on Shawn: nothing.");
  else {
    lines.push("Waiting on Shawn:");
    for (const item of state.waiting) lines.push(`- ${humanizeTitle(item.title)}: ${sanitizePlainText(item.need)}`);
  }
  return lines.join("\n");
}

/**
 * Always four short plain texts: what's running now (with one consistent agent count),
 * what finished, what's left, and what needs Shawn, with the exact action.
 */
export function naturalStatusTexts(state) {
  const work =
    state?.work ??
    (state?.threads ?? []).filter((thread) => !thread.isAssistant && !thread.internal);
  const working = work.filter((thread) => thread.status !== "waiting");
  const n = working.length;
  const workingText =
    n === 0
      ? "Nothing is running right now."
      : `${n === 1 ? "One agent is running." : `${capCount(n)} agents are running.`} ${working
          .map(describeWork)
          .join(" ")}`;

  const finished = state?.finished ?? [];
  const finishedText =
    finished.length === 0
      ? "Nothing you asked for has finished since the last update."
      : finished.length === 1
        ? describeFinished(finished[0])
        : `${capCount(finished.length)} things finished. ${finished.map(describeFinished).join(" ")}`;

  const remaining = state?.remaining ?? [];
  const leftText =
    remaining.length === 0
      ? "Nothing is left to do right now."
      : remaining.length === 1
        ? `${sanitizePlainText(remaining[0].leftover || `${humanizeTitle(remaining[0].title)} is still left`)}.`
        : `${capCount(remaining.length)} things are left. ${remaining
            .map((item) => sanitizePlainText(item.leftover || `${humanizeTitle(item.title)} is still left`))
            .map((part) => (part.endsWith(".") ? part : `${part}.`))
            .join(" ")}`;

  const waiting = (state?.waiting ?? []).filter((item) => !isInternalWork(item.title, item.need));
  const needText =
    waiting.length === 0
      ? "Nothing needs you right now."
      : waiting.length === 1
        ? `I need you to ${needAction(waiting[0])}.`
        : `${capCount(waiting.length)} things need you. ${waiting
            .map((item) => `I need you to ${needAction(item)}.`)
            .join(" ")}`;

  return [workingText, finishedText, leftText, needText].map((part) => sanitizePlainText(part)).filter(Boolean);
}

/** Fold a just-happened event into a snapshot so a proactive burst uses the same four texts. */
export function applyProactiveEvent(state, event, text) {
  const next = {
    threads: state?.threads ?? [],
    work: state?.work ?? [],
    agentCount: state?.agentCount ?? 0,
    waiting: [...(state?.waiting ?? [])],
    finished: [...(state?.finished ?? [])],
    remaining: [...(state?.remaining ?? [])],
  };
  const kind = event?.kind ?? event?.status;
  const title = event?.title || "that work";
  const outcome = sanitizePlainText(text ?? event?.outcome ?? event?.text ?? "");
  if (kind === "completed" || kind === "failed" || kind === "idle") {
    next.finished = [
      ...next.finished.filter((item) => item.title !== title),
      {
        title,
        outcome:
          kind === "failed"
            ? `${humanizeTitle(title)} failed${outcome ? `. ${outcome}` : ""}`
            : outcome || `${humanizeTitle(title)} finished`,
      },
    ];
    next.remaining = next.remaining.filter((item) => item.title !== title);
  }
  if (kind === "waiting" || event?.needsYou) {
    next.waiting = [
      ...next.waiting.filter((item) => item.title !== title),
      { title, need: outcome || "it needs an answer from you" },
    ];
  }
  return next;
}

export const MEMORY_MAX_TURNS = 24;
export const MEMORY_SUMMARY_MAX = 1500;

const oneLine = (text) => text.replace(/\s+/gu, " ").trim();

export function emptyConversation() {
  return { summary: "", turns: [] };
}

/** Accepts a stored conversation object, or returns a fresh empty one. */
export function loadConversation(raw) {
  if (!raw || typeof raw !== "object") return emptyConversation();
  const summary = typeof raw.summary === "string" ? raw.summary : "";
  const turns = [];
  if (Array.isArray(raw.turns)) {
    for (const turn of raw.turns) {
      if (!turn || (turn.role !== "user" && turn.role !== "assistant")) continue;
      if (typeof turn.text !== "string" || !turn.text.trim()) continue;
      turns.push({
        role: turn.role,
        text: turn.text,
        at: typeof turn.at === "number" ? turn.at : undefined,
      });
    }
  }
  return capConversation({ summary, turns });
}

export function summarizeTurns(previous, turns) {
  const lines = (turns ?? []).map(
    (turn) => `${turn.role === "user" ? "Shawn" : "You"}: ${oneLine(turn.text)}`,
  );
  const added = lines.join(" ");
  const base = previous?.trim() ? `${previous.trim()} ${added}` : added;
  if (base.length <= MEMORY_SUMMARY_MAX) return base;
  return `… ${base.slice(-MEMORY_SUMMARY_MAX)}`;
}

export function capConversation(memory, maxTurns = MEMORY_MAX_TURNS) {
  const turns = memory?.turns ?? [];
  if (turns.length <= maxTurns) {
    return { summary: memory?.summary ?? "", turns };
  }
  const overflow = turns.slice(0, turns.length - maxTurns);
  return {
    summary: summarizeTurns(memory?.summary ?? "", overflow),
    turns: turns.slice(-maxTurns),
  };
}

export function recordTurn(memory, role, text, at) {
  const current = loadConversation(memory);
  return capConversation({
    summary: current.summary,
    turns: [...current.turns, { role, text, at }],
  });
}

/** The block sent to the assistant so it can use recent texts and live IDE state. */
export function formatContext({ summary, turns = [], ideState } = {}) {
  const hasSummary = Boolean(summary?.trim());
  const hasTurns = turns.length > 0;
  const hasState = ideState !== undefined && ideState !== null;
  if (!hasSummary && !hasTurns && !hasState) return "";
  const lines = ["[context]"];
  if (hasSummary) {
    lines.push("Earlier conversation:", summary.trim());
  }
  if (hasTurns) {
    lines.push("Recent texts:");
    for (const turn of turns) {
      lines.push(`${turn.role === "user" ? "Shawn" : "You"}: ${turn.text}`);
    }
  }
  if (hasState) {
    lines.push("Live IDE state:", formatIdeState(ideState));
  }
  lines.push("[/context]");
  return lines.join("\n");
}

/**
 * The message written into the durable assistant thread: optional opening brief,
 * the context pack, then the latest text.
 */
export function operatorMessage({ brief = "", summary, turns = [], ideState, userText }) {
  const context = formatContext({ summary, turns, ideState });
  const my = `My text: ${userText}`;
  if (brief.trim() && context) return `${brief.trim()}\n\n---\n\n${context}\n\n${my}`;
  if (brief.trim()) return `${brief.trim()}\n\n---\n\n${my}`;
  if (context) return `${context}\n\n${my}`;
  return userText;
}

export const QUIET_HOURS = {
  timeZone: "America/Los_Angeles",
  startHour: 23,
  endHour: 7,
};

export function hourInZone(now, timeZone = QUIET_HOURS.timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    hourCycle: "h23",
  }).formatToParts(now);
  return Number(parts.find((part) => part.type === "hour")?.value);
}

/** Quiet hours are 11 PM to 7 AM in America/Los_Angeles, for non-urgent proactive texts. */
export function isQuietHours(now = new Date(), hours = QUIET_HOURS) {
  const hour = hourInZone(now, hours.timeZone ?? QUIET_HOURS.timeZone);
  const start = hours.startHour ?? QUIET_HOURS.startHour;
  const end = hours.endHour ?? QUIET_HOURS.endHour;
  return start > end ? hour >= start || hour < end : hour >= start && hour < end;
}

export function eventNeedsYou(event) {
  return Boolean(event?.needsYou || event?.kind === "waiting");
}

export function proactiveEventId(event) {
  return event?.id ?? `${event?.threadId ?? ""}:${event?.latestRunId ?? event?.kind ?? ""}`;
}

/**
 * Whether to text Shawn about an autopilot event, queue it for morning, or drop it.
 * Urgent items (approvals, questions, sign-ins, a chat waiting on him) go out immediately.
 */
/** True for a real outcome or blocker; false for internal checks, probes and help menus. */
export function isMeaningfulProactiveEvent(event = {}) {
  const text = event.text ?? event.outcome ?? "";
  if (looksLikeHelpMenu(text)) return false;
  if (isAutomatedChat({ title: event.title, text, project: event.project })) return false;
  if (isInternalWork(event.title, text, event.project)) return false;
  const kind = event.kind ?? event.status;
  if (event.needsYou || eventNeedsYou(event) || kind === "waiting") return true;
  if (kind === "failed" || kind === "completed" || kind === "idle") return true;
  return false;
}

export function proactiveDecision({
  enabled,
  event,
  text,
  now = new Date(),
  alreadySent = false,
} = {}) {
  if (!enabled) return { action: "drop", reason: "disabled" };
  if (alreadySent) return { action: "drop", reason: "deduped" };
  const packed = { ...event, text: event?.text ?? text };
  if (!isMeaningfulProactiveEvent(packed)) return { action: "drop", reason: "internal" };
  if (eventNeedsYou(packed) || packed.needsYou) return { action: "send", reason: "needs-you" };
  if (isQuietHours(now)) return { action: "queue", reason: "quiet-hours" };
  return { action: "send", reason: "now" };
}

/** Groups a tick's events so urgent and non-urgent updates are each one batch. */
export function batchProactiveEvents(events) {
  const urgent = [];
  const rest = [];
  for (const event of events ?? []) {
    if (eventNeedsYou(event)) urgent.push(event);
    else rest.push(event);
  }
  const batches = [];
  if (urgent.length) batches.push({ urgency: "urgent", events: urgent });
  if (rest.length) batches.push({ urgency: "normal", events: rest });
  return batches;
}

/** Events that can go out now, leaving the rest queued. */
export function flushProactiveQueue(queue, now = new Date()) {
  const send = [];
  const keep = [];
  for (const item of queue ?? []) {
    if (eventNeedsYou(item.event) || !isQuietHours(now)) send.push(item);
    else keep.push(item);
  }
  return { send, queue: keep };
}

/**
 * Sessions still working according to Agent Sync lines: a session whose last event is not
 * sessionEnd, reported in the last hour, or still working up to six hours after a prompt.
 */
export function runningSyncAgents(
  events,
  now,
  { recentMs = 60 * 60 * 1000, workingMs = 6 * 60 * 60 * 1000 } = {},
) {
  const last = new Map();
  for (const event of events ?? []) {
    if (typeof event?.sessionId !== "string" || !event.sessionId) continue;
    const at = typeof event.at === "number" ? event.at : Date.parse(event.at ?? "");
    if (!Number.isFinite(at)) continue;
    const previous = last.get(event.sessionId);
    if (!previous || at >= previous.at) last.set(event.sessionId, { ...event, at });
  }
  let count = 0;
  for (const event of last.values()) {
    if (event.event === "sessionEnd") continue;
    const age = now - event.at;
    if (event.event === "promptSubmit" || event.event === "sessionStart") {
      if (age <= workingMs) count += 1;
    } else if (age <= recentMs) {
      count += 1;
    }
  }
  return count;
}
