const { execFile } = require("node:child_process");
const { constants } = require("node:fs");
const { mkdir, open, readFile, readdir, rename, writeFile } = require("node:fs/promises");
const { homedir } = require("node:os");
const { isAbsolute, join } = require("node:path");
const runFile = require("node:util").promisify(execFile);

// The Screddy MCP bridge publishes only an application name and two timestamps.
const markerName = /^activity-[0-9a-f-]{36}\.json$/u;
const expiryMs = 4000;
const maxBytes = 1024;

async function readMarker(file, now) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const metadata = await handle.stat();
    if (!metadata.isFile() || metadata.size > maxBytes) return;
    const data = Buffer.alloc(maxBytes);
    const { bytesRead } = await handle.read(data);
    const { application, startedAt, heartbeatAt } = JSON.parse(data.toString("utf8", 0, bytesRead));
    if (
      Number.isFinite(startedAt) &&
      Number.isFinite(heartbeatAt) &&
      startedAt <= heartbeatAt &&
      heartbeatAt <= now &&
      now - heartbeatAt < expiryMs &&
      (application === null ||
        (typeof application === "string" &&
          application.length > 0 &&
          application.length <= 120 &&
          !/[\p{C}/\\]/u.test(application)))
    ) {
      return { application, startedAt };
    }
  } finally {
    await handle.close();
  }
}

// Screddy's menu bar and Agent Swarm read Token Monitor's live rate from this file.
// The rate is rewritten every few seconds; today's totals stay on the slower pass.
const snapshotEveryMs = 2000;
const totalsEveryMs = 30000;
// A host data.query has no deadline of its own. Token Monitor also stops a backend
// until the user restarts it if this process throws, so a hung query must time out
// inside the tick instead of freezing the file or escaping the interval.
const queryTimeoutMs = 8000;
const finite = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);
const text = (...values) =>
  values
    .find((value) => typeof value === "string" && value.trim())
    ?.trim()
    .slice(0, 40);

function todayFrom(result) {
  const row = result?.availability === "available" ? result.rows?.[0] : undefined;
  const totalTokens = finite(row?.totalTokens);
  if (totalTokens === null) return null;
  return {
    totalTokens,
    knownUsd: finite(row.cost?.knownUsd),
    costComplete: row.cost?.completeness === "complete",
  };
}

function limitsFrom(result) {
  if (result?.availability !== "available" || !Array.isArray(result.rows)) return [];
  return result.rows.slice(0, 8).flatMap((row) => {
    const label = text(row?.label, row?.providerLabel, row?.provider);
    const windows = (Array.isArray(row?.windows) ? row.windows : []).slice(0, 4).flatMap((w) => {
      const used = finite(w?.usedPercent);
      const remainingPercent = finite(w?.remainingPercent) ?? (used === null ? null : 100 - used);
      const name = text(w?.displayLabel, w?.label, w?.kind);
      return remainingPercent === null || !name ? [] : [{ label: name, remainingPercent }];
    });
    return label && windows.length > 0 ? [{ label, windows }] : [];
  });
}

// Idle keeps Token Monitor's last speed on the row. The speedometer shows 0 for
// that state, and so does Screddy: a retained speed is not the current rate.
function liveRateFrom(result) {
  const row = result?.availability === "available" ? result.rows?.[0] : undefined;
  const activeAgents =
    Number.isInteger(row?.activeAgents) && row.activeAgents >= 0 && row.activeAgents <= 10000
      ? row.activeAgents
      : null;
  if (!row || (row.state !== "live" && row.state !== "idle" && row.state !== "unavailable")) {
    return { state: "unavailable", reason: "missingData", speed: null, burn: null, activeAgents };
  }
  if (row.state === "idle") return { state: "idle", reason: null, speed: 0, burn: 0, activeAgents };
  const speed = finite(row.speed);
  const burn = finite(row.burn);
  if (row.state === "live" && speed !== null && speed >= 0) {
    return {
      state: "live",
      reason: null,
      speed,
      burn: burn !== null && burn >= 0 ? burn : null,
      activeAgents,
    };
  }
  const reason =
    typeof row.reason === "string" && row.reason ? row.reason.slice(0, 40) : "missingData";
  return { state: "unavailable", reason, speed: null, burn: null, activeAgents };
}

function settleQuery(host, query, timeoutMs = queryTimeoutMs) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish({ ok: false, error: "timed out" }), timeoutMs);
    timer.unref?.();
    Promise.resolve()
      .then(() => host.call("data.query", query))
      .then((result) => finish({ ok: true, result }))
      .catch((error) =>
        finish({ ok: false, error: String(error?.message || error).slice(0, 160) }),
      );
  });
}

function buildSharedSnapshot({
  now,
  trayIcon,
  today,
  limits,
  liveRate,
  error,
  todayObservedAt,
  limitsObservedAt,
  rateObservedAt,
}) {
  return {
    version: 1,
    writtenAt: now,
    todayObservedAt,
    limitsObservedAt,
    rateObservedAt,
    // While true, Screddy knows the speedometer has drawn its menu-bar icon.
    trayIcon,
    today,
    limits,
    liveRate,
    error,
  };
}

async function writeSnapshotFile(directory, snapshot) {
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const file = join(directory, "snapshot.json");
  const staging = `${file}.${process.pid}.tmp`;
  await writeFile(staging, JSON.stringify(snapshot), { mode: 0o600 });
  await rename(staging, file);
}

// Screddy writes every account it is signed in to; these cards add the ones Token Monitor
// cannot see itself, such as a second Cursor login that lives only inside Screddy.
const accountModules = new Set(["claude", "codex", "cursor", "devin", "grok"]);
// These two cards gather Cursor and Grok by account owner instead of by tool.
const ownerModules = new Set(["work", "personal"]);
const ownerProviders = new Set(["cursor", "grok"]);
const personalMailDomains = new Set([
  "gmail.com",
  "googlemail.com",
  "icloud.com",
  "me.com",
  "outlook.com",
  "hotmail.com",
  "yahoo.com",
  "proton.me",
]);
/** "work" for a company address; a consumer mailbox or no address is "personal". */
const accountOwner = (email) => {
  const domain = accountText(email)?.toLowerCase().split("@")[1];
  return !domain || personalMailDomains.has(domain) ? "personal" : "work";
};
const accountsMaxAgeMs = 15 * 60 * 1000;
// Token Monitor's window kinds. Screddy's "other" has no honest match, so it is left out.
const accountWindowKinds = {
  session: "session",
  daily: "daily",
  weekly: "weekly",
  monthly: "billing",
};
const accountText = (value) =>
  typeof value === "string" && value.trim() ? value.trim().slice(0, 80) : null;

/** The Screddy accounts card for one tool: accounts Token Monitor's own rows do not already show. */
function screddyAccountsReading({ file, nativeRows, moduleId, now }) {
  const byOwner = ownerModules.has(moduleId);
  if (!byOwner && !accountModules.has(moduleId)) return { status: "error", windows: [] };
  const fresh =
    finite(file?.writtenAt) !== null && now - file.writtenAt <= accountsMaxAgeMs ? file : null;
  if (fresh === null || !Array.isArray(fresh.accounts))
    return { status: "unavailable", windows: [] };
  const shown = new Set(
    (Array.isArray(nativeRows) ? nativeRows : [])
      .filter((row) => row?.provider === moduleId && typeof row.accountEmail === "string")
      .map((row) => row.accountEmail.trim().toLowerCase()),
  );
  const accounts = fresh.accounts.filter((account) =>
    byOwner
      ? ownerProviders.has(account?.provider) && accountOwner(account.email) === moduleId
      : account?.provider === moduleId &&
        !(typeof account.email === "string" && shown.has(account.email.trim().toLowerCase())),
  );
  if (accounts.length === 0) return { status: "notConfigured", windows: [] };
  const windows = accounts
    .flatMap((account) => {
      // Cursor's Overall often repeats a named pool; drop only that repeat.
      const all = Array.isArray(account.windows) ? account.windows : [];
      const isOverall = (window) => accountText(window?.label)?.toLowerCase() === "overall";
      const repeatsNamedPool = (window) =>
        account.provider === "cursor" &&
        isOverall(window) &&
        all.some(
          (other) =>
            accountText(other?.label) !== null &&
            !isOverall(other) &&
            other.kind === window.kind &&
            other.usedPercent === window.usedPercent &&
            other.resetsAt === window.resetsAt,
        );
      return all.flatMap((window) => {
        if (repeatsNamedPool(window)) return [];
        const usedPercent = finite(window?.usedPercent);
        const label = accountText(window?.label);
        const name = accountText(account.name);
        const kind = accountWindowKinds[window?.kind];
        if (usedPercent === null || !label || !name || !kind) return [];
        const resetsAt = typeof window.resetsAt === "string" ? window.resetsAt : undefined;
        return [
          {
            kind,
            label: `${name} · ${label}`.slice(0, 80),
            usedPercent: Math.min(100, Math.max(0, usedPercent)),
            ...(resetsAt ? { resetsAt } : {}),
            span: 2,
          },
        ];
      });
    })
    .slice(0, 16);
  const plan = accounts.length === 1 ? accountText(accounts[0].plan) : null;
  return { status: windows.length > 0 ? "ok" : "unavailable", windows, ...(plan ? { plan } : {}) };
}

async function readAccountsFile(path) {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch {
    return null;
  }
}

exports.screddyAccountsReading = screddyAccountsReading;
exports.liveRateFrom = liveRateFrom;
exports.settleQuery = settleQuery;
exports.buildSharedSnapshot = buildSharedSnapshot;
exports.activate = ({ host, log } = {}) => {
  const configuredHome = process.env.T3CODE_HOME?.trim();
  const home =
    configuredHome && isAbsolute(configuredHome)
      ? configuredHome
      : join(homedir(), ".screddys-ide");
  const directory = join(home, "userdata", "computer-use-activity");
  const snapshotDirectory = join(home, "userdata", "token-monitor");
  let trayIcon = false;
  let today = null;
  let limits = [];
  let totalsError = null;
  let lastTotalsAt = 0;
  let todayObservedAt = null;
  let limitsObservedAt = null;
  let running = null;
  let pending = false;
  async function writeOnce() {
    const now = Date.now();
    const refreshTotals = lastTotalsAt === 0 || now - lastTotalsAt >= totalsEveryMs;
    const rateSettled = await settleQuery(host, { resource: "liveRate" });
    const rateObservedAt = Date.now();
    const liveRate = rateSettled.ok
      ? liveRateFrom(rateSettled.result)
      : {
          state: "unavailable",
          reason: "queryFailed",
          speed: null,
          burn: null,
          activeAgents: null,
        };
    const rateError = rateSettled.ok ? null : `Could not read the live rate (${rateSettled.error})`;
    if (refreshTotals) {
      const [usageSettled, limitsSettled] = await Promise.all([
        settleQuery(host, { resource: "usage", period: "today" }),
        settleQuery(host, { resource: "limits", period: "today" }),
      ]);
      lastTotalsAt = Date.now();
      const failures = [];
      if (usageSettled.ok) {
        const next = todayFrom(usageSettled.result);
        if (next) {
          today = next;
          todayObservedAt = Date.now();
        } else failures.push("Token Monitor returned no usage total");
      } else failures.push(`Could not read today's usage (${usageSettled.error})`);
      if (
        limitsSettled.ok &&
        limitsSettled.result?.availability === "available" &&
        Array.isArray(limitsSettled.result.rows)
      ) {
        limits = limitsFrom(limitsSettled.result);
        limitsObservedAt = Date.now();
      } else failures.push(`Could not read plan limits (${limitsSettled.error ?? "unavailable"})`);
      totalsError = failures.length > 0 ? failures.join("; ") : null;
    }
    const error = [rateError, totalsError].filter(Boolean).join("; ") || null;
    await writeSnapshotFile(
      snapshotDirectory,
      buildSharedSnapshot({
        now: Date.now(),
        trayIcon,
        today,
        limits,
        liveRate,
        error,
        todayObservedAt,
        limitsObservedAt,
        rateObservedAt,
      }),
    );
  }
  // One write at a time. A tick that arrives while a query is still settling
  // runs immediately afterwards, so a slow totals read cannot skip the rate.
  function share() {
    if (!host?.call) return undefined;
    if (running) {
      pending = true;
      return running;
    }
    running = (async () => {
      try {
        do {
          pending = false;
          try {
            await writeOnce();
          } catch (error) {
            log?.(`Could not share Token Monitor numbers with Screddy: ${error?.message ?? error}`);
          }
        } while (pending);
      } finally {
        running = null;
      }
    })();
    return running;
  }
  void share();
  const timer = setInterval(share, snapshotEveryMs);
  timer.unref?.();
  return {
    dispose() {
      clearInterval(timer);
    },
    async call(method, args) {
      if (method === "limits.collect") {
        const moduleId = typeof args?.moduleId === "string" ? args.moduleId : "";
        const [file, native] = await Promise.all([
          readAccountsFile(join(snapshotDirectory, "screddy-accounts.json")),
          settleQuery(host, { resource: "limits", period: "today" }),
        ]);
        const nativeRows =
          native.ok && Array.isArray(native.result?.rows) ? native.result.rows : [];
        return screddyAccountsReading({ file, nativeRows, moduleId, now: Date.now() });
      }
      if (method === "openWebsite") {
        await runFile("/usr/bin/open", ["https://shawn-reddy.com/"], { timeout: 10000 });
        return true;
      }
      if (method === "trayShown") {
        if (!trayIcon) {
          trayIcon = true;
          await share();
        }
        return true;
      }
      if (method !== "activeApplications") throw new Error("Unknown operation");
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
      const now = Date.now();
      const reads = entries
        .filter((entry) => entry.isFile() && markerName.test(entry.name))
        .map((entry) => readMarker(join(directory, entry.name), now).catch(() => undefined));
      const active = (await Promise.all(reads)).filter(Boolean);
      active.sort((left, right) => right.startedAt - left.startedAt);
      return [...new Set(active.map((reading) => reading.application))];
    },
  };
};
