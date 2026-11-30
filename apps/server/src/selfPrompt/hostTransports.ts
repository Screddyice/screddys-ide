// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalFetch:off globalJsonInEffect:off - Plain Node stdio and HTTP clients for the host JEV and Smart Agents launchers, outside Effect code.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const JEV_URL = "https://openrouter.ai/api/alpha/decisions";
/** Same model as the on-device router (claude-code-harness route_model.py). */
const JEV_MODEL = "typesafe/jev-1.13";
const JEV_TIMEOUT_MS = 45_000;
const LESSONS_TIMEOUT_MS = 40_000;

export interface Transports {
  /** Returns the JEV receipt and the route that answered, or fails with a short reason. */
  readonly jev: (payload: unknown) => Promise<{ response: unknown; via: string }>;
  /** Returns corpus_search text. */
  readonly lessons: (task: string) => Promise<string>;
}

const hostPath = (env: NodeJS.ProcessEnv) =>
  [env.PATH, "/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin"].filter(Boolean).join(":");

function runOnce(
  command: string,
  stdin: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      command,
      [],
      { env, timeout: timeoutMs, maxBuffer: 1_000_000 },
      (error, stdout) =>
        error ? reject(new Error(`exit ${error.code ?? "error"}`)) : resolve(stdout),
    );
    child.stdin?.on("error", reject);
    child.stdin?.end(stdin);
  });
}

/** Minimal MCP stdio exchange: initialize, call one tool, read its result, stop the server. */
function mcpCall(
  command: string,
  tool: string,
  args: unknown,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, [], { env, stdio: ["pipe", "pipe", "ignore"] });
    let buffer = "";
    let done = false;
    const finish = (error: Error | null, value?: unknown) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      child.kill();
      if (error) reject(error);
      else resolve(value);
    };
    const timer = setTimeout(() => finish(new Error("timed out")), timeoutMs);
    child.on("error", (error) => finish(error));
    child.on("exit", () => finish(new Error("server exited before replying")));
    child.stdout.on("data", (chunk: Buffer) => {
      buffer += chunk.toString("utf8");
      let newline: number;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (!line.startsWith("{")) continue;
        try {
          const message = JSON.parse(line) as { id?: number; result?: unknown; error?: unknown };
          if (message.id !== 2) continue;
          if (message.error) finish(new Error("tool error"));
          else finish(null, message.result);
        } catch {
          // Not JSON-RPC; keep reading.
        }
      }
    });
    child.stdin.on("error", () => undefined);
    child.stdin.write(
      [
        {
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2024-11-05",
            capabilities: {},
            clientInfo: { name: "screddy-self-prompt", version: "1" },
          },
        },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: tool, arguments: args } },
      ]
        .map((message) => JSON.stringify(message))
        .join("\n") + "\n",
    );
  });
}

const executable = (file: string) => {
  try {
    NodeFS.accessSync(file, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
};

/**
 * JEV routes, in the same order as the on-device router: the Mac's `jev-decide-local`
 * (MODEL_ROUTING_JEV_LOCAL overrides the path), then the OpenRouter decisions endpoint with
 * JEV_OPENROUTER_API_KEY from the environment. Smart Agents is the read-only corpus_search MCP.
 */
export function hostTransports(home: string, env: NodeJS.ProcessEnv): Transports {
  const childEnv = { ...env, HOME: home, PATH: hostPath(env) };
  const jevLocal =
    env.MODEL_ROUTING_JEV_LOCAL?.trim() || NodePath.join(home, ".local/bin/jev-decide-local");
  const smartAgents =
    env.SCREDDY_SMART_AGENTS_COMMAND?.trim() ||
    NodePath.join(home, "projects/SRC/smart-agents/plugin/bin/smart-agents-mcp");
  return {
    jev: async (payload) => {
      if (env.MODEL_ROUTING_JEV === "off") throw new Error("jev disabled");
      const reasons: string[] = [];
      if (executable(jevLocal)) {
        try {
          const stdout = await runOnce(jevLocal, JSON.stringify(payload), childEnv, JEV_TIMEOUT_MS);
          return { response: JSON.parse(stdout.trim()), via: "jev-decide-local" };
        } catch (cause) {
          reasons.push(`jev-decide-local ${(cause as Error).message}`);
        }
      }
      const key = env.JEV_OPENROUTER_API_KEY?.trim();
      if (key) {
        try {
          const reply = await fetch(JEV_URL, {
            method: "POST",
            headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
            body: JSON.stringify({ model: JEV_MODEL, ...(payload as object) }),
            redirect: "error",
            signal: AbortSignal.timeout(JEV_TIMEOUT_MS),
          });
          if (!reply.ok) throw new Error(`status ${reply.status}`);
          return { response: await reply.json(), via: "openrouter-key" };
        } catch (cause) {
          reasons.push(`openrouter ${(cause as Error).message}`);
        }
      }
      throw new Error(reasons.join("; ") || "no JEV route on this machine");
    },
    lessons: async (task) => {
      if (!executable(smartAgents)) throw new Error("smart-agents launcher not found");
      const result = (await mcpCall(
        smartAgents,
        "corpus_search",
        { task, limit: 3 },
        childEnv,
        LESSONS_TIMEOUT_MS,
      )) as { isError?: boolean; content?: Array<{ type?: string; text?: string }> };
      if (result?.isError) throw new Error("corpus_search error");
      return (result?.content ?? []).map((item) => item.text ?? "").join("\n\n");
    },
  };
}

/** Appends one JSON line per file; a log that cannot be written never blocks the prompt. */
export function appendJsonLine(files: readonly string[], value: unknown): void {
  const line = `${JSON.stringify(value)}\n`;
  for (const file of files) {
    try {
      NodeFS.mkdirSync(NodePath.dirname(file), { recursive: true });
      NodeFS.appendFileSync(file, line, { mode: 0o600 });
    } catch {
      // Ignore: logging is best effort.
    }
  }
}
