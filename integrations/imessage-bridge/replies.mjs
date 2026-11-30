import * as NodeFS from "node:fs";

const REPLY = /^\s*([a-z]{1,12})\s*#?\s*(\d{1,3})?\s*[.!]*\s*$/i;
const MAX_PENDING = 50;

/**
 * Open questions from /notify `expect: { ref, choices, ttlHours }` and the owner's answers. Only a
 * text that is exactly a choice plus an open number ("yes 2") answers, so a bare "yes" for the
 * assistant is never taken. Answers wait in a 0600 file until the app takes them.
 */
export function replyBook(path, { now = () => Date.now() } = {}) {
  let data = { pending: [], answers: [] };
  try {
    const raw = JSON.parse(NodeFS.readFileSync(path, "utf8"));
    data = {
      pending: Array.isArray(raw.pending) ? raw.pending : [],
      answers: Array.isArray(raw.answers) ? raw.answers : [],
    };
  } catch {}
  const save = () => {
    if (!path) return;
    const temp = `${path}.${process.pid}.tmp`;
    NodeFS.writeFileSync(temp, JSON.stringify(data, null, 2), { mode: 0o600 });
    NodeFS.renameSync(temp, path);
  };
  const live = () => data.pending.filter((p) => p.expiresAt > now());

  return {
    /** Records an open question. Returns false when the request is malformed. */
    expect(source, expect) {
      const ref = String(expect?.ref ?? "");
      const choices = Array.isArray(expect?.choices)
        ? expect.choices.map((c) => String(c).toLowerCase())
        : [];
      if (
        !/^\d{1,3}$/.test(ref) ||
        choices.length < 1 ||
        choices.length > 4 ||
        !choices.every((c) => /^[a-z]{1,12}$/.test(c))
      )
        return false;
      const hours = Math.min(336, Math.max(1, Number(expect.ttlHours) || 72));
      const src = String(source ?? "local").slice(0, 40);
      data.pending = [
        ...live().filter((p) => !(p.source === src && p.ref === ref)),
        { source: src, ref, choices, expiresAt: now() + hours * 3_600_000 },
      ].slice(-MAX_PENDING);
      save();
      return true;
    },
    /**
     * Matches an incoming text to an open question.
     * { kind: "none" } lets the text through as usual; "answered" consumed it; "ask" means the
     * bridge should reply with `text` to resolve an ambiguous or unknown number.
     */
    match(text) {
      const m = String(text ?? "").match(REPLY);
      if (!m) return { kind: "none" };
      const word = m[1].toLowerCase();
      const ref = m[2];
      const open = live().filter((p) => p.choices.includes(word));
      if (!open.length || !ref) return { kind: "none" };
      const hits = open.filter((p) => p.ref === ref);
      if (hits.length === 1) {
        const hit = hits[0];
        data.pending = data.pending.filter((p) => p !== hit);
        data.answers.push({ source: hit.source, ref: hit.ref, answer: word, at: now() });
        data.answers = data.answers.slice(-200);
        save();
        return { kind: "answered", source: hit.source, ref: hit.ref, answer: word };
      }
      const numbers = [...new Set(open.map((p) => p.ref))].join(", ");
      if (hits.length > 1)
        return {
          kind: "ask",
          text: `Two open questions share number ${ref}, so I didn't count that. Open ones: ${numbers}.`,
        };
      return {
        kind: "ask",
        text: `I don't have an open question ${ref}. Open ones: ${numbers}. Reply like ${word} ${open[0].ref}.`,
      };
    },
    /** Hands an app its answers once. */
    take(source) {
      const src = String(source ?? "");
      const mine = data.answers.filter((a) => a.source === src);
      if (mine.length) {
        data.answers = data.answers.filter((a) => a.source !== src);
        save();
      }
      return mine.map(({ ref, answer, at }) => ({ ref, answer, at }));
    },
    open: () => live().map(({ source, ref, choices }) => ({ source, ref, choices })),
  };
}
