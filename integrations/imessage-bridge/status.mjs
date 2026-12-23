import * as NodeCrypto from "node:crypto";
import * as NodeChildProcess from "node:child_process";
import * as NodeUtil from "node:util";
import { humanizeTitle, sanitizePlainText, hasInternalIds } from "./core.mjs";

const refFor = (id) => NodeCrypto.createHash("sha256").update(id).digest("hex").slice(0, 16);
// Reuse the Mac sync helper's private SSH transport. Only opaque refs leave this process.
// Never treat cached execution state as live, or match on a similar title.
const reader = `
import json, pathlib, sys
sys.path.insert(0,str(pathlib.Path.home()/".screddys-ide/bin"))
import context
refs=set(sys.argv[1:])
c=context.Client(bridge=True)
try:
    rows=[]
    def lookup(**args):
        data=json.loads(c.call("ide_list_threads",host="mac",mode="snapshot",**args))
        for row in data["items"]:
            if row["host"]=="mac" and row["ref"] in refs:
                rows.append({k:row[k] for k in ("host","ref","project","title")})
                refs.discard(row["ref"])
    if len(refs)>1: lookup(limit=20)
    for ref in sorted(refs)[:3]: lookup(query=ref,limit=1)
    print(json.dumps(rows))
finally:
    c.p.terminate()
`;
export async function readMemory(threads) {
  const refs = [
    ...new Set(
      threads
        .map((t) => t.threadId)
        .filter((id) => typeof id === "string" && id)
        .map(refFor),
    ),
  ].slice(0, 20);
  if (!refs.length) return [];
  try {
    const { stdout } = await NodeUtil.promisify(NodeChildProcess.execFile)(
      "/usr/bin/python3",
      ["-IB", "-c", reader, ...refs],
      { timeout: 3500, maxBuffer: 65536 },
    );
    const rows = JSON.parse(stdout);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}
export function matchingMemory(thread, records) {
  return thread.threadId
    ? records.find((row) => row.host === "mac" && row.ref === refFor(thread.threadId))
    : undefined;
}
function label(value) {
  if (!value || hasInternalIds(value)) return "";
  const s = humanizeTitle(value).replace(/\s+/g, " ").trim();
  return s.length > 80 || /(?:…|\.\.\.)$|^(?:untitled thread|that work)$/i.test(s) ? "" : s;
}
export function subject(thread, records) {
  const memory = matchingMemory(thread, records);
  const project = label(thread.project || thread.projectName) || label(memory?.project);
  const title = label(thread.title) || label(memory?.title);
  return [...new Set([project, title].filter(Boolean))].join(" · ");
}

// Operator wake-ups belong to the private assistant, not to a project.
// Resolve only an explicit, unique work title. Never guess from recency.
export function reportThread(text, threads) {
  const title = /^(?:Work on )?([^:\n]{3,100}):\s/i.exec(text.trim())?.[1]?.trim();
  if (!title || !label(title)) return undefined;
  const hits = threads.filter((row) => row.title?.trim().toLowerCase() === title.toLowerCase());
  return hits.length === 1 ? hits[0] : undefined;
}

const SAME_TOPIC_MS = 3 * 60 * 60 * 1000;

/** True while the latest text sent is still the bridge's own recent update about this chat. */
export function isSameTopic(last, threadId, latestText, now) {
  return Boolean(
    last?.threadId &&
    last.threadId === threadId &&
    last.text === latestText &&
    now - last.at < SAME_TOPIC_MS,
  );
}

/** The few words that tell which chat an update is about: its title, else its project. */
function shortName(thread, records) {
  const memory = matchingMemory(thread, records);
  return (
    label(thread.title) ||
    label(memory?.title) ||
    label(thread.project || thread.projectName) ||
    label(memory?.project)
  );
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });
export function summarizeUpdate(thread, text, records, { named = true } = {}) {
  const name = named && thread.title ? shortName(thread, records) : "";
  const report =
    thread.title && reportThread(text, [thread]) ? text.slice(text.indexOf(":") + 1).trim() : text;
  const clean = sanitizePlainText(report.replace(/^---$/gm, "")).trim();
  const parts = [...sentences.segment(clean)]
    .map((x) => x.segment.trim())
    .filter(
      (s) => s && !/^Nothing (?:needs you|is left to do|is running)(?: right now)?\.?$/i.test(s),
    );
  const question = parts.find((s) => s.endsWith("?"));
  const constraint = parts.find((s) =>
    /\b(?:blocked|pending|waiting|failed|requires?|cannot|can't|unless|hold off|on hold|must|needs? approval)\b/i.test(
      s,
    ),
  );
  // Keep the proposal a question like "start on that one?" refers to.
  const proposal = parts.find(
    (s) =>
      /\b(?:suggests?|recommend(?:s|ed)?|propos(?:e|es|ed)|next step|start with|could start)\b/i.test(
        s,
      ) && !s.endsWith("?"),
  );
  const finding = parts.find(
    (s) =>
      /\b(?:found|remaining|remain|still|left|fixed|passed|deployed|merged|resolved|open bugs)\b/i.test(
        s,
      ) && !s.endsWith("?"),
  );
  const first = parts[0];
  const intro = /^(?:The .+ chat|I|We) (?:checked|went through|looked at|reviewed)\b/i.test(
    first ?? "",
  );
  const outcomes = parts.filter((s) =>
    /\b(?:live|green|works?|working|done|finished|completed?|succeeded|shipped)\b/i.test(s),
  );
  const chosen = new Set(
    [
      // An intro only says what was checked, so keep what came of it instead.
      ...(intro && parts.length > 1 ? [finding ?? parts[1], ...outcomes] : [first]),
      proposal,
      constraint,
      question,
      ...parts.filter((s) =>
        /\b(?:do not|don’t|don't|must not|cannot|failed|blocked|not yet)\b/i.test(s),
      ),
    ].filter(Boolean),
  );
  if (!question && !constraint) chosen.add(parts.at(-1));
  const body =
    (!/^Swarm done:/i.test(clean) && (parts.length > 3 || clean.length > 420)
      ? parts.filter((s) => chosen.delete(s))
      : parts
    )
      .join(" ")
      .replace(/(^|[.!?] )The catch is that the /g, "$1The ") || clean;
  return name && !body.toLowerCase().startsWith(name.toLowerCase()) ? name + ": " + body : body;
}

export function statusDigest(state, records) {
  const lines = new Set();
  const name = (t) => subject(t, records) || "Untitled task";
  for (const row of state.waiting ?? []) lines.add(name(row) + " — " + sanitizePlainText(row.need));
  for (const row of state.work ?? []) {
    if (row.status === "waiting") continue;
    const note = row.progressNote ? sanitizePlainText(row.progressNote) : "";
    lines.add(
      (row.status === "running" ? "Running" : row.status || "Active") +
        " — " +
        name(row) +
        (note ? " · " + note : ""),
    );
  }
  for (const row of state.remaining ?? []) {
    if (
      !state.work?.some((w) => w.title === row.title) &&
      !state.waiting?.some((w) => w.title === row.title)
    )
      lines.add(sanitizePlainText(row.leftover));
  }
  for (const row of state.finished ?? []) {
    lines.add((row.status === "failed" ? "Failed" : "Finished") + " — " + name(row));
  }
  if (!lines.size) return "No active work or recent updates.";
  const visible = [...lines].slice(0, 5);
  if (lines.size > visible.length) visible.push("Plus " + (lines.size - visible.length) + " more.");
  return visible.join("\n");
}
