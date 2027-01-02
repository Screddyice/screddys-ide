// @effect-diagnostics nodeBuiltinImport:off -- The signed-in Codex CLI owns this local profile.
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { getGlobalDispatcher, WebSocket } from "undici";

import { obj, rows, str } from "./sources.ts";

export class CodexCloudError extends Schema.TaggedError<
  CodexCloudError,
  { readonly brand: unique symbol }
>()("CodexCloudError", {
  message: Schema.String,
}) {}

const isCodexCloudError = Schema.is(CodexCloudError);
const clientInfo = { name: "screddy", version: "1.0" };

// The CLI owns credential storage (including Keychain) and managed token refresh.
// Use a private stdio connection. Never copy the profile, log replies or run login.
async function readWithProfile(home: string, now: number) {
  const directory = process.env.CODEX_HOME || NodePath.join(home, ".codex");
  if (!NodePath.isAbsolute(directory)) throw new Error();
  const child = NodeChildProcess.spawn("codex", ["app-server", "--listen", "stdio://"], {
    cwd: home,
    env: {
      HOME: home,
      CODEX_HOME: directory,
      PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      NO_COLOR: "1",
    },
    stdio: ["pipe", "pipe", "ignore"],
  });
  const lines = NodeReadline.createInterface({ input: child.stdout });
  const replies = lines[Symbol.asyncIterator]();
  const stop = () => lines.close();
  child.once("error", stop);
  child.once("exit", stop);
  child.stdin.on("error", stop);
  child.stdout.on("error", stop);
  const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
  let id = 0;
  async function call(method: string, params: object) {
    send({ id: ++id, method, params });
    for (;;) {
      const line = await replies.next();
      if (line.done || line.value.length > 1024 * 1024) throw new Error();
      const reply = obj(JSON.parse(line.value));
      if (reply.method || reply.id !== id) continue;
      if (reply.error || !reply.result) throw new Error();
      return obj(reply.result);
    }
  }
  const startCliTimeout = () => {
    const deadline = AbortSignal.timeout(12_000);
    deadline.addEventListener("abort", stop, { once: true });
    return () => deadline.removeEventListener("abort", stop);
  };
  let cancelCliTimeout = startCliTimeout();
  try {
    await call("initialize", { clientInfo, capabilities: { experimentalApi: true } });
    send({ method: "initialized", params: {} });
    let originalAccount: string | undefined;
    let rejectedAccess: string | undefined;
    // Expiry and an explicit server rejection share a single managed refresh.
    for (const refreshToken of [false, true]) {
      const profile = await call("account/read", { refreshToken });
      if (obj(profile.account).type !== "chatgpt") throw new Error();
      const routing = obj(profile.workspaceRouting);
      if (routing.accountRoutingOverride && routing.accountRoutingOverride !== "NO_CONSTRAINT")
        throw new Error();
      const status = await call("getAuthStatus", { includeToken: true, refreshToken: false });
      if (status.authMethod !== "chatgpt") throw new Error();
      const access = str(status.authToken);
      const claims = obj(
        JSON.parse(Buffer.from(access.split(".")[1] ?? "", "base64url").toString("utf8")),
      );
      const identity = obj(claims["https://api.openai.com/auth"]);
      const account = str(identity.chatgpt_account_id);
      if (
        !account ||
        (originalAccount && originalAccount !== account) ||
        (routing.chatgptAccountId && routing.chatgptAccountId !== account) ||
        identity.chatgpt_account_is_fedramp ||
        claims.chatgpt_account_is_fedramp ||
        typeof claims.exp !== "number" ||
        !Number.isFinite(claims.exp)
      )
        throw new Error();
      originalAccount = account;
      if (access === rejectedAccess || claims.exp <= now / 1000 + 30) continue;

      // A late 401 must leave the CLI available for the one managed refresh.
      cancelCliTimeout();
      let unauthorized = false;
      const markUnauthorized = () => {
        unauthorized = true;
      };
      const socket = openAccountSocket(account, access, markUnauthorized);
      try {
        return await listCloudThreads(socket, undefined, markUnauthorized);
      } catch (error) {
        if (!unauthorized || refreshToken) throw error;
        rejectedAccess = access;
        cancelCliTimeout = startCliTimeout();
      }
    }
    throw new Error();
  } finally {
    cancelCliTimeout();
    lines.close();
    child.stdin.end();
    child.kill();
  }
}

function openAccountSocket(account: string, access: string, onUnauthorized: () => void) {
  // WebSocket reports a generic error on a failed handshake. Observe just this
  // socket's HTTP response without subscribing to process-wide diagnostics.
  const dispatcher = getGlobalDispatcher().compose(
    (dispatch) => (options, handler) =>
      dispatch(options, {
        ...handler,
        onResponseStart(...args) {
          if (args[1] === 401) onUnauthorized();
          return handler.onResponseStart?.call(this, ...args);
        },
        onRequestUpgrade(...args) {
          if (args[1] === 401) onUnauthorized();
          return handler.onRequestUpgrade?.call(this, ...args);
        },
      }),
  );
  return new WebSocket("wss://codex-cloud-backend.chatgpt.com/", {
    dispatcher,
    protocols: ["codex-app-server", "codex-client.desktop", "openai-bearer." + access],
    headers: {
      "X-OpenAI-Product-Sku": "codex",
      "ChatGPT-Account-Id": account,
      originator: "screddy",
      "User-Agent": "Screddy/1.0",
    },
  });
}

// Only list metadata. Resuming a thread would attach this client to a live session.
export async function listCloudThreads(
  socket: Pick<WebSocket, "send" | "close" | "addEventListener">,
  deadline = AbortSignal.timeout(12_000),
  onUnauthorized?: () => void,
) {
  const request = Promise.withResolvers<unknown>();
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  let listed: Record<string, unknown> | undefined;
  const pending = new Map<number, Record<string, unknown>>();
  const queue: Record<string, unknown>[] = [];
  let nextId = 3;
  // An unloaded thread may have no environment on the page. Only ask for metadata.
  // Never resume a thread, and keep the list if a metadata read fails or times out.
  function readMissing() {
    while (queue.length && pending.size < 4) {
      const thread = queue.shift()!;
      const id = nextId++;
      pending.set(id, thread);
      socket.send(
        JSON.stringify({
          id,
          method: "thread/read",
          params: { threadId: thread.id, includeTurns: false },
        }),
      );
    }
    if (!pending.size) request.resolve(listed);
  }
  const expired = () =>
    listed
      ? request.resolve(listed)
      : request.reject(
          new CodexCloudError({ message: "Codex Cloud timed out. Refresh activity to try again." }),
        );
  if (deadline.aborted) expired();
  else deadline.addEventListener("abort", expired, options);
  const fail = () =>
    listed
      ? request.resolve(listed)
      : request.reject(
          new CodexCloudError({
            message: "Couldn’t list Codex Cloud sessions. Check your connection and Codex sign-in.",
          }),
        );
  let initialized = false;
  socket.addEventListener("error", fail, options);
  socket.addEventListener("close", fail, options);
  socket.addEventListener(
    "open",
    () => {
      try {
        socket.send(
          JSON.stringify({
            id: 1,
            method: "initialize",
            params: {
              clientInfo,
              capabilities: { experimentalApi: true },
            },
          }),
        );
      } catch {
        fail();
      }
    },
    options,
  );
  socket.addEventListener(
    "message",
    ({ data }) => {
      try {
        if (typeof data !== "string" || data.length > 2 * 1024 * 1024) return fail();
        const reply = obj(JSON.parse(data));
        if (reply.method || typeof reply.id !== "number") return;
        if (listed) {
          const original = pending.get(reply.id);
          if (!original) return;
          pending.delete(reply.id);
          const detail = obj(obj(reply.result).thread);
          if (!reply.error && detail.id === original.id && Array.isArray(detail.environments)) {
            original.environments = detail.environments;
          }
          return readMissing();
        }
        if (reply.id !== (initialized ? 2 : 1)) return;
        if (reply.error) {
          // Only a matching initialize/list response can reject this session.
          // A single unreadable thread must not invalidate the whole page.
          const error = obj(reply.error);
          if (error.code === 401 || obj(error.data).codexErrorInfo === "unauthorized") {
            onUnauthorized?.();
          }
          return fail();
        }
        if (!reply.result) return fail();
        if (initialized) {
          listed = obj(reply.result);
          for (const thread of rows(listed.data).slice(0, 30)) {
            if (thread.environments == null && str(thread.id)) queue.push(thread);
          }
          return readMissing();
        }
        initialized = true;
        socket.send(JSON.stringify({ method: "initialized", params: {} }));
        socket.send(
          JSON.stringify({
            id: 2,
            method: "thread/list",
            params: { archived: false, limit: 30, sortKey: "updated_at", sortDirection: "desc" },
          }),
        );
      } catch {
        fail();
      }
    },
    options,
  );
  try {
    return await request.promise;
  } finally {
    listeners.abort();
    socket.close();
  }
}

export async function readCodexCloud(home: string, now: number) {
  try {
    return await readWithProfile(home, now);
  } catch (error) {
    if (isCodexCloudError(error)) throw error;
    throw new CodexCloudError({
      message: "Check the ChatGPT sign-in for Codex on this Mac, then refresh activity.",
    });
  }
}
