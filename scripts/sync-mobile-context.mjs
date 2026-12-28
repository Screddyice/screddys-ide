import * as NodeChildProcess from "node:child_process";
import * as NodeFSP from "node:fs/promises";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { bindingsAt } from "../apps/desktop/src/missionControl/sources.ts";
import { isRestrictedText } from "../apps/desktop/src/missionControl/context.ts";
import { readHealth } from "../apps/desktop/src/missionControl/health.ts";

const base = NodePath.join(NodeOS.homedir(), ".screddys-ide");
const bundle = "com.screddy.ide.mobile.duo";
const [device, adapter] = process.argv.slice(2);
function ctl(...args) {
  return NodeChildProcess.execFileSync(
    "/usr/bin/xcrun",
    ["devicectl", "device", ...args, "--device", device, "--timeout", "20"],
    { encoding: "utf8", timeout: 25000, stdio: ["ignore", "pipe", "ignore"] },
  );
}
function priorities() {
  return new Promise((resolve, reject) => {
    const socket = NodeNet.connect(NodePath.join(base, "sockets/mission-control.sock"));
    let text = "";
    socket.setEncoding("utf8");
    socket.setTimeout(90000, () => socket.destroy(new Error()));
    socket.on("connect", () =>
      socket.end(
        JSON.stringify({ op: "priorities", payload: { view: "priorities", refresh: false } }) +
          "\n",
      ),
    );
    socket.on("error", reject);
    socket.on("data", (chunk) => {
      text += chunk;
      if (text.length > 8 * 1024 * 1024) socket.destroy(new Error());
    });
    socket.on("end", () => {
      try {
        const reply = JSON.parse(text);
        if (reply.ok && reply.result?.configured) resolve(reply.result);
        else reject(new Error());
      } catch {
        reject(new Error());
      }
    });
  });
}
async function sync() {
  if (!device || !adapter) throw new Error();
  if (device !== "--check" && !ctl("info", "apps").split(/\s+/).includes(bundle)) return;
  const mac = (
    await NodeFSP.readFile(NodePath.join(base, "userdata/environment-id"), "utf8")
  ).trim();
  const bindings = await bindingsAt(base);
  if (!bindings) throw new Error();
  const safe = (item) =>
    typeof item.title === "string" &&
    !item.taskContext?.restricted &&
    !isRestrictedText(item.title, bindings.restrictedTerms);
  const [feed, health, tasks] = await Promise.all([
    priorities().catch(() => null),
    bindings.healthCommand
      ? readHealth(bindings.healthCommand, "shawn")
          .then((r) => r.items.map((i) => ({ source: i.detail, title: i.title })))
          .catch(() => null)
      : null,
    import(NodeURL.pathToFileURL(adapter).href)
      .then(async ({ readConnection }) => {
        const rows = JSON.parse(
          await readConnection(base, NodeOS.homedir(), "cmem", "personal_tasks"),
        );
        const rank = { high: 0, medium: 1, low: 2 };
        return rows
          .filter((t) => t.status === "todo" && safe(t))
          .sort(
            (a, b) =>
              (rank[a.priority] ?? 3) - (rank[b.priority] ?? 3) ||
              String(a.dueDate ?? "z").localeCompare(String(b.dueDate ?? "z")),
          )
          .map((t) => ({ source: "CMEM · " + t.priority, title: t.title.slice(0, 240) }));
      })
      .catch(() => null),
  ]);
  const ranked =
    feed?.items
      .filter((i) => !["health", "lessons"].includes(i.source) && safe(i))
      .map((i) => ({ source: i.source, title: i.title.slice(0, 240) })) ?? null;
  const seen = new Set(ranked?.map((i) => i.title));
  const data = {
    mac,
    synced: Date.now(),
    priorities: ranked,
    tasks: tasks?.filter((i) => !seen.has(i.title)) ?? null,
    health,
    unavailable: [
      ...new Set(feed?.sources.filter((s) => s.state !== "ready").map((s) => s.source)),
    ],
  };
  const bytes = JSON.stringify(data);
  if (Buffer.byteLength(bytes) >= 200000) throw new Error();
  if (device !== "--check") {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-context-"));
    try {
      const path = NodePath.join(dir, "mission-context.json");
      await NodeFSP.writeFile(path, bytes, { mode: 0o600 });
      const target = "Library/Caches/mission-context.json";
      const domain = ["--domain-type", "appDataContainer", "--domain-identifier", bundle];
      ctl("copy", "to", ...domain, "--source", path, "--destination", target);
      const check = NodePath.join(dir, "check.json");
      ctl("copy", "from", ...domain, "--source", target, "--destination", check);
      if ((await NodeFSP.readFile(check, "utf8")) !== bytes) throw new Error();
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  }
  console.log(
    JSON.stringify({
      verified: device !== "--check",
      priorities: ranked?.length,
      tasks: data.tasks?.length,
      health: health?.length,
      limited: data.unavailable.length,
    }),
  );
}
sync().catch(() => {
  console.error("Mobile context sync unavailable");
  process.exitCode = 1;
});
