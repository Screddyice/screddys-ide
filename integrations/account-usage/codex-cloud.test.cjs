const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const vm = require("node:vm");

// Exercise the listener's actual reducer in isolation, without authentication or a socket.
const source = fs.readFileSync(require("node:path").join(__dirname, "codex-cloud.cjs"), "utf8");
function fixture() {
  const state = { start: 0, threads: {}, months: {} };
  const t = { id: "thread", createdAt: 1800000000 };
  const env = {
    state,
    watching: new Map([["thread", t]]),
    hash: (x) => x,
    day: () => "2027-01-15",
    publish: () => {},
    Date,
    Number,
  };
  vm.runInNewContext(
    source.slice(source.indexOf("function observe("), source.indexOf("if (!auth.accountId")),
    env,
  );
  const observe = (turnId, total, last) =>
    env.observe({
      threadId: "thread",
      turnId,
      tokenUsage: {
        total: { totalTokens: total, inputTokens: total / 2, outputTokens: total / 2 },
        last: { totalTokens: last, inputTokens: last / 2, outputTokens: last / 2 },
      },
    });
  return { state, observe, listRecentCloudThreads: env.listRecentCloudThreads };
}

test("a new counter generation after a restart is counted once, not suppressed", () => {
  const { state, observe } = fixture();
  observe("first", 100, 100);
  observe("next", 20, 20);
  observe("next", 20, 20);
  observe("first", 100, 100);
  assert.equal(state.months["2027-01"].value, 120);
});

test("cloud discovery follows cursors beyond the first page", async () => {
  const { listRecentCloudThreads } = fixture();
  const calls = [];
  const req = async (method, params) => {
    assert.equal(method, "thread/list");
    calls.push(params.cursor);
    return params.cursor
      ? { data: [{ id: "second", updatedAt: 999 }], nextCursor: null }
      : { data: [{ id: "first", updatedAt: 999 }], nextCursor: "next" };
  };
  const result = await listRecentCloudThreads(req, 1000);
  assert.deepEqual(
    Array.from(result, (t) => t.id),
    ["first", "second"],
  );
  assert.deepEqual(calls, [undefined, "next"]);
});
