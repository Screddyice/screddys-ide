import { describe, expect, it } from "vite-plus/test";
import { createCloudBridge, privateUpdates, pairingOwner } from "./cloud.mjs";

const privateMessage = (text: string, id = 12, user = 42, chat = user, type = "private") => ({
  update_id: id,
  message: { text, from: { id: user, is_bot: false }, chat: { id: chat, type } },
});
const sample = {
  threadId: "src:abc",
  projectId: "p",
  title: "Polish settings",
  status: "completed",
  latestRunId: "one",
};
const setup = async () => {
  const saved = { offset: 0, owner: 42, seen: null };
  let list = [sample];
  const sent: string[] = [];
  const runs: string[][] = [];
  const run = async (args: string[], body?: string) => {
    runs.push([...args, ...(body ? [body] : [])]);
    if (args[0] === "list") return list;
    if (args[0] === "show")
      return {
        thread: list[0],
        messages: [
          { role: "user", runId: "two", text: "private prompt" },
          { role: "assistant", runId: "one", text: "previous answer" },
          { role: "assistant", runId: "two", text: "current answer" },
        ],
      };
    return { threadId: "src:abc", runId: "two" };
  };
  const connect = () =>
    createCloudBridge({
      state: saved,
      project: "p",
      run,
      save: () => {},
      send: async (text: string) => sent.push(text),
    });
  return {
    bridge: connect(),
    connect,
    saved,
    runs,
    sent,
    set: (next: typeof list) => {
      list = next;
    },
  };
};

describe("only private Telegram conversations", () => {
  it("requires the exact fresh pairing link in a direct chat", () => {
    const incoming = privateMessage("/start match");
    expect(pairingOwner([incoming], "match", 12)).toBe(42);
    expect(pairingOwner([incoming], "mismatch", 12)).toBeUndefined();
    expect(pairingOwner([incoming], "match", 13)).toBeUndefined();
    expect(
      pairingOwner([privateMessage("/start match", 12, 42, -12, "group")], "match", 12),
    ).toBeUndefined();
    expect(
      pairingOwner([incoming, privateMessage("/start match", 13, 77)], "match", 12),
    ).toBeUndefined();
  });
  it("discards groups, bots and mismatched chat IDs even with a familiar sender", () => {
    const group = privateMessage("/threads", 7, 42, -100, "supergroup");
    const bot = privateMessage("bot", 8);
    bot.message.from.is_bot = true;
    const batch = privateUpdates([
      group,
      bot,
      privateMessage("wrong chat", 9, 42, 99),
      privateMessage("hello", 10),
    ]);
    expect(batch.messages.map((m) => m.text)).toEqual(["hello"]);
    expect(batch.nextOffset).toBe(11);
  });
});
describe("SRC messaging", () => {
  it("ignores a stranger and claims a command once before submitting it", async () => {
    const t = await setup();
    await t.bridge.update(privateMessage("/new no", 1, 75));
    expect(t.runs).toEqual([]);
    expect(t.sent).toEqual([]);
    await t.bridge.update(privateMessage("/new hello", 2));
    await t.connect().update(privateMessage("/new hello", 2));
    expect(t.runs.filter((a) => a[0] === "start")).toEqual([["start", "p", "-", "hello"]]);
  });
  it("only notifies on a new event in the bound project and suppresses stale history after restart", async () => {
    const t = await setup();
    await t.bridge.scan();
    expect(t.sent).toEqual([]);
    t.set([
      { ...sample, latestRunId: "two" },
      { ...sample, threadId: "foreign", projectId: "q", latestRunId: "two" },
    ]);
    await t.bridge.scan();
    await t.connect().scan();
    expect(t.sent).toHaveLength(1);
    expect(t.sent[0]).toContain("current answer");
    expect(t.sent[0]).not.toMatch(/previous answer|private prompt/);
    expect(t.runs.every((a) => !a.includes("foreign"))).toBe(true);
  });
  it("uses the selected thread across restart and refuses a stale or ambiguous destination", async () => {
    const t = await setup();
    await t.bridge.update(privateMessage("/threads", 3));
    await t.bridge.update(privateMessage("/use 1", 4));
    await t.connect().update(privateMessage("please continue", 5));
    t.set([{ ...sample, threadId: "other" }]);
    await t.bridge.update(privateMessage("oops", 6));
    expect(t.runs.filter((a) => a[0] === "send")).toEqual([
      ["send", "src:abc", "-", "please continue"],
    ]);
  });
  it("sends a pending notice but never interprets an approval by chat", async () => {
    const t = await setup();
    await t.bridge.scan();
    t.set([{ ...sample, status: "waiting" }]);
    await t.bridge.scan();
    await t.bridge.update(privateMessage("/approve", 4));
    expect(t.runs.every((a) => a[0] === "list")).toBe(true);
    expect(t.sent[0]).toMatch(/waiting/i);
  });
  it("routes replies by the original Telegram message, even after a new selection", async () => {
    const t = await setup();
    await t.bridge.scan();
    t.set([
      { ...sample, latestRunId: "two" },
      { ...sample, threadId: "other", status: "running" },
    ]);
    await t.bridge.scan();
    await t.bridge.update(privateMessage("/threads", 1));
    await t.bridge.update(privateMessage("/use 2", 2));
    const incoming = privateMessage("continue", 3);
    await t.connect().update({
      ...incoming,
      message: { ...incoming.message, reply_to_message: { message_id: 1 } },
    });
    expect(t.runs.at(-1)).toEqual(["send", "src:abc", "-", "continue"]);
  });
  it("does not turn an internal-looking user request into a silent cloud thread", async () => {
    const t = await setup();
    await t.bridge.scan();
    await t.bridge.update(privateMessage("/new run smoke tests", 1));
    t.set([{ ...sample, title: "run smoke tests", latestRunId: "two" }]);
    await t.bridge.scan();
    expect(t.sent.at(-1)).toContain("current answer");
  });
  it("does not leak prompt titles or credentials from cloud answers", async () => {
    const t = await setup();
    await t.bridge.scan();
    t.set([
      {
        ...sample,
        title: "Screddy handoff from Sol. Confidential old conversation",
        latestRunId: "two",
      },
    ]);
    await t.bridge.scan();
    expect(t.sent[0]).not.toContain("Confidential old conversation");
  });
});
