#!/usr/bin/env node
// Pulls usage-only copies of Claude Code and Codex transcripts from the machines listed in
// ~/.screddys-ide/remote-usage.json into <base>/remote-usage/<id>/<provider> (see the README).
//   node integrations/remote-usage/pull.mjs [--days N] [--accounts]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeReadline from "node:readline";
import * as NodeURL from "node:url";

import { syncDirectory } from "../agent-sync/agent-sync.mjs";

const PROVIDERS = {
  claude: { folder: "projects", label: "Claude" },
  codex: { folder: "sessions", label: "Codex" },
};
const ID = /^[a-z0-9][a-z0-9-]{0,40}$/;
// An ssh host or alias; nothing that ssh could read as an option.
const SSH_TARGET = /^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,120}$/;

const fail = (message) => {
  throw new Error(`remote-usage config: ${message}`);
};

export function loadConfig(raw) {
  if (!raw || !Array.isArray(raw.remotes)) fail("needs a `remotes` list");
  return raw.remotes.map((remote) => {
    if (typeof remote?.id !== "string" || !ID.test(remote.id))
      fail("each remote needs a short lowercase `id`");
    if (typeof remote.ssh !== "string" || !SSH_TARGET.test(remote.ssh))
      fail(`${remote.id}: \`ssh\` must be a host or alias`);
    if (!Array.isArray(remote.sources)) fail(`${remote.id}: needs \`sources\``);
    const sources = remote.sources.map((source) => {
      if (!(source?.provider in PROVIDERS)) fail(`${remote.id}: provider must be claude or codex`);
      if (typeof source.path !== "string" || !source.path.startsWith("/"))
        fail(`${remote.id}: \`path\` must be absolute`);
      return { provider: source.provider, path: source.path };
    });
    const label =
      typeof remote.label === "string" && remote.label.trim() ? remote.label.trim() : remote.id;
    return { id: remote.id, label, ssh: remote.ssh, sources };
  });
}

const accountHome = (baseDir, id, provider) => NodePath.join(baseDir, "remote-usage", id, provider);

/** The usage accounts that make Screddy count each pulled folder, keyed by account id. */
export function accountsFor(remotes, baseDir) {
  const accounts = {};
  for (const remote of remotes) {
    for (const provider of new Set(remote.sources.map((source) => source.provider))) {
      accounts[`remote-${remote.id}-${provider}`] = {
        provider,
        label: `${remote.label} · ${PROVIDERS[provider].label}`,
        homePath: accountHome(baseDir, remote.id, provider),
        enabled: true,
      };
    }
  }
  return accounts;
}

function safeTarget(root, file) {
  if (typeof file !== "string" || !file.endsWith(".jsonl") || NodePath.isAbsolute(file))
    return null;
  const target = NodePath.resolve(root, file);
  return target.startsWith(NodePath.resolve(root) + NodePath.sep) ? target : null;
}

/**
 * Writes strip.mjs frames below `root`. A frame with `l: null` starts a file afresh; the file
 * replaces the earlier copy only once all its lines have arrived. The other machine is not
 * trusted with where files land: anything outside `root` or not a .jsonl is skipped.
 */
export async function writeFrames(root, frames) {
  const result = { files: 0, lines: 0, skipped: 0 };
  let open = null;
  const close = () => {
    if (!open) return;
    NodeFS.closeSync(open.fd);
    NodeFS.renameSync(open.temp, open.target);
    open = null;
  };
  for await (const raw of frames) {
    let frame;
    try {
      frame = JSON.parse(raw);
    } catch {
      result.skipped += 1;
      continue;
    }
    const target = safeTarget(root, frame?.f);
    if (target === null || (frame.l !== null && typeof frame.l !== "string")) {
      result.skipped += 1;
      continue;
    }
    if (frame.l === null) {
      close();
      NodeFS.mkdirSync(NodePath.dirname(target), { recursive: true });
      const temp = `${target}.part`;
      open = { target, temp, fd: NodeFS.openSync(temp, "w", 0o600) };
      result.files += 1;
    } else if (open?.target === target) {
      NodeFS.writeSync(open.fd, `${frame.l}\n`);
      result.lines += 1;
    } else {
      result.skipped += 1;
    }
  }
  close();
  return result;
}

function pullSource(remote, source, days, baseDir) {
  const script = NodeFS.readFileSync(
    NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "strip.mjs"),
  );
  const quoted = `'${source.path.replaceAll("'", `'\\''`)}'`;
  // The script goes over stdin, so nothing is installed on the other machine.
  const child = NodeChildProcess.spawn(
    "ssh",
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "--",
      remote.ssh,
      `node --input-type=module - --strip ${source.provider} ${quoted} ${days}`,
    ],
    { stdio: ["pipe", "pipe", "inherit"] },
  );
  child.stdin.end(script);
  const root = NodePath.join(
    accountHome(baseDir, remote.id, source.provider),
    PROVIDERS[source.provider].folder,
  );
  const done = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) =>
      code === 0 ? resolve() : reject(new Error(`ssh ${remote.ssh} exited ${code}`)),
    );
  });
  return writeFrames(root, NodeReadline.createInterface({ input: child.stdout })).then(
    async (result) => {
      await done;
      return result;
    },
  );
}

async function main(args) {
  // Agent Sync already resolves Screddy's data folder (T3CODE_HOME or ~/.screddys-ide).
  const baseDir = NodePath.resolve(syncDirectory(), "..", "..");
  const configPath = NodePath.join(baseDir, "remote-usage.json");
  const remotes = loadConfig(JSON.parse(NodeFS.readFileSync(configPath, "utf8")));
  if (args.includes("--accounts")) {
    console.log(JSON.stringify(accountsFor(remotes, baseDir), null, 2));
    return;
  }
  const at = args.indexOf("--days");
  const days = at >= 0 ? Number(args[at + 1]) : 3;
  if (!(days > 0)) fail("--days needs a positive number");
  let failed = false;
  for (const remote of remotes) {
    for (const source of remote.sources) {
      try {
        const result = await pullSource(remote, source, days, baseDir);
        console.log(
          `${remote.id} ${source.provider}: ${result.files} files, ${result.lines} usage lines${result.skipped ? `, ${result.skipped} skipped` : ""}`,
        );
      } catch (error) {
        failed = true;
        console.error(`${remote.id} ${source.provider}: ${error.message}`);
      }
    }
  }
  if (failed) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === NodeURL.pathToFileURL(process.argv[1]).href) {
  await main(process.argv.slice(2));
}
