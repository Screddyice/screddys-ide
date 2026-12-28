const { createRequire } = require("node:module"),
  path = require("node:path"),
  fs = require("node:fs"),
  os = require("node:os");
const lib = createRequire(path.join(os.homedir(), "projects/SRC/token-monitor/package.json"));
const { WebSocket, Agent } = lib("undici"),
  { codexOAuthRequestContext } = lib("./src/shared/providers/codex/auth");
process.umask(0o077);
const crypto = require("node:crypto");
const hash = (x) => crypto.createHash("sha256").update(x).digest("hex");
const root = path.join(os.homedir(), ".local/state/account-usage");
const raw = fs.readFileSync(path.join(os.homedir(), ".codex/auth.json"), "utf8");
const login = JSON.parse(raw),
  auth = codexOAuthRequestContext(login);
const identity = lib("./src/shared/providers/codex/auth").codexAuthIdentity(login);
const pin = () => fs.readFileSync(path.join(root, ".codex-personal-identity"), "utf8").trim();
if (
  !identity.email ||
  hash(identity.email) !== pin() ||
  !["prolite", "pro", "plus", "free"].includes(identity.accountLabel) ||
  identity.providerAccountId !== auth.accountId
)
  throw Error("identity mismatch");
const owner = hash(identity.email + "|" + auth.accountId);
const file = path.join(root, ".codex-cloud-ledger");
let state = fs.existsSync(file)
  ? JSON.parse(fs.readFileSync(file))
  : { owner, start: Math.floor(Date.now() / 1000), threads: {}, months: {} };
if (state.owner !== owner) throw Error("workspace mismatch");
function save(name, data) {
  fs.writeFileSync(name + ".tmp", JSON.stringify(data));
  fs.renameSync(name + ".tmp", name);
}
function publish() {
  save(file, state);
  if (state.snapshot) save(path.join(root, "codex-cloud-tokens.json"), state.snapshot);
}
publish();
const day = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Los_Angeles" }).format(new Date());
const watching = new Map();
function observe(e) {
  const t = watching.get(e.threadId);
  if (!t || !e.turnId) return;
  t.seen = Date.now();
  const total = e.tokenUsage?.total,
    last = e.tokenUsage?.last;
  if (
    ![total, last].every(
      (v) =>
        v &&
        [v.totalTokens, v.inputTokens, v.outputTokens].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        ) &&
        v.totalTokens === v.inputTokens + v.outputTokens,
    ) ||
    last.totalTokens > total.totalTokens
  )
    return;
  const key = hash(t.id);
  const entry = state.threads[key];
  // Old ledger entries are numeric. Upgrade them on the first new event.
  const previous = typeof entry === "number" ? entry : (entry?.total ?? 0);
  const lastMonth = typeof entry === "number" ? "2026-12" : entry?.month;
  const turn = hash(e.turnId);
  const previousTurn = typeof entry === "object" ? entry.turn : undefined;
  const completedTurns = typeof entry === "object" ? (entry.completedTurns ?? []) : [];
  if (completedTurns.includes(turn)) return;
  // A new turn whose total starts at its last request is evidence of a counter reset.
  // Lower counters inside the same turn are ambiguous (possibly replayed events).
  const reset =
    previousTurn &&
    previousTurn !== turn &&
    total.totalTokens <= previous &&
    total.totalTokens > 0 &&
    total.totalTokens === last.totalTokens;
  if (total.totalTokens <= previous && !reset) return;
  if (t.turnId !== e.turnId) {
    t.turnId = e.turnId;
    t.output = 0;
  }
  t.output += last.outputTokens;
  const date = day(),
    month = date.slice(0, 7);
  // Never charge a pre-existing thread's historical context to this month.
  const since = Math.max(state.start, new Date(date.slice(0, 7) + "-01T00:00:00").getTime() / 1000);
  const delta = reset
    ? last.totalTokens
    : (previous && lastMonth === month) || (!previous && t.createdAt >= since && !t.forkedFromId)
      ? total.totalTokens - previous
      : last.totalTokens;
  state.threads[key] = {
    total: total.totalTokens,
    month,
    turn,
    completedTurns:
      previousTurn && previousTurn !== turn
        ? [...completedTurns, previousTurn].slice(-64)
        : completedTurns,
  };
  if (!delta) return;
  const bucket = (state.months[month] ??= { first: date, value: 0 });
  bucket.value += delta;
  state.snapshot = {
    account: "codex-cloud",
    unit: "tokens",
    value: bucket.value,
    period: bucket.first + "/" + date,
    observed: new Date().toISOString(),
  };
  publish();
}
async function listRecentCloudThreads(req, now, deep = false) {
  const data = [];
  const cursors = new Set();
  let cursor;
  // Discover all recent/active threads in the bounded listing, not just four.
  // Account totals remain observed rather than complete if tasks finish before subscription.
  do {
    const page = await req("thread/list", {
      archived: false,
      limit: 50,
      sortKey: "updated_at",
      sortDirection: "desc",
      ...(cursor ? { cursor } : {}),
    });
    data.push(...page.data);
    cursor = page.nextCursor;
    if (!cursor || cursors.has(cursor)) break;
    cursors.add(cursor);
  } while (cursors.size < 10 && (deep || data.at(-1)?.updatedAt >= now - 90));
  return data;
}
if (!auth.accountId || !auth.accessToken || auth.isFedrampAccount) throw Error("unsupported login");
const dispatcher = new Agent({ connect: { timeout: 12000 } }),
  w = new WebSocket("wss://codex-cloud-backend.chatgpt.com/", {
    protocols: ["codex-app-server", "codex-client.desktop", "openai-bearer." + auth.accessToken],
    headers: {
      "X-OpenAI-Product-Sku": "codex",
      originator: "account-usage",
      "User-Agent": "Account-Usage/1.0",
      "ChatGPT-Account-Id": auth.accountId,
    },
    dispatcher,
  });
let seq = 0;
const pending = new Map();
function req(method, params) {
  return new Promise((ok, no) => {
    const id = ++seq;
    const timer = setTimeout(() => process.exit(1), 20000);
    pending.set(id, {
      ok: (x) => {
        clearTimeout(timer);
        ok(x);
      },
      no,
    });
    w.send(JSON.stringify({ id, method, params }));
  });
}
w.onmessage = (e) => {
  let m = JSON.parse(e.data);
  if (m.method === "thread/tokenUsage/updated") observe(m.params);
  if (m.method === "turn/completed") {
    const { threadId, turn } = m.params;
    const t = watching.get(threadId);
    if (
      t &&
      t.turnId === turn.id &&
      t.output > 0 &&
      Number.isFinite(turn.durationMs) &&
      turn.durationMs > 0
    ) {
      t.sample = { at: Date.now() / 1000, rate: (t.output * 1000) / turn.durationMs };
      t.output = 0;
      const rates = [...watching.values()].flatMap((x) => (x.sample ? [x.sample] : []));
      save(path.join(root, ".rate-codex"), rates);
    }
  }
  if (m.method || !pending.has(m.id)) return;
  const p = pending.get(m.id);
  pending.delete(m.id);
  if (m.error) p.no(Error("rpc " + m.error.code));
  else p.ok(m.result);
};
w.onerror = () => {
  if (w.readyState >= 2 && !pending.size) return;
  console.log("service connection unavailable");
  process.exit(1);
};
w.onclose = () => process.exit(1);
setTimeout(() => process.exit(0), 3600000).unref();
setTimeout(() => {
  if (w.readyState !== 1) process.exit(1);
}, 20000).unref();
w.onopen = async () => {
  try {
    await req("initialize", {
      clientInfo: { name: "account_usage", version: "1.0" },
      capabilities: { experimentalApi: true },
    });
    w.send(JSON.stringify({ method: "initialized", params: {} }));

    let lastCheck = 0;
    for (;;) {
      if (
        fs.readFileSync(path.join(os.homedir(), ".codex/auth.json"), "utf8") !== raw ||
        hash(identity.email) !== pin()
      )
        process.exit(0);
      const now = Date.now();
      const deep = !lastCheck || now - lastCheck > 60000;
      const data = await listRecentCloudThreads(req, now / 1000, deep);
      if (!lastCheck || Date.now() - lastCheck > 60000) {
        lastCheck = Date.now();
        fs.writeFileSync(path.join(root, ".codex-cloud-connected"), new Date().toISOString());
      }
      for (const t of data) {
        if (
          !t.environments?.length ||
          !t.environments.every((x) => x.environmentId?.startsWith("ccaren"))
        )
          continue;
        if (t.status.type !== "active" && Date.now() / 1000 - t.updatedAt > 90) continue;
        if (watching.has(t.id)) {
          watching.get(t.id).seen = Date.now();
          continue;
        }
        watching.set(t.id, {
          id: t.id,
          createdAt: t.createdAt,
          forkedFromId: t.forkedFromId,
          seen: Date.now(),
        });
        await req("thread/resume", { threadId: t.id, excludeTurns: true });
        save(path.join(root, ".codex-attached"), Date.now());
      }
      for (const [threadId, t] of watching)
        if (Date.now() - t.seen > 90000) {
          await req("thread/unsubscribe", { threadId });
          watching.delete(threadId);
        }
      await new Promise((r) => setTimeout(r, 1500));
    }
  } catch {
    process.exit(1);
  }
};
