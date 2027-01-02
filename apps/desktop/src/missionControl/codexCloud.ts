// @effect-diagnostics nodeBuiltinImport:off -- The signed-in Codex CLI owns this local profile.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Schema from "effect/Schema";
import { WebSocket } from "undici";

import { obj, str } from "./sources.ts";

export class CodexCloudError extends Schema.TaggedError<
  CodexCloudError,
  { readonly brand: unique symbol }
>()("CodexCloudError", {
  message: Schema.String,
}) {}

async function openAccountSocket(home: string) {
  const directory = process.env.CODEX_HOME || NodePath.join(home, ".codex");
  try {
    if (!NodePath.isAbsolute(directory)) throw new Error();
    const login = obj(
      JSON.parse(await NodeFSP.readFile(NodePath.join(directory, "auth.json"), "utf8")),
    );
    const tokens = obj(login.tokens);
    const account = str(tokens.account_id);
    const access = str(tokens.access_token);
    const claims = obj(
      JSON.parse(
        Buffer.from(str(tokens.id_token).split(".")[1] ?? "", "base64url").toString("utf8"),
      ),
    );
    const identity = obj(claims["https://api.openai.com/auth"]);
    if (
      !account ||
      !access ||
      (login.auth_mode && login.auth_mode !== "chatgpt") ||
      (identity.chatgpt_account_id && identity.chatgpt_account_id !== account) ||
      identity.chatgpt_account_is_fedramp ||
      claims.chatgpt_account_is_fedramp
    )
      throw new Error();

    return new WebSocket("wss://codex-cloud-backend.chatgpt.com/", {
      protocols: ["codex-app-server", "codex-client.desktop", "openai-bearer." + access],
      headers: {
        "X-OpenAI-Product-Sku": "codex",
        "ChatGPT-Account-Id": account,
        originator: "screddy",
        "User-Agent": "Screddy/1.0",
      },
    });
  } catch {
    throw new CodexCloudError({
      message: "Check the ChatGPT sign-in for Codex on this Mac, then refresh activity.",
    });
  }
}

// Only list metadata. Resuming a thread would attach this client to a live session.
export async function listCloudThreads(
  socket: Pick<WebSocket, "send" | "close" | "addEventListener">,
  deadline = AbortSignal.timeout(12_000),
) {
  const request = Promise.withResolvers<unknown>();
  const listeners = new AbortController();
  const options = { signal: listeners.signal };
  const expired = () =>
    request.reject(
      new CodexCloudError({ message: "Codex Cloud timed out. Refresh activity to try again." }),
    );
  if (deadline.aborted) expired();
  else deadline.addEventListener("abort", expired, options);
  const fail = () =>
    request.reject(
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
              clientInfo: { name: "screddy", version: "1.0" },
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
        if (reply.method || reply.id !== (initialized ? 2 : 1)) return;
        if (reply.error || !reply.result) return fail();
        if (initialized) return request.resolve(reply.result);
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

export async function readCodexCloud(home: string) {
  return listCloudThreads(await openAccountSocket(home));
}
