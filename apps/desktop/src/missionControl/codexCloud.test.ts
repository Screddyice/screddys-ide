// @effect-diagnostics nodeBuiltinImport:off -- In-memory stand-ins for the CLI and socket.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { readCodexCloud } from "./codexCloud.ts";

const { launch, connect } = vi.hoisted(() => ({ launch: vi.fn(), connect: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: launch, execFile: vi.fn() }));
vi.mock("undici", () => ({
  WebSocket: function (url: string, options: unknown) {
    return connect(url, options);
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetAllMocks();
});

// This is an unsigned, invalid placeholder. It cannot be used for sign-in.
function fixture(exp: number, account = "example", restricted = false) {
  const claims = {
    exp,
    "https://api.openai.com/auth": {
      chatgpt_account_id: account,
      chatgpt_account_is_fedramp: restricted,
    },
  };
  return "fixture." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".invalid";
}

const now = 1_800_000_000_000;
const future = now / 1000 + 3_600;
const home = "/nonexistent/synthetic-codex-home";
function profile(tokens: string[], methodOfLogin = "chatgpt") {
  vi.stubEnv("CODEX_HOME", home);
  const client = Object.assign(new NodeEvents.EventEmitter(), {
    stdin: new NodeStream.PassThrough(),
    stdout: new NodeStream.PassThrough(),
    kill: vi.fn(),
  });
  launch.mockReturnValue(client);
  const requests: { method: string; params: Record<string, unknown> }[] = [];
  client.stdin.on("data", (chunk) => {
    const request = JSON.parse(chunk.toString());
    requests.push(request);
    const { method, id } = request;
    if (method === "initialized") return;
    const result =
      method === "initialize"
        ? {}
        : method === "account/read"
          ? {
              account: { type: "chatgpt" },
              workspaceRouting: {
                chatgptAccountId: "example",
                accountRoutingOverride: "NO_CONSTRAINT",
              },
            }
          : method === "getAuthStatus"
            ? { authMethod: methodOfLogin, authToken: tokens.shift() }
            : null;
    client.stdout.write(JSON.stringify({ id, result }) + "\n");
  });
  connect.mockImplementation(() => {
    const socket = Object.assign(new EventTarget(), {
      send: (text: string) => {
        const { id } = JSON.parse(text);
        if (id)
          queueMicrotask(() =>
            socket.dispatchEvent(
              new MessageEvent("message", {
                data: JSON.stringify({ id, result: id === 1 ? {} : { data: [] } }),
              }),
            ),
          );
      },
      close: vi.fn(),
    });
    setImmediate(() => socket.dispatchEvent(new Event("open")));
    return socket;
  });
  return { client, requests };
}

describe("Codex account session", () => {
  it("uses the CLI credential store without refreshing a current login", async () => {
    const { client, requests } = profile([fixture(future)]);
    await expect(readCodexCloud(home, now)).resolves.toEqual({ data: [] });
    expect(requests.map((r) => r.method)).toEqual([
      "initialize",
      "initialized",
      "account/read",
      "getAuthStatus",
    ]);
    expect(requests.some((r) => r.params?.refreshToken)).toBe(false);
    expect(connect).toHaveBeenCalledOnce();
    expect(client.kill).toHaveBeenCalledOnce();
  });

  it("requests one managed refresh before opening the only connection", async () => {
    const fresh = fixture(future);
    const { requests } = profile([fixture(1), fresh]);
    await expect(readCodexCloud(home, now)).resolves.toEqual({ data: [] });
    expect(requests.filter((r) => r.params?.refreshToken).map((r) => r.method)).toEqual([
      "account/read",
    ]);
    expect(connect).toHaveBeenCalledOnce();
    expect(connect).toHaveBeenCalledWith(
      "wss://codex-cloud-backend.chatgpt.com/",
      expect.objectContaining({ protocols: expect.arrayContaining(["openai-bearer." + fresh]) }),
    );
  });

  it.each([
    { secondsLeft: 30, refreshes: 1 },
    { secondsLeft: 31, refreshes: 0 },
  ])(
    "uses the activity clock with $secondsLeft seconds left",
    async ({ secondsLeft, refreshes }) => {
      const initial = fixture(now / 1000 + secondsLeft);
      const fresh = fixture(future);
      const { requests } = profile([initial, fresh]);
      await expect(readCodexCloud(home, now)).resolves.toEqual({ data: [] });
      expect(requests.filter((r) => r.params?.refreshToken)).toHaveLength(refreshes);
      expect(connect).toHaveBeenCalledOnce();
      expect(connect).toHaveBeenCalledWith(
        "wss://codex-cloud-backend.chatgpt.com/",
        expect.objectContaining({
          protocols: expect.arrayContaining(["openai-bearer." + (refreshes ? fresh : initial)]),
        }),
      );
    },
  );

  it("closes the reader and never opens a socket if the CLI exits before sign-in status", async () => {
    const { client } = profile([]);
    client.stdin.removeAllListeners("data");
    const result = readCodexCloud(home, now);
    client.emit("exit", 1);
    await expect(result).rejects.toThrow("sign-in");
    expect(client.kill).toHaveBeenCalledOnce();
    expect(connect).not.toHaveBeenCalled();
  });

  it.each([
    { reason: "expired twice", tokens: [fixture(1), fixture(2)] },
    { reason: "account changed", tokens: [fixture(1), fixture(future, "other")] },
    { reason: "restricted account", tokens: [fixture(future, "example", true)] },
    { reason: "non-ChatGPT sign-in", tokens: [fixture(future)], method: "apikey" },
    { reason: "invalid response", tokens: ["private response"] },
  ])("fails closed without leaking CLI output when $reason", async ({ tokens, method }) => {
    const { client, requests } = profile(tokens, method);
    const result = readCodexCloud(home, now);
    await expect(result).rejects.toThrow("sign-in");
    await expect(result).rejects.not.toThrow("private response");
    expect(requests.filter((r) => r.params?.refreshToken).length).toBeLessThanOrEqual(1);
    expect(connect).not.toHaveBeenCalled();
    expect(client.kill).toHaveBeenCalledOnce();
  });
});
