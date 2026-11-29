#!/usr/bin/env node
// Registers Screddy Agent Sync in Claude Code, Codex and Cursor, removes it, or reports it.
//   node integrations/agent-sync/install.mjs [install|uninstall|status] [claude] [codex] [cursor]
// With no tool named it acts on all three. CLAUDE_CONFIG_DIR and CODEX_HOME pick other profiles.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { syncDirectory } from "./agent-sync.mjs";

const SCRIPT_NAME = "agent-sync.mjs";

const claudeEvents = ["SessionStart", "UserPromptSubmit", "Stop", "SessionEnd"];
export const TOOLS = {
  claude: {
    label: "Claude Code",
    configPath: (env) =>
      NodePath.join(
        configuredDir(env.CLAUDE_CONFIG_DIR) ?? NodePath.join(NodeOS.homedir(), ".claude"),
        "settings.json",
      ),
    events: claudeEvents,
    entry: (command) => ({ hooks: [{ type: "command", command }] }),
  },
  codex: {
    label: "Codex",
    configPath: (env) =>
      NodePath.join(
        configuredDir(env.CODEX_HOME) ?? NodePath.join(NodeOS.homedir(), ".codex"),
        "hooks.json",
      ),
    events: claudeEvents,
    entry: (command) => ({ hooks: [{ type: "command", command }] }),
  },
  cursor: {
    label: "Cursor",
    configPath: () => NodePath.join(NodeOS.homedir(), ".cursor", "hooks.json"),
    events: ["sessionStart", "beforeSubmitPrompt", "stop", "sessionEnd"],
    entry: (command) => ({ command }),
    initial: { version: 1 },
  },
};

function configuredDir(value) {
  const dir = value?.trim();
  return dir && NodePath.isAbsolute(dir) ? dir : undefined;
}

const shellQuote = (value) => `"${value.replace(/(["\\$`])/g, "\\$1")}"`;

// Homebrew runs node from a versioned Cellar folder that `brew upgrade` deletes, which would break
// every hook. Its `<prefix>/opt/<formula>` link follows upgrades, so record that when it exists.
export function stableNodePath(execPath, exists = NodeFS.existsSync) {
  const match = /^(.*)\/Cellar\/([^/]+)\/[^/]+\/bin\/node$/u.exec(execPath);
  if (!match) return execPath;
  const linked = `${match[1]}/opt/${match[2]}/bin/node`;
  return exists(linked) ? linked : execPath;
}

export const hookCommand = (nodePath, scriptPath, tool) =>
  `${shellQuote(nodePath)} ${shellQuote(scriptPath)} ${tool}`;

const isOurs = (entry) => JSON.stringify(entry ?? null).includes(SCRIPT_NAME);

/** The config with every Agent Sync entry removed, then (unless `command` is null) one added per event. */
export function withAgentSync(config, tool, command) {
  const { events, entry, initial } = TOOLS[tool];
  const next = { ...initial, ...config };
  const hooks = { ...next.hooks };
  for (const [event, entries] of Object.entries(hooks)) {
    if (!Array.isArray(entries)) continue;
    const kept = entries.filter((item) => !isOurs(item));
    if (kept.length > 0) hooks[event] = kept;
    else delete hooks[event];
  }
  if (command !== null) {
    for (const event of events) hooks[event] = [...(hooks[event] ?? []), entry(command)];
  }
  if (Object.keys(hooks).length > 0) next.hooks = hooks;
  else delete next.hooks;
  return next;
}

export const isInstalled = (config, tool) =>
  TOOLS[tool].events.every((event) => (config?.hooks?.[event] ?? []).some(isOurs));

function readConfig(path) {
  if (!NodeFS.existsSync(path)) return {};
  const parsed = JSON.parse(NodeFS.readFileSync(path, "utf8"));
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error(`${path} does not hold a JSON object`);
  }
  return parsed;
}

function writeConfig(path, config) {
  NodeFS.mkdirSync(NodePath.dirname(path), { recursive: true });
  const staging = `${path}.${process.pid}.tmp`;
  NodeFS.writeFileSync(staging, `${JSON.stringify(config, null, 2)}\n`);
  NodeFS.renameSync(staging, path);
}

function lastEvents(directory) {
  const latest = new Map();
  const days = NodeFS.existsSync(directory)
    ? NodeFS.readdirSync(directory)
        .filter((name) => /^\d{4}-\d{2}-\d{2}\.jsonl$/u.test(name))
        .sort()
    : [];
  for (const name of days.slice(-7)) {
    for (const line of NodeFS.readFileSync(NodePath.join(directory, name), "utf8").split("\n")) {
      try {
        const { provider, at } = JSON.parse(line);
        if (Number.isFinite(at) && at > (latest.get(provider) ?? 0)) latest.set(provider, at);
      } catch {}
    }
  }
  return latest;
}

function main() {
  const args = process.argv.slice(2);
  const action = ["install", "uninstall", "status"].includes(args[0]) ? args.shift() : "install";
  const unknown = args.filter((tool) => !(tool in TOOLS));
  if (unknown.length > 0) {
    console.error(`Unknown tool: ${unknown.join(", ")}. Use claude, codex or cursor.`);
    process.exit(2);
  }
  const tools = args.length > 0 ? args : Object.keys(TOOLS);

  const home = NodePath.dirname(NodePath.dirname(syncDirectory()));
  const scriptPath = NodePath.join(home, "agent-sync", SCRIPT_NAME);
  if (action === "install") {
    NodeFS.mkdirSync(NodePath.dirname(scriptPath), { recursive: true });
    NodeFS.copyFileSync(
      NodePath.join(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), SCRIPT_NAME),
      scriptPath,
    );
  }
  const latest = action === "status" ? lastEvents(syncDirectory()) : new Map();

  let failed = false;
  for (const tool of tools) {
    const { label, configPath } = TOOLS[tool];
    const path = configPath(process.env);
    try {
      const config = readConfig(path);
      if (action === "status") {
        const at = latest.get(tool);
        const seen = at ? `last event ${new Date(at).toLocaleString()}` : "no events in 7 days";
        console.log(
          `${label}: ${isInstalled(config, tool) ? "installed" : "not installed"} (${path}), ${seen}`,
        );
        continue;
      }
      const command =
        action === "install"
          ? hookCommand(stableNodePath(process.execPath), scriptPath, tool)
          : null;
      writeConfig(path, withAgentSync(config, tool, command));
      console.log(`${label}: ${action === "install" ? "installed in" : "removed from"} ${path}`);
    } catch (error) {
      failed = true;
      console.error(`${label}: left unchanged, ${error.message}`);
    }
  }
  if (action === "install" && tools.includes("codex")) {
    console.log("Codex asks you to trust new hooks once; approve Screddy Agent Sync when it does.");
  }
  process.exit(failed ? 1 : 0);
}

if (process.argv[1] && NodeURL.fileURLToPath(import.meta.url) === process.argv[1]) main();
