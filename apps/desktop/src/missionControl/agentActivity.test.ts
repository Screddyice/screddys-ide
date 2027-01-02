import { describe, expect, it } from "vite-plus/test";

import {
  codexCloudFeed,
  personalCloudFeeds,
  providerStatus,
  turnLogStatus,
  workstreamStatus,
} from "./agentActivity.ts";
import { listCloudThreads } from "./codexCloud.ts";

describe("Mission Control agent statuses", () => {
  it("preserves reported run states and leaves unknown states as recent", () => {
    expect(providerStatus("RUNNING")).toBe("running");
    // Claude Code reports a session mid-turn as busy.
    expect(providerStatus("busy")).toBe("running");
    expect(providerStatus("WAITING_FOR_BACKGROUND_WORK")).toBe("queued");
    expect(providerStatus("permission")).toBe("needs-input");
    expect(providerStatus("READY")).toBe("completed");
    expect(providerStatus("error")).toBe("failed");
    expect(providerStatus("cancelled")).toBe("stopped");
    expect(providerStatus("idle")).toBe("recent");
  });

  it("shows a pending workstream as running only with a current claim", () => {
    const now = Date.parse("2026-11-17T07:30:00Z");
    expect(workstreamStatus("pending", "2026-11-17T07:20:00Z", now)).toBe("running");
    expect(workstreamStatus("pending", "2026-11-17T07:00:00Z", now)).toBe("queued");
    expect(workstreamStatus("pending", null, now)).toBe("queued");
    expect(workstreamStatus("pending", "2026-11-17T08:00:00Z", now)).toBe("queued");
    expect(workstreamStatus("ok", "2026-11-17T07:20:00Z", now)).toBe("completed");
  });
});

describe("outside agent live state", () => {
  const now = Date.parse("2026-11-24T05:40:00Z");
  const fresh = now - 30_000;
  const codex = (...types: string[]) =>
    types
      .map((type) => JSON.stringify({ type: "event_msg", payload: { type } }))
      .concat(JSON.stringify({ type: "response_item", payload: { type: "message" } }))
      .join("\n");
  const grok = (...events: Array<string | { phase: string }>) =>
    events
      .map((event) =>
        JSON.stringify(
          typeof event === "string" ? { type: event } : { type: "phase_changed", ...event },
        ),
      )
      .join("\n");

  it("reports a Codex session with an unfinished turn as running", () => {
    const open = codex("task_started", "task_complete", "task_started");
    expect(turnLogStatus({ kind: "codex", log: open, lastWriteMs: fresh, now })).toBe("running");
    for (const end of ["task_complete", "turn_aborted"]) {
      const closed = codex("task_started", end);
      expect(turnLogStatus({ kind: "codex", log: closed, lastWriteMs: fresh, now })).toBe("recent");
    }
  });

  it("does not trust a turn marker quoted inside a message", () => {
    const quoted = JSON.stringify({
      type: "response_item",
      payload: { type: "message", text: '{"type":"event_msg","payload":{"type":"task_started"}}' },
    });
    // No marker in this slice: the reader widens the tail, then falls back to recent.
    expect(turnLogStatus({ kind: "codex", log: quoted, lastWriteMs: fresh, now })).toBeNull();
  });

  it("stops calling a session running once its log has gone quiet", () => {
    const open = codex("task_started");
    const stale = now - 11 * 60_000;
    expect(turnLogStatus({ kind: "codex", log: open, lastWriteMs: stale, now })).toBe("recent");
  });

  it("reads Grok Build turns and its permission prompt", () => {
    const status = (log: string) => turnLogStatus({ kind: "grok", log, lastWriteMs: fresh, now });
    expect(status(grok("turn_started", { phase: "streaming_reasoning" }))).toBe("running");
    expect(status(grok("turn_started", { phase: "permission_prompt" }))).toBe("needs-input");
    expect(status(grok("turn_started", { phase: "tool_execution" }, "turn_ended"))).toBe("recent");
    expect(status(grok("mcp_server_connected"))).toBeNull();
  });
});

describe("Codex Cloud account activity", () => {
  const thread = {
    id: "019cc778-1678-7001-8765-987654321abc",
    environments: [{ environmentId: "ccaren_123" }],
    name: "Check the build",
    preview: "private prompt",
    updatedAt: 1_800_000_000,
    model: "codex",
    status: { type: "active", activeFlags: [] },
  };

  it("shows only hosted sessions, without copying prompts or treating idle as running", () => {
    const local = { environmentId: "local" };
    const feed = codexCloudFeed({
      data: [
        thread,
        { ...thread, id: "local", environments: [local] },
        { ...thread, id: "mixed", environments: [...thread.environments, local] },
        { ...thread, id: "unknown", environments: null },
        { ...thread, id: "idle", name: null, status: { type: "idle" } },
      ],
      nextCursor: "more",
    });
    expect(feed.rows).toMatchObject([
      {
        id: "codex-cloud:" + thread.id,
        title: thread.name,
        status: "running",
        updatedAt: "2027-01-15T08:00:00.000Z",
        source: "Codex Cloud",
        provider: "openai",
      },
      { id: "codex-cloud:idle", status: "recent" },
    ]);
    expect(JSON.stringify(feed)).not.toContain(thread.preview);
    expect(feed.partial).toBe(true);
  });

  it("reports a full recent window only when it has 20 hosted sessions or reached the end", () => {
    const data = Array.from({ length: 21 }, (_, index) => ({ ...thread, id: String(index) }));
    const feed = codexCloudFeed({ data, nextCursor: "more" });
    expect(feed.partial).toBe(false);
    expect(feed.rows).toHaveLength(20);
    expect(feed.rows.at(-1)?.id).toEqual("codex-cloud:19");
    expect(codexCloudFeed({ data: [thread], nextCursor: "more" }).partial).toBe(true);
    expect(codexCloudFeed({ data: [thread], nextCursor: null }).partial).toBe(false);
  });

  it("distinguishes blocked turns, errors and empty or unreadable results", () => {
    for (const flag of ["waitingOnApproval", "waitingOnUserInput"]) {
      const status = { type: "active", activeFlags: [flag] };
      expect(codexCloudFeed({ data: [{ ...thread, status }] }).rows[0]?.status).toBe("needs-input");
    }
    expect(
      codexCloudFeed({ data: [{ ...thread, status: { type: "systemError" } }] }).rows[0]?.status,
    ).toBe("failed");
    expect(codexCloudFeed({ data: [] }).rows).toEqual([]);
    expect(() => codexCloudFeed({})).toThrow();
    expect(() => codexCloudFeed({ data: [{}] })).toThrow();
  });
});

describe("Codex Cloud list protocol", () => {
  function connection() {
    const sent: string[] = [];
    const requests: unknown[] = [];
    let closed = false;
    const socket = Object.assign(new EventTarget(), {
      send: (body: unknown) => {
        const request = JSON.parse(String(body));
        requests.push(request);
        sent.push(request.method);
      },
      close: () => {
        closed = true;
      },
    });
    const receive = (reply: unknown) =>
      socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(reply) }));
    return { socket, sent, requests, receive, closed: () => closed };
  }

  it("lists once after initialization, ignores notifications and never resumes a thread", async () => {
    const { socket, sent, receive, closed } = connection();
    const result = listCloudThreads(socket);
    socket.dispatchEvent(new Event("open"));
    receive({ method: "thread/started", params: {} });
    receive({ id: 2, result: { data: ["unsolicited"] } });
    receive({ id: 1, result: {} });
    receive({ id: 1, result: {} });
    receive({ id: 2, result: { data: [] } });
    await expect(result).resolves.toEqual({ data: [] });
    expect(sent).toEqual(["initialize", "initialized", "thread/list"]);
    expect(closed()).toBe(true);
  });

  it("checks missing environments without resuming, reading turns or trusting mismatched IDs", async () => {
    const { socket, receive, requests, sent } = connection();
    const result = listCloudThreads(socket);
    socket.dispatchEvent(new Event("open"));
    receive({ id: 1, result: {} });
    const hosted = [{ environmentId: "ccaren_test" }];
    receive({
      id: 2,
      result: {
        data: [
          { id: "first", environments: null, name: "Listed title" },
          { id: "second", environments: null },
          { id: "third", environments: null },
          { id: "mac", environments: [{ environmentId: "local" }] },
          { id: "none", environments: [] },
        ],
      },
    });
    receive({ id: 5, error: { message: "private response" } });
    receive({ id: 4, result: { thread: { id: "other", environments: hosted } } });
    receive({
      id: 3,
      result: { thread: { id: "first", environments: hosted, name: "private detail" } },
    });
    const feed = codexCloudFeed(await result);
    expect(sent.slice(3)).toEqual(["thread/read", "thread/read", "thread/read"]);
    expect(requests.slice(3)).toEqual(
      ["first", "second", "third"].map((threadId, index) => ({
        id: 3 + index,
        method: "thread/read",
        params: { threadId, includeTurns: false },
      })),
    );
    expect(feed.rows).toMatchObject([{ id: "codex-cloud:first", title: "Listed title" }]);
    expect(feed.partial).toBe(true);
    expect(JSON.stringify(feed)).not.toContain("private");
  });

  it("keeps partial coverage when every valid thread is unloaded", () => {
    expect(codexCloudFeed({ data: [{ id: "unloaded", environments: null }] })).toMatchObject({
      rows: [],
      partial: true,
    });
  });

  it("keeps confirmed rows if a metadata read times out", async () => {
    const { socket, receive, closed } = connection();
    const deadline = new AbortController();
    const result = listCloudThreads(socket, deadline.signal);
    socket.dispatchEvent(new Event("open"));
    receive({ id: 1, result: {} });
    receive({
      id: 2,
      result: {
        data: [
          { id: "known", environments: [{ environmentId: "ccaren_test" }] },
          { id: "unloaded", environments: null },
        ],
      },
    });
    deadline.abort();
    const feed = codexCloudFeed(await result);
    expect(feed.rows).toMatchObject([{ id: "codex-cloud:known" }]);
    expect(feed.partial).toBe(true);
    expect(closed()).toBe(true);
  });

  it("closes on timeout and keeps raw server errors out of the panel", async () => {
    const stalled = connection();
    const deadline = new AbortController();
    const waiting = listCloudThreads(stalled.socket, deadline.signal);
    deadline.abort();
    await expect(waiting).rejects.toThrow("timed out");
    expect(stalled.closed()).toBe(true);

    const denied = connection();
    const read = listCloudThreads(denied.socket);
    denied.socket.dispatchEvent(new Event("open"));
    denied.receive({ id: 1, error: { message: "private response" } });
    await expect(read).rejects.toThrow("Codex sign-in");
    await expect(read).rejects.not.toThrow("private response");
    expect(denied.closed()).toBe(true);
  });
});

describe("personal cloud activity", () => {
  const base = {
    bcId: "bc-00000000-0000-0000-0000-000000000001",
    name: "Check the release",
    updatedAtMs: 1_800_000_000_000,
    status: "FINISHED",
    source: "CLI",
    modelName: "test-model",
    repoUrl: "https://example.org/private",
    prompt: "private prompt",
  };
  const bot = {
    ...base,
    bcId: "bc-00000000-0000-0000-0000-000000000002",
    source: "GROK_BOT",
    status: "RUNNING",
  };
  const lines = (...runs: unknown[]) => runs.map((run) => JSON.stringify(run)).join("\n");

  it("separates bot-launched runs from other Cursor agents by source and links each run once", () => {
    const feeds = personalCloudFeeds(
      lines(base, bot, { ...bot, updatedAtMs: 1_700_000_000_000, status: "FINISHED" }),
    );
    expect(feeds.grok.rows).toMatchObject([
      {
        provider: "grok",
        source: "Hosted Grok Bots",
        status: "running",
        title: bot.name,
        updatedAt: "2027-01-15T08:00:00.000Z",
        url: "https://cursor.com/agents/" + bot.bcId,
      },
    ]);
    expect(feeds.cursor.rows).toMatchObject([
      {
        provider: "cursor",
        source: "Cursor Cloud",
        status: "completed",
        detail: "test-model",
        url: "https://cursor.com/agents/" + base.bcId,
      },
    ]);
    expect(JSON.stringify(feeds)).not.toContain("private");
  });

  it("keeps stopped and errored runs distinct and rejects unsafe IDs and malformed lists", () => {
    const feeds = personalCloudFeeds(
      lines(
        { ...base, source: "GLASS", status: "ERROR" },
        { ...bot, isKilled: true },
        { ...base, bcId: "../unexpected" },
      ),
    );
    expect(feeds.grok.rows.map((row) => row.status)).toEqual(["stopped"]);
    expect(feeds.cursor.rows.map((row) => row.status)).toEqual(["failed"]);
    expect(feeds.cursor.partial).toBe(true);
    expect(() => personalCloudFeeds("not json")).toThrow();
    expect(() => personalCloudFeeds('{"unexpected":true}')).toThrow();
    expect(personalCloudFeeds("").grok.rows).toEqual([]);
  });

  it("keeps current runs visible among older results and omits archived agents", () => {
    const older = Array.from({ length: 25 }, (_, i) => ({
      ...base,
      bcId: base.bcId.slice(0, -2) + String(i).padStart(2, "0"),
    }));
    const running = {
      ...base,
      bcId: base.bcId.slice(0, -2) + "99",
      updatedAtMs: 1_700_000_000_000,
      status: "RUNNING",
    };
    const feeds = personalCloudFeeds(
      lines(...older, running, { ...bot, bcId: bot.bcId.slice(0, -2) + "55", isArchived: true }),
    );
    expect(feeds.cursor.rows).toHaveLength(20);
    expect(feeds.cursor.rows[0]?.status).toBe("running");
    expect(feeds.grok.rows).toHaveLength(0);
  });
});
