// Persistent task ledger for the iMessage bridge.
// Tracks what Shawn asked for across restarts, and turns live IDE session
// activity into plain-language updates, reminders, and idle nudges.
// IDs, thread keys and file paths never appear in user-facing texts.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  ACTIVE_RUN_STATUSES,
  humanizeTitle,
  isAutomatedChat,
  isInternalWork,
  isOperatorThread,
  isQuietHours,
  isStatusQuestion,
  isSwitchConfirmation,
  naturalStatusTexts,
  parseCommand,
  sanitizePlainText,
} from "./core.mjs";

export const TASK_STATUSES = Object.freeze([
  "queued",
  "working",
  "blocked",
  "waiting_on_shawn",
  "done",
]);

export const FIRST_REMINDER_MS = 30 * 60 * 1000;
export const REMINDER_EVERY_MS = 2 * 60 * 60 * 1000;
export const IDLE_MS = 15 * 60 * 1000;
export const RECENT_DONE_MS = 12 * 60 * 60 * 1000;
// First ingest of a chat that has been quiet this long is not a fresh "needs you" episode.
export const STALE_WAITING_MS = 6 * 60 * 60 * 1000;

const WORK_STATUSES = ACTIVE_RUN_STATUSES;
const ACK =
  /^(yes|yep|yeah|y|no|nope|nah|ok|okay|sure|thanks|thank you|switch|please|go ahead|do it|sounds good)\.?$/iu;
const SWITCH_OR_MODELS = /^(models|use\s+\S+|switch\s+to\s+\S+)(?:\s+\S+){0,4}$/iu;
const SPLIT_ALSO =
  /(?:^|\n+|(?<=\.)\s+)(?:also,?|additionally,?|another thing(?:\s+I want)?|please also|and also)\s+/iu;

const defaultId = () => `t_${NodeCrypto.randomBytes(6).toString("hex")}`;

const asTime = (now) => {
  if (typeof now === "number" && Number.isFinite(now)) return now;
  if (now instanceof Date) return now.getTime();
  if (typeof now === "function") return asTime(now());
  return Date.now();
};

const iso = (ms) => new Date(ms).toISOString();

const cleanTitle = (text) => {
  let s = sanitizePlainText(
    String(text ?? "")
      .replace(/\s+/gu, " ")
      .trim(),
  );
  s = s.replace(
    /^(also,?|additionally,?|another thing(?:\s+I want)?|please also|and also)\s+/iu,
    "",
  );
  s = s.replace(
    /^(please\s+|can you\s+|could you\s+|I want to\s+|I(?:'d| would) like to\s+)/iu,
    "",
  );
  const sentence = s.split(/(?<=\.)\s+/)[0] ?? s;
  s = sentence.replace(/\.$/u, "").trim();
  if (s.length > 72) {
    const cut = s.slice(0, 72);
    const space = cut.lastIndexOf(" ");
    s = (space > 40 ? cut.slice(0, space) : cut).trim();
  }
  return s || "that work";
};

export function emptyLedger() {
  return { version: 1, tasks: [] };
}

export function parseLedger(raw) {
  if (!raw || typeof raw !== "object") return emptyLedger();
  const tasks = Array.isArray(raw.tasks) ? raw.tasks.map(normalizeTask).filter(Boolean) : [];
  return { version: 1, tasks };
}

function normalizeTask(raw) {
  if (!raw || typeof raw !== "object") return null;
  const status = TASK_STATUSES.includes(raw.status) ? raw.status : "queued";
  const title = cleanTitle(raw.title || raw.sourceText || "that work");
  const progress = Number.isFinite(raw.progress) ? Math.min(100, Math.max(0, raw.progress)) : 0;
  return {
    id: typeof raw.id === "string" && raw.id ? raw.id : defaultId(),
    title,
    sourceText: String(raw.sourceText ?? "").slice(0, 4000),
    threadId: typeof raw.threadId === "string" && raw.threadId ? raw.threadId : null,
    threadTitle: raw.threadTitle ? humanizeTitle(raw.threadTitle) : title,
    status,
    progress,
    progressNote: raw.progressNote
      ? sanitizePlainText(raw.progressNote)
      : progressLabel(progress, status),
    lastActivityAt: raw.lastActivityAt ?? raw.createdAt ?? null,
    blockerNote: raw.blockerNote ? sanitizePlainText(raw.blockerNote) : null,
    createdAt: raw.createdAt ?? iso(Date.now()),
    updatedAt: raw.updatedAt ?? raw.createdAt ?? iso(Date.now()),
    lastRemindedAt: raw.lastRemindedAt ?? null,
    reminderCount: Number(raw.reminderCount ?? 0) || 0,
    lastMilestoneAt: raw.lastMilestoneAt ?? null,
    lastMilestonePct: Number.isFinite(raw.lastMilestonePct) ? raw.lastMilestonePct : 0,
    waitingSince:
      raw.waitingSince === undefined
        ? status === "waiting_on_shawn" || status === "blocked"
          ? raw.updatedAt
          : null
        : raw.waitingSince,
    lastResumeAt: raw.lastResumeAt ?? null,
    lastNudgeAt: raw.lastNudgeAt ?? null,
    resumeCount: Number(raw.resumeCount ?? 0) || 0,
    activityPulses: Number(raw.activityPulses ?? 0) || 0,
    stepFinished: Boolean(raw.stepFinished),
    sourceChatKey: typeof raw.sourceChatKey === "string" ? raw.sourceChatKey : null,
    waitingEpisodeNotified: Boolean(raw.waitingEpisodeNotified),
  };
}

export function ledgerPath(baseDir) {
  return NodePath.join(baseDir, "imessage-task-ledger.json");
}

/** Durable on-disk ledger. Survives bridge restarts. Writes are atomic. */
export function openLedger(path, { fs = NodeFS, now = Date.now, id: makeId = defaultId } = {}) {
  const load = () => {
    try {
      return parseLedger(JSON.parse(fs.readFileSync(path, "utf8")));
    } catch (error) {
      if (error.code !== "ENOENT") {
        // A corrupt file should not take the bridge down; start a fresh ledger.
        return emptyLedger();
      }
      return emptyLedger();
    }
  };
  let data = load();
  const save = () => {
    const dir = NodePath.dirname(path);
    fs.mkdirSync(dir, { recursive: true });
    const temp = `${path}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
    fs.renameSync(temp, path);
  };
  return {
    read: () => data,
    write: (next) => {
      data = { version: 1, tasks: (next.tasks ?? data.tasks).map(normalizeTask).filter(Boolean) };
      save();
      return data;
    },
    reload: () => {
      data = load();
      return data;
    },
    now: () => asTime(now),
    id: makeId,
  };
}

/** True when the text is one of this bridge's own tracker or status messages. */
export function isOwnTrackerText(text) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return false;
  if (/^Sample status check, not a real update\b/iu.test(trimmed)) return true;
  if (/^I'll keep track of /iu.test(trimmed)) return true;
  if (/^Just a reminder:/iu.test(trimmed)) return true;
  if (
    /\b(?:one|two|three|four|five|six|seven|eight|nine|\d+) things are waiting on you\b/iu.test(
      trimmed,
    )
  ) {
    return true;
  }
  if (
    /\bwork (?:is stuck|is waiting on you)\./iu.test(trimmed) &&
    /\bI need you to\b/iu.test(trimmed)
  ) {
    return true;
  }
  if (/\bchat has gone quiet and might be stuck\b/iu.test(trimmed)) return true;
  if (/\bwork has been sitting idle\b/iu.test(trimmed)) return true;
  if (/^I haven't been able to start /iu.test(trimmed) && /\bI need you to\b/iu.test(trimmed)) {
    return true;
  }
  return false;
}

/** Commands, short acknowledgements and model switches are not new work to track. */
export function shouldIntake(text, command = parseCommand(text)) {
  const trimmed = String(text ?? "").trim();
  if (!trimmed) return false;
  if (command.kind === "help" || command.kind === "status" || command.kind === "forget")
    return false;
  if (command.kind === "models" || command.kind === "use") return false;
  if (isStatusQuestion(trimmed)) return false;
  if (isSwitchConfirmation(trimmed) || ACK.test(trimmed)) return false;
  // Numbered yes/no answers belong to the notify reply book, not a new task.
  if (/^(yes|no|yep|yeah|yup|nope|nah)\s+\d+$/iu.test(trimmed)) return false;
  if (SWITCH_OR_MODELS.test(trimmed)) return false;
  // Our own confirmations, reminders and sample texts must never be taken as new work.
  if (isOwnTrackerText(trimmed)) return false;
  const body = command.kind === "new" ? command.message : trimmed;
  return Boolean(String(body ?? "").trim());
}

/**
 * Split one text into separate asks. Numbered or bulleted lists, paragraph
 * breaks, and "also" / "another thing" markers become their own tasks.
 * A single request stays one task.
 */
export function splitTasks(text, command = parseCommand(text)) {
  if (!shouldIntake(text, command)) return [];
  const body = (command.kind === "new" ? command.message : text).trim();
  const listed = listItems(body);
  if (listed.length > 1) return listed.map((item) => draftFrom(item, body));
  const parts = alsoParts(body);
  if (parts.length > 1) return parts.map((item) => draftFrom(item, body));
  const paragraphs = body
    .split(/\n{2,}/u)
    .map((part) => part.trim())
    .filter((part) => looksLikeAsk(part));
  if (paragraphs.length > 1) return paragraphs.map((item) => draftFrom(item, body));
  return [draftFrom(body, body)];
}

function listItems(body) {
  const lines = body
    .split(/\n+/u)
    .map((line) => line.trim())
    .filter(Boolean);
  const items = [];
  for (const line of lines) {
    const match = /^(?:\(?\d+\)?[.)]|[-*•])\s+(.+)$/u.exec(line);
    if (match) items.push(match[1].trim());
  }
  if (
    items.length > 1 &&
    items.length === lines.filter((line) => /^(?:\(?\d+\)?[.)]|[-*•])\s+/u.test(line)).length
  ) {
    return items;
  }
  // "1. Foo 2. Bar" on one line
  const inline = body
    .split(/(?:^|\s)(?:\d+[.)]|[-*•])\s+/u)
    .map((part) => part.trim())
    .filter(Boolean);
  const markers = body.match(/(?:^|\s)(?:\d+[.)]|[-*•])\s+/gu) ?? [];
  if (markers.length > 1 && inline.length === markers.length) return inline;
  return [];
}

function alsoParts(body) {
  const chunks = body
    .split(SPLIT_ALSO)
    .map((part) => part.trim().replace(/^[,;:\-\s]+/u, ""))
    .filter(Boolean);
  if (chunks.length < 2) return [];
  return chunks.filter((part) => part.length > 0);
}

function looksLikeAsk(text) {
  const s = text.trim();
  if (s.length < 8) return false;
  return /^(please\b|make sure\b|set up\b|add\b|build\b|fix\b|check\b|i want\b|i'd like\b|another thing\b|also\b|can you\b|could you\b|remember\b|track\b|keep\b)/iu.test(
    s,
  );
}

function draftFrom(item, sourceText) {
  const title = cleanTitle(item);
  return { title, sourceText: String(item || sourceText).trim() };
}

export function addTasks(
  ledger,
  drafts,
  { now = Date.now, id: makeId = defaultId, sourceChatKey = null } = {},
) {
  const at = asTime(now);
  const tasks = [...(ledger.tasks ?? [])];
  const added = [];
  for (const draft of drafts ?? []) {
    const title = cleanTitle(draft.title || draft.sourceText);
    const open = tasks.find(
      (task) => task.status !== "done" && normalizeName(task.title) === normalizeName(title),
    );
    if (open) {
      open.sourceText = draft.sourceText || open.sourceText;
      open.updatedAt = iso(at);
      if (sourceChatKey) open.sourceChatKey = sourceChatKey;
      continue;
    }
    const task = normalizeTask({
      id: makeId(),
      title,
      sourceText: draft.sourceText || title,
      status: "queued",
      progress: 0,
      progressNote: progressLabel(0, "queued"),
      createdAt: iso(at),
      updatedAt: iso(at),
      lastActivityAt: iso(at),
      sourceChatKey,
    });
    tasks.push(task);
    added.push(task);
  }
  return { ledger: { version: 1, tasks }, added };
}

export function normalizeName(value) {
  return humanizeTitle(value)
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, " ")
    .trim();
}

export function titlesMatch(a, b) {
  const left = normalizeName(a);
  const right = normalizeName(b);
  if (!left || !right) return false;
  if (left === right) return true;
  if (left.length >= 8 && right.length >= 8 && (left.includes(right) || right.includes(left)))
    return true;
  const leftWords = new Set(left.split(" ").filter((w) => w.length > 2));
  const rightWords = right.split(" ").filter((w) => w.length > 2);
  if (leftWords.size === 0 || rightWords.length === 0) return false;
  const overlap = rightWords.filter((w) => leftWords.has(w)).length;
  return (
    overlap >= Math.min(3, rightWords.length, leftWords.size) &&
    overlap / Math.max(leftWords.size, rightWords.length) >= 0.6
  );
}

export function isWorkThread(thread, assistantIds = []) {
  if (!thread) return false;
  const title = (thread.title ?? "").trim();
  if (!title) return false;
  if (isOperatorThread({ threadId: thread.threadId, title }, assistantIds)) return false;
  if (isInternalWork(title, thread.goal ?? "", thread.projectPath || thread.project || ""))
    return false;
  if (
    isAutomatedChat({
      title,
      text: thread.goal ?? "",
      project: thread.projectPath || thread.cwd || thread.project || "",
    })
  ) {
    return false;
  }
  return true;
}

export function threadTimestamp(thread) {
  const raw =
    thread?.updatedAt ??
    thread?.updated_at ??
    thread?.completedAt ??
    thread?.completed_at ??
    thread?.lastActiveAt ??
    thread?.latestActivityAt ??
    thread?.endedAt ??
    thread?.updated;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw < 1e12 ? raw * 1000 : raw;
  const parsed = Date.parse(raw ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

export function needFromThread(thread) {
  const pending =
    thread?.pendingPrompt || thread?.pendingRequest || thread?.waitingOn || thread?.need;
  if (typeof pending === "string" && pending.trim()) return sanitizePlainText(pending);
  if ((thread?.pendingRequestCount ?? 0) > 0) return "answer a question or approve a prompt";
  if (thread?.needsYou === true) return "step in — it's waiting for you";
  if (thread?.status === "waiting") return "step in — it's waiting for you";
  if (thread?.status === "failed") return "check on it; the last run failed";
  return "step in";
}

/**
 * Map a live thread onto a ledger status. A finished run is not automatically
 * the whole task; "done" needs the thread to be settled, or an explicit mark.
 */
export function statusFromThread(thread, current = "queued") {
  if (!thread) return current === "done" ? "done" : current;
  if (
    thread.needsYou === true ||
    thread.status === "waiting" ||
    (thread.pendingRequestCount ?? 0) > 0
  ) {
    return "waiting_on_shawn";
  }
  if (thread.status === "failed") return "blocked";
  if (thread.status === "completed" && thread.settled === true) return "done";
  if (WORK_STATUSES.has(thread.status)) return "working";
  if (current === "done") return "done";
  return current === "queued" ? "queued" : current;
}

export function progressLabel(progress, status, { almost = false, pulses = 0 } = {}) {
  if (status === "done") return "finished";
  if (status === "waiting_on_shawn") return "waiting on you";
  if (status === "blocked") return "stuck";
  if (status === "queued" || progress <= 0) return "hasn't been started yet";
  if (almost || progress >= 80) return "almost there";
  if (progress >= 40 || pulses >= 2) return "underway, about halfway";
  if (status === "working" || progress >= 10) return "just getting started";
  return "hasn't been started yet";
}

export function progressFromThread(thread, task = {}) {
  const status = statusFromThread(thread, task.status);
  if (status === "done") return { progress: 100, note: "finished", bucket: 100 };
  if (status === "waiting_on_shawn" || status === "blocked") {
    const progress = Math.max(task.progress ?? 0, 0);
    return {
      progress,
      note: progressLabel(progress, status),
      bucket: progress >= 80 ? 80 : progress >= 40 ? 50 : progress,
    };
  }
  if (!thread || status === "queued")
    return { progress: 0, note: progressLabel(0, "queued"), bucket: 0 };
  const almost = Boolean(task.stepFinished) || (task.activityPulses ?? 0) >= 5;
  const pulses = task.activityPulses ?? 0;
  if (almost)
    return {
      progress: 80,
      note: progressLabel(80, "working", { almost: true, pulses }),
      bucket: 80,
    };
  // A running session we've only just attached is still "just getting started"
  // until real activity pulses land. Don't call that "about halfway."
  if (pulses >= 2 || (thread.status === "running" && pulses >= 1)) {
    return { progress: 50, note: progressLabel(50, "working", { pulses }), bucket: 50 };
  }
  return { progress: 15, note: progressLabel(15, "working", { pulses }), bucket: 15 };
}

function findThreadForTask(task, threads, used) {
  if (task.threadId) {
    const exact = threads.find((thread) => thread.threadId === task.threadId);
    if (exact) return exact;
  }
  const candidates = threads.filter((thread) => !used.has(thread.threadId));
  return (
    candidates.find(
      (thread) =>
        titlesMatch(task.title, thread.title) || titlesMatch(task.title, thread.goal ?? ""),
    ) ?? null
  );
}

/**
 * Fold live IDE threads into the ledger. Status comes from the sessions
 * themselves, not from guessed timers.
 */
export function applySync(ledger, threads, { now = Date.now, assistantIds = [] } = {}) {
  const at = asTime(now);
  const workThreads = (threads ?? []).filter((thread) => isWorkThread(thread, assistantIds));
  const used = new Set();
  const events = [];
  const tasks = (ledger.tasks ?? []).map((task) => ({ ...task }));

  for (const task of tasks) {
    if (task.status === "done") continue;
    const thread = findThreadForTask(task, workThreads, used);
    if (!thread) continue;
    used.add(thread.threadId);
    const previous = { ...task };
    const touched = threadTimestamp(thread);
    if (
      touched &&
      task.lastActivityAt &&
      Date.parse(task.lastActivityAt) &&
      touched > Date.parse(task.lastActivityAt)
    ) {
      task.activityPulses = (task.activityPulses ?? 0) + 1;
    }
    if (touched) task.lastActivityAt = iso(touched);
    task.threadId = thread.threadId;
    task.threadTitle = humanizeTitle(thread.title || task.threadTitle || task.title);
    const nextStatus = statusFromThread(thread, task.status);
    const prog = progressFromThread(thread, task);
    if (nextStatus === "waiting_on_shawn" || nextStatus === "blocked") {
      task.blockerNote = needFromThread(thread);
      if (previous.status !== nextStatus) {
        task.waitingSince = iso(at);
        task.waitingEpisodeNotified = false;
        task.lastRemindedAt = null;
      }
    } else {
      task.blockerNote = null;
      if (previous.status === "waiting_on_shawn" || previous.status === "blocked") {
        task.waitingSince = null;
        task.waitingEpisodeNotified = false;
        task.reminderCount = 0;
      }
    }
    task.status = nextStatus;
    task.progress = prog.progress;
    task.progressNote = prog.note;
    task.updatedAt = iso(at);
    pushTransition(events, previous, task);
  }

  for (const thread of workThreads) {
    if (used.has(thread.threadId)) continue;
    const title = humanizeTitle(thread.title || thread.goal || "that work");
    const existing = tasks.find(
      (task) =>
        task.status !== "done" &&
        (task.threadId === thread.threadId || titlesMatch(task.title, title)),
    );
    if (existing) continue;
    const status = statusFromThread(
      thread,
      WORK_STATUSES.has(thread.status) ? "working" : "queued",
    );
    // A finished thread has nothing left to track; ingesting it as done repeats on every tick.
    if (status === "done") continue;
    if (
      status === "queued" &&
      !WORK_STATUSES.has(thread.status) &&
      thread.status !== "waiting" &&
      thread.status !== "failed"
    ) {
      continue;
    }
    const touched = threadTimestamp(thread) || at;
    const waiting = status === "waiting_on_shawn" || status === "blocked";
    const stale =
      Boolean(threadTimestamp(thread)) && at - threadTimestamp(thread) > STALE_WAITING_MS;
    const task = normalizeTask({
      id: defaultId(),
      title,
      sourceText: thread.goal && thread.goal !== thread.title ? thread.goal : title,
      threadId: thread.threadId,
      threadTitle: title,
      status,
      lastActivityAt: iso(touched),
      createdAt: iso(at),
      updatedAt: iso(at),
      blockerNote: waiting ? needFromThread(thread) : null,
      waitingSince: waiting && !stale ? iso(at) : null,
      waitingEpisodeNotified: waiting && stale,
    });
    const prog = progressFromThread(thread, task);
    task.progress = prog.progress;
    task.progressNote = prog.note;
    tasks.push(task);
    events.push({ type: "ingested", task: { ...task } });
    if (waiting && !stale) {
      events.push({ type: task.status === "blocked" ? "blocked" : "waiting", task: { ...task } });
    }
  }

  return { ledger: { version: 1, tasks }, events };
}

function pushTransition(events, previous, task) {
  if (previous.status !== task.status) {
    if (task.status === "working" && (previous.status === "queued" || !previous.status)) {
      events.push({ type: "started", task: { ...task }, previous: previous.status });
    } else if (task.status === "waiting_on_shawn") {
      events.push({ type: "waiting", task: { ...task }, previous: previous.status });
    } else if (task.status === "blocked") {
      events.push({ type: "blocked", task: { ...task }, previous: previous.status });
    } else if (task.status === "done") {
      events.push({ type: "done", task: { ...task }, previous: previous.status });
    }
  }
  const prevBucket = bucketOf(
    previous.progress,
    previous.status,
    previous.stepFinished,
    previous.activityPulses,
  );
  const nextBucket = bucketOf(task.progress, task.status, task.stepFinished, task.activityPulses);
  if (task.status === "working" && nextBucket > prevBucket && nextBucket >= 50) {
    events.push({ type: "milestone", task: { ...task }, previous: previous.status });
  }
}

function bucketOf(progress, status, almost, pulses) {
  if (status === "done") return 100;
  if (almost || progress >= 80) return 80;
  if (progress >= 40 || pulses >= 2) return 50;
  if (status === "working" || progress >= 10) return 15;
  return 0;
}

export function markStepFinished(ledger, threadIdOrTitle, { now = Date.now } = {}) {
  const at = asTime(now);
  const tasks = (ledger.tasks ?? []).map((task) => ({ ...task }));
  const events = [];
  for (const task of tasks) {
    if (task.status === "done") continue;
    if (
      task.threadId === threadIdOrTitle ||
      titlesMatch(task.title, threadIdOrTitle) ||
      titlesMatch(task.threadTitle, threadIdOrTitle)
    ) {
      const previous = { ...task };
      task.stepFinished = true;
      task.progress = Math.max(task.progress, 80);
      task.progressNote = progressLabel(80, task.status === "done" ? "done" : "working", {
        almost: true,
      });
      task.updatedAt = iso(at);
      task.lastActivityAt = iso(at);
      if (previous.progress < 80 && task.status === "working") {
        events.push({ type: "milestone", task: { ...task }, previous: previous.status });
      }
    }
  }
  return { ledger: { version: 1, tasks }, events };
}

export function markDone(ledger, threadIdOrTitle, { now = Date.now, outcome } = {}) {
  const at = asTime(now);
  const tasks = (ledger.tasks ?? []).map((task) => ({ ...task }));
  const events = [];
  for (const task of tasks) {
    if (task.status === "done") continue;
    if (
      task.threadId === threadIdOrTitle ||
      titlesMatch(task.title, threadIdOrTitle) ||
      titlesMatch(task.threadTitle, threadIdOrTitle)
    ) {
      task.status = "done";
      task.progress = 100;
      task.progressNote = "finished";
      task.blockerNote = null;
      task.updatedAt = iso(at);
      task.lastActivityAt = iso(at);
      if (outcome) task.sourceText = task.sourceText || outcome;
      events.push({ type: "done", task: { ...task } });
    }
  }
  return { ledger: { version: 1, tasks }, events };
}

export function dueReminders(
  tasks,
  now = Date.now,
  { firstMs = FIRST_REMINDER_MS, everyMs = REMINDER_EVERY_MS, respectQuiet = true } = {},
) {
  const at = asTime(now);
  if (respectQuiet && isQuietHours(new Date(at))) return [];
  const due = [];
  for (const task of tasks ?? []) {
    if (task.status !== "waiting_on_shawn" && task.status !== "blocked") continue;
    // Only remind for a real waiting episode, not for first ingest of old failed chats.
    const since = Date.parse(task.waitingSince || "") || 0;
    if (!since) continue;
    const waited = at - since;
    if (waited < firstMs) continue;
    const last = Date.parse(task.lastRemindedAt || "") || 0;
    if (!last) {
      due.push(task);
      continue;
    }
    if (at - last >= everyMs) due.push(task);
  }
  return due;
}

/**
 * Sessions that have gone quiet while their task is still open.
 * - running but stale: text Shawn (don't pile another prompt onto a live run)
 * - idle / completed and not done: resume once, then text if it still sits
 * - queued with no thread: text after it has sat for idleMs
 */
export function idleDecisions(tasks, threads, now = Date.now, { idleMs = IDLE_MS } = {}) {
  const at = asTime(now);
  const byId = new Map((threads ?? []).map((thread) => [thread.threadId, thread]));
  const decisions = [];
  for (const task of tasks ?? []) {
    if (task.status === "done" || task.status === "waiting_on_shawn" || task.status === "blocked")
      continue;
    const last = Date.parse(task.lastActivityAt || task.updatedAt || task.createdAt || "") || at;
    if (at - last < idleMs) continue;
    const thread = task.threadId ? byId.get(task.threadId) : null;
    const lastResume = Date.parse(task.lastResumeAt || "") || 0;
    // One idle text per quiet stretch. Without this the same nudge went out on every
    // autopilot tick (every 20 s) until Apple rejected the flood on 2026-11-30.
    const lastNudge = Date.parse(task.lastNudgeAt || "") || 0;
    const nudged = lastNudge > 0 && lastNudge >= last;
    if (thread && WORK_STATUSES.has(thread.status) && thread.status !== "waiting") {
      if (!nudged) decisions.push({ action: "text", reason: "stuck", task });
      continue;
    }
    if (
      thread &&
      (thread.status === "idle" ||
        thread.status === "completed" ||
        thread.status === "failed" ||
        !WORK_STATUSES.has(thread.status))
    ) {
      if (
        (task.resumeCount ?? 0) === 0 ||
        (lastResume && at - lastResume >= idleMs && (task.resumeCount ?? 0) < 1)
      ) {
        decisions.push({ action: "resume", reason: "idle", task, threadId: thread.threadId });
      } else if (lastResume && at - lastResume >= idleMs && !nudged) {
        decisions.push({ action: "text", reason: "still-idle", task });
      }
      continue;
    }
    if (!thread && task.status === "queued" && !nudged) {
      decisions.push({ action: "text", reason: "unstarted", task });
    }
  }
  return decisions;
}

export function recordReminders(ledger, reminded, { now = Date.now } = {}) {
  const at = asTime(now);
  const ids = new Set((reminded ?? []).map((task) => task.id));
  const tasks = (ledger.tasks ?? []).map((task) => {
    if (!ids.has(task.id)) return task;
    return {
      ...task,
      lastRemindedAt: iso(at),
      reminderCount: (task.reminderCount ?? 0) + 1,
      waitingEpisodeNotified: true,
      updatedAt: iso(at),
    };
  });
  return { version: 1, tasks };
}

export function recordWaitingNotified(ledger, tasksToMark, { now = Date.now } = {}) {
  const at = asTime(now);
  const ids = new Set((tasksToMark ?? []).map((task) => task.id));
  const next = (ledger.tasks ?? []).map((task) => {
    if (!ids.has(task.id)) return task;
    return {
      ...task,
      waitingEpisodeNotified: true,
      lastRemindedAt: task.lastRemindedAt ?? iso(at),
      updatedAt: iso(at),
    };
  });
  return { version: 1, tasks: next };
}

/** Marks idle texts as sent so the next tick does not repeat them. Leaves activity untouched. */
export function recordIdleNudges(ledger, nudged, { now = Date.now } = {}) {
  const at = asTime(now);
  const ids = new Set((nudged ?? []).map((item) => item.task?.id ?? item.id));
  const tasks = (ledger.tasks ?? []).map((task) =>
    ids.has(task.id) ? { ...task, lastNudgeAt: iso(at) } : task,
  );
  return { version: 1, tasks };
}

export function recordResume(ledger, taskId, { now = Date.now } = {}) {
  const at = asTime(now);
  const tasks = (ledger.tasks ?? []).map((task) => {
    if (task.id !== taskId) return task;
    return {
      ...task,
      lastResumeAt: iso(at),
      resumeCount: (task.resumeCount ?? 0) + 1,
      lastActivityAt: iso(at),
      updatedAt: iso(at),
    };
  });
  return { version: 1, tasks };
}

export function recordMilestoneSent(ledger, taskId, { now = Date.now } = {}) {
  const at = asTime(now);
  const tasks = (ledger.tasks ?? []).map((task) => {
    if (task.id !== taskId) return task;
    return {
      ...task,
      lastMilestoneAt: iso(at),
      lastMilestonePct: task.progress,
      updatedAt: iso(at),
    };
  });
  return { version: 1, tasks };
}

const theTitle = (title) => {
  const t = humanizeTitle(title);
  return /^(the|a|an)\s/i.test(t) ? t : `the ${t}`;
};

const joinList = (titles) => {
  if (titles.length === 1) return titles[0];
  if (titles.length === 2) return `${titles[0]} and ${titles[1]}`;
  return `${titles.slice(0, -1).join(", ")}, and ${titles.at(-1)}`;
};

export function formatConfirmation(tasks) {
  const titles = (tasks ?? []).map((task) => humanizeTitle(task.title));
  if (titles.length === 0) return "";
  if (titles.length === 1) {
    return sanitizePlainText(
      `I'll keep track of ${titles[0]} and text you as it moves, or right away if it needs you.`,
    );
  }
  return sanitizePlainText(
    `I'll keep track of ${countWord(titles.length)} things: ${joinList(titles)}. I'll text you as each one moves, and right away if something needs you.`,
  );
}

export function formatMilestone(task) {
  const title = theTitle(task.title);
  const thread =
    task.threadTitle && normalizeName(task.threadTitle) !== normalizeName(task.title)
      ? ` That's in the ${humanizeTitle(task.threadTitle)} chat.`
      : "";
  const note =
    task.progressNote || progressLabel(task.progress, task.status, { almost: task.stepFinished });
  if (note === "just getting started" || (task.status === "working" && task.progress <= 15)) {
    return sanitizePlainText(`I started on ${humanizeTitle(task.title)}.${thread}`);
  }
  if (note === "almost there" || task.progress >= 80) {
    return sanitizePlainText(`${cap(title)} work is almost there.${thread}`);
  }
  return sanitizePlainText(`${cap(title)} work is ${note}.${thread}`);
}

export function formatWaiting(tasks, { reminder = false } = {}) {
  const list = tasks ?? [];
  if (list.length === 0) return "";
  const prefix = reminder ? "Just a reminder: " : "";
  const line = (task) => {
    const title = theTitle(task.title);
    const need = sanitizePlainText(task.blockerNote || "step in").replace(/\.$/u, "");
    const cleaned = need.replace(/^(i need you to|please)\s+/iu, "");
    return `I need you to ${cleaned} for ${title}`;
  };
  if (list.length === 1) {
    const task = list[0];
    const title = theTitle(task.title);
    const kind = task.status === "blocked" ? "is stuck" : "is waiting on you";
    return sanitizePlainText(`${prefix}${cap(title)} work ${kind}. ${line(task)}.`);
  }
  return sanitizePlainText(
    `${prefix}${cap(countWord(list.length))} things are waiting on you. ${list.map((task) => `${line(task)}.`).join(" ")}`,
  );
}

export function formatIdleNudge(decision) {
  const title = theTitle(decision.task.title);
  if (decision.reason === "stuck") {
    return sanitizePlainText(
      `${cap(title)} chat has gone quiet and might be stuck. I need you to check on it when you can.`,
    );
  }
  if (decision.reason === "still-idle") {
    return sanitizePlainText(
      `${cap(title)} work has been sitting idle. I tried to start it back up, but it still hasn't moved. I need you to take a look.`,
    );
  }
  return sanitizePlainText(
    `I haven't been able to start ${humanizeTitle(decision.task.title)} yet. I need you to tell me if you want me to keep going or change course.`,
  );
}

export const RESUME_MESSAGE =
  "Please continue the work you were in the middle of. If you need something from Shawn, say exactly what it is. If the work is already done, say so clearly. Don't start anything new.";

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
const countWord = (n) => NUMBER_WORDS[n] ?? String(n);
const cap = (s) => (s ? s.replace(/^\w/u, (c) => c.toUpperCase()) : s);

/**
 * Four-part status texts, built from the ledger plus live IDE state so
 * queued work, progress and blockers show up without inventing a second count.
 */
export function ledgerStatusTexts(ledger, ideState, { now = Date.now } = {}) {
  const at = asTime(now);
  const tasks = ledger?.tasks ?? [];
  const open = tasks.filter((task) => task.status !== "done");
  const workingTasks = open.filter((task) => task.status === "working");
  const queued = open.filter((task) => task.status === "queued");
  const waitingTasks = open.filter(
    (task) => task.status === "waiting_on_shawn" || task.status === "blocked",
  );
  const finished = tasks.filter((task) => {
    if (task.status !== "done") return false;
    const when = Date.parse(task.updatedAt || task.lastActivityAt || "") || 0;
    return at - when <= RECENT_DONE_MS;
  });

  const workByTitle = new Map();
  for (const thread of ideState?.work ?? []) {
    workByTitle.set(normalizeName(thread.title), {
      ...thread,
      progressNote: thread.progressNote,
    });
  }
  for (const task of workingTasks) {
    const key = normalizeName(task.threadTitle || task.title);
    const existing = workByTitle.get(key) ?? workByTitle.get(normalizeName(task.title));
    if (existing) {
      existing.progressNote = task.progressNote;
      existing.goal = existing.goal || task.sourceText;
    } else {
      workByTitle.set(key, {
        title: task.threadTitle || task.title,
        goal: task.sourceText && task.sourceText !== task.title ? task.sourceText : task.title,
        status: "running",
        project: undefined,
        progressNote: task.progressNote,
        isAssistant: false,
        internal: false,
      });
    }
  }

  const remaining = [
    ...workingTasks.map((task) => ({
      title: task.title,
      leftover:
        task.progressNote && task.progressNote !== "hasn't been started yet"
          ? `${humanizeTitle(task.title)} is still in progress, ${task.progressNote}`
          : `${humanizeTitle(task.title)} is still in progress`,
    })),
    ...queued.map((task) => ({
      title: task.title,
      leftover: `${humanizeTitle(task.title)} hasn't been started yet`,
    })),
  ];

  const state = {
    threads: ideState?.threads ?? [],
    work: [...workByTitle.values()],
    agentCount: ideState?.agentCount,
    waiting: waitingTasks.map((task) => ({
      title: task.title,
      need:
        task.blockerNote || (task.status === "blocked" ? "it is stuck" : "it's waiting for you"),
    })),
    finished: [
      ...(ideState?.finished ?? []),
      ...finished.map((task) => ({
        title: task.title,
        outcome: `${humanizeTitle(task.title)} finished`,
      })),
    ].filter(
      (item, index, all) =>
        all.findIndex((other) => normalizeName(other.title) === normalizeName(item.title)) ===
        index,
    ),
    remaining,
  };
  // Agent count must stay the live running-work count, not the ledger size.
  if (Number.isFinite(ideState?.agentCount)) {
    // naturalStatusTexts counts work items that are not waiting. If we added
    // ghost work rows for tasks with no live thread, strip those from work so
    // the count stays honest, and keep them only in remaining.
    state.work = (ideState.work ?? []).map((thread) => {
      const match = workingTasks.find(
        (task) =>
          task.threadId === thread.threadId ||
          titlesMatch(task.title, thread.title) ||
          titlesMatch(task.threadTitle, thread.title),
      );
      return match ? { ...thread, progressNote: match.progressNote } : thread;
    });
  }
  return naturalStatusTexts(state);
}

export function sampleTrackerText() {
  return "Sample status check, not a real update: the task tracker is on and will text you when something is waiting on you, and remind you if it sits. Nothing needs you from this sample.";
}

/**
 * One tick of tracking: sync with live threads, then figure out what to text
 * and which idle chats are safe to resume.
 */
export function ledgerTick({
  ledger,
  threads,
  now = Date.now,
  assistantIds = [],
  idleMs = IDLE_MS,
  firstReminderMs = FIRST_REMINDER_MS,
  reminderEveryMs = REMINDER_EVERY_MS,
  quiet = true,
} = {}) {
  const at = asTime(now);
  const sync = applySync(ledger, threads, { now: at, assistantIds });
  let next = sync.ledger;
  const waitingEvents = sync.events.filter(
    (event) => event.type === "waiting" || event.type === "blocked",
  );
  const freshWaiting = waitingEvents
    .map((event) => next.tasks.find((task) => task.id === event.task.id))
    .filter((task) => task && !task.waitingEpisodeNotified);
  const milestones = sync.events.filter(
    (event) => event.type === "started" || event.type === "milestone",
  );
  const reminders = dueReminders(next.tasks, at, {
    firstMs: firstReminderMs,
    everyMs: reminderEveryMs,
    respectQuiet: quiet,
  }).filter((task) => !freshWaiting.some((fresh) => fresh.id === task.id));
  const idle = idleDecisions(next.tasks, threads, at, { idleMs });
  const holdMilestones = quiet && isQuietHours(new Date(at));
  return {
    ledger: next,
    events: sync.events,
    waiting: freshWaiting,
    milestones: holdMilestones ? [] : milestones,
    reminders,
    resumes: idle.filter((item) => item.action === "resume"),
    idleNudges:
      isQuietHours(new Date(at)) && quiet ? [] : idle.filter((item) => item.action === "text"),
  };
}
