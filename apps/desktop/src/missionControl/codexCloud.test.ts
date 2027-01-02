// @effect-diagnostics nodeBuiltinImport:off -- In-memory stand-ins for the CLI and socket.
import * as NodeEvents from "node:events";
import * as NodeStream from "node:stream";
import { afterAll, afterEach, describe, expect, it, vi } from "vite-plus/test";
import { readCodexCloud } from "./codexCloud.ts";

const { launch, connect } = vi.hoisted(() => ({ launch: vi.fn(), connect: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn: launch, execFile: vi.fn() }));
vi.mock("undici", () => ({
  getGlobalDispatcher: () => offline,
  WebSocket: function (url: string, options: unknown) {
    return connect(url, options);
  },
}));

const { MockAgent, WebSocket: TestWebSocket } =
  await vi.importActual<typeof import("undici")>("undici");
const offline = new MockAgent();
offline.disableNetConnect();
afterAll(() => offline.close());

// Exercise Undici's real handshake failure path using only an in-memory response.
function rejectUpgrade(
  status: number,
  observe?: (socket: InstanceType<typeof TestWebSocket>) => void,
) {
  offline
    .get("https://codex-cloud-backend.chatgpt.com")
    .intercept({ path: "/" })
    .reply(status, "private response");
  connect.mockImplementationOnce((url, options) => {
    const socket = new TestWebSocket(url, { dispatcher: offline, ...options });
    observe?.(socket);
    return socket;
  });
}

afterEach(() => {
  vi.restoreAllMocks();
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
  launch.mockImplementationOnce((_command, _args, { signal }) => {
    signal?.addEventListener("abort", () => client.emit("exit", null, "SIGTERM"), { once: true });
    return client;
  });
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
  const rpcErrors = new Map<string, unknown>();
  connect.mockImplementation(() => {
    const socket = Object.assign(new EventTarget(), {
      send: (text: string) => {
        const { id, method } = JSON.parse(text);
        if (!id) return;
        const error = rpcErrors.get(method);
        rpcErrors.delete(method);
        const data = JSON.stringify(
          error ? { id, error } : { id, result: id === 1 ? {} : { data: [] } },
        );
        queueMicrotask(() => socket.dispatchEvent(new MessageEvent("message", { data })));
      },
      close: vi.fn(),
    });
    setImmediate(() => socket.dispatchEvent(new Event("open")));
    return socket;
  });
  return { client, requests, rpcErrors };
}

function timedProfile(initialMs: number, refreshMs: number) {
  // Node's native AbortSignal.timeout bypasses fake timers.
  let elapsed = 0;
  const deadlines = new Map<AbortController, number>();
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    deadlines.set(controller, elapsed + ms);
    return controller.signal;
  });
  const advance = (ms: number) => {
    elapsed += ms;
    for (const [controller, at] of deadlines) {
      if (elapsed >= at) controller.abort();
    }
  };
  const fresh = fixture(future + 100);
  const { client, requests } = profile([fixture(future), fresh]);
  client.stdin.prependListener("data", (chunk) => {
    const { method, params } = JSON.parse(chunk.toString());
    if (method === "account/read") advance(params.refreshToken ? refreshMs : initialMs);
  });
  return { client, requests, fresh, advance, deadlines };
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

  it("refreshes once when the cloud handshake rejects a current token with HTTP 401", async () => {
    const fresh = fixture(future + 100);
    const { client, requests } = profile([fixture(future), fresh]);
    rejectUpgrade(401);
    await expect(readCodexCloud(home, now)).resolves.toEqual({ data: [] });
    offline.assertNoPendingInterceptors();
    expect(requests.filter((r) => r.params?.refreshToken).map((r) => r.method)).toEqual([
      "account/read",
    ]);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(connect).toHaveBeenLastCalledWith(
      "wss://codex-cloud-backend.chatgpt.com/",
      expect.objectContaining({ protocols: expect.arrayContaining(["openai-bearer." + fresh]) }),
    );
    expect(client.kill).toHaveBeenCalledOnce();
  });

  it.each([
    { initialMs: 2_000, refreshMs: 0 },
    { initialMs: 0, refreshMs: 2_000 },
  ])(
    "retries a late 401 after $initialMs ms of setup and $refreshMs ms of refresh",
    async ({ initialMs, refreshMs }) => {
      const { client, requests, fresh, advance, deadlines } = timedProfile(initialMs, refreshMs);
      rejectUpgrade(401, (socket) => {
        socket.addEventListener("error", () => advance(11_000), { once: true });
      });
      await expect(readCodexCloud(home, now)).resolves.toEqual({ data: [] });
      expect(requests.filter((r) => r.params?.refreshToken)).toHaveLength(1);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(connect.mock.calls[1]?.[1].protocols).toContain("openai-bearer." + fresh);
      expect(client.kill).toHaveBeenCalledOnce();
      for (const { signal } of deadlines.keys()) {
        expect(NodeEvents.EventEmitter.getEventListeners(signal, "abort")).toHaveLength(0);
      }
      offline.assertNoPendingInterceptors();
    },
  );

  it.each([false, true])("bounds a stalled CLI read (refresh: %s)", async (refresh) => {
    const { client, requests } = timedProfile(refresh ? 0 : 12_000, refresh ? 12_000 : 0);
    if (refresh) rejectUpgrade(401);
    await expect(readCodexCloud(home, now)).rejects.toThrow("sign-in");
    expect(requests.filter((r) => r.params?.refreshToken)).toHaveLength(refresh ? 1 : 0);
    expect(connect).toHaveBeenCalledTimes(refresh ? 1 : 0);
    expect(client.kill).toHaveBeenCalledOnce();
    offline.assertNoPendingInterceptors();
  });

  it.each([true, false])(
    "isolates overlapping 401 and 503 responses (401 first: %s)",
    async (firstUnauthorized) => {
      const firstFresh = fixture(future + 10);
      const secondFresh = fixture(future + 30);
      const firstProfile = profile([fixture(future), firstFresh]);
      const secondProfile = profile([fixture(future + 20), secondFresh]);
      const sockets: InstanceType<typeof TestWebSocket>[] = [];
      let overlapping = false;
      for (const status of firstUnauthorized ? [401, 503] : [503, 401]) {
        rejectUpgrade(status, (socket) => {
          if (sockets[0]) overlapping = sockets[0].readyState === TestWebSocket.CONNECTING;
          sockets.push(socket);
        });
      }
      const first = readCodexCloud(home, now);
      const second = readCodexCloud(home, now);
      const results = await Promise.allSettled([first, second]);
      expect(overlapping).toBe(true);
      expect(results[firstUnauthorized ? 0 : 1]).toMatchObject({
        status: "fulfilled",
        value: { data: [] },
      });
      expect(results[firstUnauthorized ? 1 : 0]?.status).toBe("rejected");
      const [retry, noRetry] = firstUnauthorized
        ? [firstProfile, secondProfile]
        : [secondProfile, firstProfile];
      expect(retry.requests.filter((r) => r.params?.refreshToken)).toHaveLength(1);
      expect(noRetry.requests.some((r) => r.params?.refreshToken)).toBe(false);
      expect(connect).toHaveBeenCalledTimes(3);
      expect(connect.mock.calls[2]?.[1].protocols).toContain(
        "openai-bearer." + (firstUnauthorized ? firstFresh : secondFresh),
      );
      expect(connect.mock.calls[0]?.[1].dispatcher).not.toBe(connect.mock.calls[1]?.[1].dispatcher);
      expect(firstProfile.client.kill).toHaveBeenCalledOnce();
      expect(secondProfile.client.kill).toHaveBeenCalledOnce();
      offline.assertNoPendingInterceptors();
    },
  );

  it.each([403, 429, 503])("does not refresh on HTTP %i", async (status) => {
    const { requests } = profile([fixture(future)]);
    rejectUpgrade(status);
    await expect(readCodexCloud(home, now)).rejects.toThrow("Codex sign-in");
    offline.assertNoPendingInterceptors();
    expect(requests.some((r) => r.params?.refreshToken)).toBe(false);
    expect(connect).toHaveBeenCalledOnce();
  });

  it.each([
    { method: "initialize", error: { code: 401 } },
    { method: "thread/list", error: { code: -32000, data: { codexErrorInfo: "unauthorized" } } },
  ])(
    "refreshes only once for an explicit $method authentication rejection",
    async ({ method, error }) => {
      const { requests, rpcErrors } = profile([fixture(future), fixture(future + 1)]);
      rpcErrors.set(method, error);
      await expect(readCodexCloud(home, now)).resolves.toEqual({ data: [] });
      expect(requests.filter((r) => r.params?.refreshToken)).toHaveLength(1);
      expect(connect).toHaveBeenCalledTimes(2);
      expect(connect.mock.results[0]?.value.close).toHaveBeenCalledOnce();
    },
  );

  it("never interprets free-form error text as an authentication failure", async () => {
    const { requests, rpcErrors } = profile([fixture(future)]);
    rpcErrors.set("thread/list", { code: -32603, message: "401 unauthorized" });
    await expect(readCodexCloud(home, now)).rejects.toThrow("Codex sign-in");
    expect(requests.some((r) => r.params?.refreshToken)).toBe(false);
    expect(connect).toHaveBeenCalledOnce();
  });

  it.each([
    { reason: "expired before connecting", initial: fixture(1), replacement: fixture(future) },
    { reason: "same token", initial: fixture(future), replacement: fixture(future) },
    {
      reason: "different account",
      initial: fixture(future),
      replacement: fixture(future + 100, "other"),
    },
    { reason: "expired replacement", initial: fixture(future), replacement: fixture(1) },
  ])("never sends another token after a 401 with $reason", async ({ initial, replacement }) => {
    const { requests } = profile([initial, replacement]);
    rejectUpgrade(401);
    await expect(readCodexCloud(home, now)).rejects.toThrow("sign-in");
    expect(requests.filter((r) => r.params?.refreshToken)).toHaveLength(1);
    expect(connect).toHaveBeenCalledOnce();
  });

  it("stops after the second 401, removes listeners and never logs either token", async () => {
    const logs = (["debug", "info", "log", "warn", "error"] as const).map((name) =>
      vi.spyOn(console, name).mockImplementation(() => {}),
    );
    const first = fixture(future);
    const second = fixture(future + 1);
    const { client, requests } = profile([first, second]);
    const dispatch = offline.dispatch;
    rejectUpgrade(401);
    rejectUpgrade(401);
    const result = readCodexCloud(home, now);
    await expect(result).rejects.toThrow("sign-in");
    await expect(result).rejects.not.toThrow("private response");
    expect(requests.filter((r) => r.params?.refreshToken)).toHaveLength(1);
    expect(connect).toHaveBeenCalledTimes(2);
    expect(client.kill).toHaveBeenCalledOnce();
    offline.assertNoPendingInterceptors();
    expect(offline.dispatch).toBe(dispatch);
    for (const attempt of connect.mock.results) {
      const socket = attempt.value;
      expect(socket.readyState).toBe(TestWebSocket.CLOSED);
      for (const type of ["open", "message", "error", "close"]) {
        expect(NodeEvents.EventEmitter.getEventListeners(socket, type)).toHaveLength(0);
      }
    }
    for (const token of [first, second]) {
      await expect(result).rejects.not.toThrow(token);
      expect(JSON.stringify(logs.map((spy) => spy.mock.calls))).not.toContain(token);
    }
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
