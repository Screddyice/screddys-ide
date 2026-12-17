import { readUpdates } from "../../apps/server/src/telegram/api.ts";
import { presentAgentText, runNotice } from "../../apps/server/src/telegram/logic.ts";
import { isInternalWork } from "../imessage-bridge/core.mjs";

// In particular, a message from the owner in a group is never a private command.
export function privateUpdates(batch) {
  const { nextOffset } = readUpdates(batch);
  const direct = batch.filter(
    ({ message: m }) =>
      m?.chat?.type === "private" &&
      m.from?.is_bot === false &&
      Number.isSafeInteger(m.from.id) &&
      m.from.id > 0 &&
      m.chat.id === m.from.id &&
      !m.forward_origin &&
      !m.via_bot &&
      !m.sender_chat &&
      !m.is_automatic_forward,
  );
  return { messages: readUpdates(direct).messages, nextOffset };
}

const help = [
  "Screddy on SRC",
  "/threads lists your cloud conversations.",
  "/use 2 selects the second thread from your last list.",
  "/new followed by your request starts a new cloud thread.",
  "Type a follow-up in the selected thread, or reply directly to a result.",
  "Use Screddy for approvals and pending questions.",
].join("\n");

function safeText(text) {
  return text.replace(
    /\b(?:bot)?\d{6,}:[\w-]{20,}|\b(?:sk-|ghp_|github_pat_|xox[baprs]-)[\w-]{12,}|\bBearer\s+\S+|(?:password|secret|api[_-]?key|token)\s*[:=]\s*\S+/gi,
    "[redacted]",
  );
}
const title = (t) =>
  /^Screddy handoff from /i.test(t.title)
    ? "Mobile handoff"
    : safeText(t.title.replace(/\s+/g, " ").trim().slice(0, 95)) || "Cloud thread";
const stamp = (t) => t.latestRunId + "/" + t.status;
const validId = (value) =>
  typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9:._-]{0,160}$/.test(value);

export function createCloudBridge({ state, project, run, save, send }) {
  const list = async () =>
    (await run(["list", "--project", project])).filter(
      (t) =>
        t.projectId === project &&
        validId(t.threadId) &&
        !t.parentThreadId &&
        !t.archived &&
        !t.relationshipToParent &&
        (!isInternalWork(t.title) || state.started?.includes(t.threadId)),
    );
  async function reply(text, threadId) {
    const id = await send(text);
    if (threadId && Number.isSafeInteger(id)) {
      state.references = [...(state.references ?? []), [id, threadId]].slice(-150);
      save();
    }
  }
  async function update(raw) {
    if (!Number.isSafeInteger(raw?.update_id) || raw.update_id < state.offset) return;
    const msg = privateUpdates([raw]).messages[0];
    // Claim the update on disk before dispatch. A dropped CLI response must not replay work.
    state.offset = raw.update_id + 1;
    save();
    if (!msg || msg.userId !== state.owner) return;
    const text = msg.text.trim();
    if (!text) return;
    if (/^\/(?:start|help)$/.test(text)) return reply(help);
    const start = /^\/new\s+([\s\S]+)$/.exec(text);
    const use = /^\/use\s+([1-9]\d?)$/.exec(text);
    if (text.startsWith("/") && !use && !start && text !== "/threads" && text !== "/status")
      return reply(help);
    const rows = await list();
    if (text === "/threads" || text === "/status") {
      const top = rows.slice(0, 15);
      state.choices = top.map((t) => t.threadId);
      save();
      return reply(
        top.length
          ? top.map((t, i) => i + 1 + ". " + title(t) + " (" + t.status + ")").join("\n") +
              "\nUse /use and a number to continue."
          : "No cloud threads yet. Start one with /new and your request.",
      );
    }
    const replyId = raw.message.reply_to_message?.message_id;
    const target = use
      ? state.choices?.[Number(use[1]) - 1]
      : replyId !== undefined
        ? state.references?.find(([id]) => id === replyId)?.[1]
        : state.selected;
    const current = rows.find((t) => t.threadId === target);
    if (!start && !current)
      return reply("Choose a cloud thread with /threads and /use, or start one with /new.");
    if (use) {
      state.selected = current.threadId;
      save();
      return reply("Continuing " + title(current) + " on SRC.", current.threadId);
    }
    if (!start && current.status === "waiting")
      return reply("This thread is waiting for input. Open Screddy to review it.");
    const result = start
      ? await run(["start", project, "-"], start[1])
      : await run(["send", current.threadId, "-"], text);
    if (!validId(result.threadId) || (!start && result.threadId !== current.threadId))
      throw new Error("unconfirmed");
    state.selected = result.threadId;
    if (start) state.started = [...(state.started ?? []), result.threadId].slice(-200);
    save();
    return reply(
      start ? "Started on SRC." : "Sent to " + title(current) + " on SRC.",
      result.threadId,
    );
  }

  async function scan() {
    const rows = await list();
    const previous = new Map(state.seen ?? []);
    const next = [];
    for (const t of rows) {
      const id = t.threadId;
      const changed = state.seen !== null && previous.get(id) !== stamp(t);
      if (
        changed &&
        !t.snoozed &&
        t.latestRunId &&
        (runNotice(t.status) || t.status === "waiting")
      ) {
        let body = "";
        if (t.status === "completed") {
          const detail = await run(["show", id, "--messages", "12"]);
          if (
            detail.thread?.projectId !== project ||
            detail.thread.threadId !== id ||
            stamp(detail.thread) !== stamp(t)
          )
            continue;
          body =
            detail.messages.findLast((m) => m.role === "assistant" && m.runId === t.latestRunId)
              ?.text ?? "";
        }
        const headline = "SRC · " + title(t) + " — " + t.status;
        const footer =
          t.status === "waiting"
            ? "Open Screddy to review the request."
            : "Reply to this message to continue on SRC.";
        await reply(
          presentAgentText([headline, safeText(body)].filter(Boolean).join("\n\n"), footer),
          id,
        );
        previous.set(id, stamp(t));
        state.seen = [...previous];
        save();
      }
      next.push([id, stamp(t)]);
    }
    if (JSON.stringify(state.seen) !== JSON.stringify(next)) {
      state.seen = next;
      save();
    }
  }
  return { update, scan, list };
}

export function pairingOwner(batch, nonce, offset) {
  const matched = privateUpdates(batch).messages.filter(
    (m) => m.updateId >= offset && m.text === "/start " + nonce,
  );
  if (matched.length === 1) return matched[0].userId;
}
