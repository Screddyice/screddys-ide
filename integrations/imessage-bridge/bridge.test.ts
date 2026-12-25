import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bridgeIo,
  bridgeState,
  flushHeldTexts,
  handle,
  startAutopilot,
  withRevision,
} from "./bridge.mjs";
import { SHORT_TEXT_RULE, loadConfig, sentMessageLog } from "./core.mjs";
import { openLedger } from "./ledger.mjs";
import { heldTexts } from "./guard.mjs";

const realIo = { ...bridgeIo };
afterEach(() => Object.assign(bridgeIo, realIo));

const providers = [
  {
    providerInstanceId: "grok",
    driverKind: "grok",
    displayName: "Grok",
    models: [{ id: "grok-4" }],
    constraints: [],
  },
  {
    providerInstanceId: "claudeAgent",
    driverKind: "claudeAgent",
    displayName: "Claude",
    models: [
      { id: "claude-sonnet-4-5", label: "Claude Sonnet 4.5" },
      { id: "claude-opus-4-1", label: "Claude Opus 4.1" },
    ],
    constraints: [],
  },
];

const chat = "any;-;+15555550123";

/** A bridge wired to a fake t3 CLI and a fake BlueBubbles; nothing leaves the process. */
function setup({
  threads,
  sendFails,
  failProviders = [],
  extraProviders = [],
}: {
  threads: object[];
  sendFails?: string;
  failProviders?: string[];
  extraProviders?: object[];
}) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "imessage-bridge-test-"));
  const config = loadConfig(
    {
      blueBubblesUrl: "http://127.0.0.1:1234",
      blueBubblesPasswordFile: "/fixture/pw",
      webhookToken: "a".repeat(32),
      allowedSenders: ["+15555550123"],
      defaultProject: "/fixture/projects/app",
      baseDir: dir,
      operator: true,
    },
    "/fixture",
  );
  const calls: Array<{ args: string[]; stdin?: string }> = [];
  const texts: string[] = [];
  const json = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: "" });
  bridgeIo.runT3 = async (_config: unknown, args: string[], stdin?: string) => {
    calls.push({ args, stdin });
    const [, verb] = args;
    if (verb === "models") return json([...providers, ...extraProviders]);
    if (verb === "list") return json(threads);
    if (verb === "configure" || verb === "start") {
      const provider = args[args.indexOf("--provider") + 1];
      if (failProviders.includes(provider)) {
        return { code: 1, stdout: "", stderr: `Provider ${provider} is unavailable\n` };
      }
    }
    if (verb === "configure") return json({ ok: true });
    if (verb === "send" && sendFails && args[2] === "op-grok") {
      return { code: 1, stdout: "", stderr: `${sendFails}\n` };
    }
    if (verb === "send") {
      return json({ threadId: args[2], runId: "run-send", status: "completed", reply: "Hi." });
    }
    if (verb === "start")
      return json({
        threadId: "op-new",
        projectId: "p",
        runId: "run-start",
        status: "completed",
        reply: "Finished.",
      });
    throw new Error(`unexpected t3 call: ${args.join(" ")}`);
  };
  bridgeIo.sendText = async (
    _config: unknown,
    _password: unknown,
    _chat: unknown,
    text: string,
  ) => {
    texts.push(text);
  };
  const state = bridgeState(NodePath.join(dir, "state.json"));
  const context = {
    config,
    password: "pw",
    threads: state,
    outbound: sentMessageLog(),
    brief: "You are Shawn's texting assistant.",
    bridgeRuns: new Set(),
  };
  const text = (message: string) =>
    handle(context, { guid: message, text: message, sender: "+15555550123", chatGuid: chat });
  return { calls, texts, state, text, context, statePath: NodePath.join(dir, "state.json") };
}

const grokChat = {
  threadId: "op-grok",
  title: "Texting assistant",
  status: "completed",
  providerInstanceId: "grok",
  model: "grok-4",
};

describe("model switching over iMessage", () => {
  it("moves the chat to a new Claude thread and carries the conversation over", async () => {
    const bridge = setup({ threads: [grokChat] });
    bridge.state.set(chat, "op-grok");
    bridge.state.setConversation(chat, {
      summary: "",
      turns: [
        { role: "user", text: "Can you check the login page PR?" },
        { role: "assistant", text: "It's green and ready to merge." },
      ],
    });

    await bridge.text("Use Claude");

    const start = bridge.calls.find((call) => call.args[1] === "start");
    expect(start?.args).toEqual(
      expect.arrayContaining([
        "--title",
        "Texting assistant",
        "--provider",
        "claudeAgent",
        "--model",
        "claude-sonnet-4-5",
      ]),
    );
    expect(start?.args).not.toContain("--wait");
    expect(start?.stdin).toContain("You are Shawn's texting assistant.");
    expect(start?.stdin).toContain("from Grok 4 to you (Claude Sonnet 4.5)");
    expect(start?.stdin).toContain("Can you check the login page PR?");
    expect(bridge.texts).toEqual([
      "Switched to Claude Sonnet 4.5. I carried over what we were talking about.",
    ]);
    expect(bridge.state.get(chat)).toBe("op-new");
    expect(bridge.state.model(chat)).toEqual({
      provider: "claudeAgent",
      model: "claude-sonnet-4-5",
    });
    // Durable: both the old and the new thread stay registered as private operator chat.
    const saved = JSON.parse(NodeFS.readFileSync(bridge.statePath, "utf8"));
    expect(saved.operatorThreads.map((entry: { threadId: string }) => entry.threadId)).toEqual([
      "op-new",
    ]);
    expect(bridge.state.operatorIds()).toEqual(expect.arrayContaining(["op-new"]));
    expect(saved.conversations[chat].turns.at(-1).text).toBe(bridge.texts[0]);
  });

  it("switches models in place on the same provider", async () => {
    const bridge = setup({
      threads: [{ ...grokChat, providerInstanceId: "claudeAgent", model: "claude-sonnet-4-5" }],
    });
    bridge.state.set(chat, "op-grok");

    await bridge.text("use opus");

    const configure = bridge.calls.find((call) => call.args[1] === "configure");
    expect(configure?.args.slice(0, 7)).toEqual([
      "thread",
      "configure",
      "op-grok",
      "--provider",
      "claudeAgent",
      "--model",
      "claude-opus-4-1",
    ]);
    expect(bridge.calls.some((call) => call.args[1] === "start")).toBe(false);
    expect(bridge.texts).toEqual(["Switched to Claude Opus 4.1."]);
    expect(bridge.state.get(chat)).toBe("op-grok");
  });

  it("answers 'models' with the live list and 'use' with a near miss", async () => {
    const bridge = setup({ threads: [grokChat] });
    bridge.state.set(chat, "op-grok");
    await bridge.text("models");
    await bridge.text("use clade opsu");
    expect(bridge.texts).toEqual([
      "You're on Grok 4.\n\nGrok: grok-4 (current)\nClaude: Claude Sonnet 4.5, Claude Opus 4.1\n\nText use and a name to switch, like use claude.",
      "I couldn't find that model. Did you mean Claude Opus 4.1?",
    ]);
  });

  it("switches off a Grok sign-in failure without asking", async () => {
    const bridge = setup({
      threads: [grokChat],
      sendFails:
        "session/load failed: Authentication required (req 0b6f3c2e-1d2a-4f5b-9c8d-7e6f5a4b3c2d)",
    });
    bridge.state.set(chat, "op-grok");

    await bridge.text("what's on my plate today?");
    expect(bridge.texts).toEqual([
      "Grok needs you to sign in again in Screddy. So I switched to Claude Sonnet 4.5.",
      "Hi.",
    ]);
    expect(bridge.state.get(chat)).toBe("op-new");
    expect(bridge.texts.join(" ")).not.toMatch(/want me to switch/i);
  });

  it("switches to another available model instead of sending the dead thread", async () => {
    const bridge = setup({ threads: [grokChat] });
    bridge.state.set(chat, "op-grok");

    await bridge.text("switch it to another model that is available");

    expect(bridge.calls.some((call) => call.args[1] === "send")).toBe(false);
    expect(bridge.calls.find((call) => call.args[1] === "start")?.args).toEqual(
      expect.arrayContaining(["--provider", "claudeAgent", "--model", "claude-sonnet-4-5"]),
    );
    expect(bridge.texts.at(-1)).toMatch(/Switched to Claude Sonnet 4\.5/);
    expect(bridge.state.get(chat)).toBe("op-new");
  });

  it("says every model is unavailable, and does not walk again on the next switch", async () => {
    const bridge = setup({ threads: [grokChat], failProviders: ["claudeAgent"] });
    bridge.state.set(chat, "op-grok");

    await bridge.text("switch to another available model");
    expect(bridge.texts.at(-1)).toMatch(/none of them are available/);
    const starts = bridge.calls.filter((call) => call.args[1] === "start").length;

    await bridge.text("switch");
    expect(bridge.calls.filter((call) => call.args[1] === "start").length).toBe(starts);
    expect(bridge.calls.some((call) => call.args[1] === "send" && call.args[2] === "op-grok")).toBe(
      true,
    );
  });

  it("tells an existing thread that go-get-it is approval to read this Mac", async () => {
    const bridge = setup({ threads: [grokChat] });
    bridge.state.set(chat, "op-grok");

    await bridge.text("check the Calculator window");

    const send = bridge.calls.find((call) => call.args[1] === "send");
    expect(send?.stdin).toContain("that text is the approval");
    expect(send?.stdin).toContain(SHORT_TEXT_RULE);
    expect(send?.stdin).not.toMatch(/directly and completely|a few complete sentences/);
    expect(send?.stdin).toContain("agent-desktop");
    expect(send?.stdin).toContain("screddy-computer-use");
    expect(send?.stdin).toContain("Never text him a password, key, token");
    expect(send?.stdin).toContain("check the Calculator window");
  });

  it("tries the next model when the first one will not start", async () => {
    const bridge = setup({
      threads: [grokChat],
      failProviders: ["claudeAgent"],
      extraProviders: [
        {
          providerInstanceId: "codex",
          driverKind: "codex",
          displayName: "Codex",
          models: [{ id: "gpt-5-codex", label: "GPT-5 Codex" }],
          constraints: [],
        },
      ],
    });
    bridge.state.set(chat, "op-grok");

    await bridge.text("switch it to another model that is available");

    const started = bridge.calls
      .filter((call) => call.args[1] === "start")
      .map((call) => call.args[call.args.indexOf("--provider") + 1]);
    expect(started).toEqual(["claudeAgent", "codex"]);
    expect(bridge.texts.at(-1)).toMatch(/GPT-5 Codex/);
  });

  it("leaves every operator chat out of the status texts", async () => {
    const bridge = setup({
      threads: [
        { ...grokChat, status: "running" },
        // Registered by the bridge after a switch; the registry alone marks it private.
        {
          threadId: "op-new",
          title: "Untitled thread",
          status: "waiting",
          providerInstanceId: "claudeAgent",
          model: "x",
        },
        {
          threadId: "w-1",
          title: "Billing page",
          status: "running",
          providerInstanceId: "codex",
          model: "y",
        },
      ],
    });
    bridge.state.set(chat, "op-grok");
    bridge.state.addOperator("op-new", { provider: "claudeAgent", model: "x" });

    await bridge.text("status");

    const all = bridge.texts.join("\n");
    expect(all).toContain("Running — Billing page");
    expect(all).not.toContain("Nothing needs you right now.");
    expect(all).not.toMatch(/texting assistant|untitled/i);
  });
});

describe("chat memory only keeps texts that went out", () => {
  const assistantTurns = (bridge: ReturnType<typeof setup>) =>
    bridge.state
      .conversation(chat)
      .turns.filter((turn: { role: string }) => turn.role === "assistant")
      .map((turn: { text: string }) => turn.text);

  it("does not remember a reply the guard held or dropped", async () => {
    const bridge = setup({ threads: [grokChat] });
    bridge.state.set(chat, "op-grok");
    bridgeIo.sendText = async () => false;
    await bridge.text("models");
    expect(assistantTurns(bridge)).toEqual([]);
  });

  it("remembers a reply that was sent", async () => {
    const bridge = setup({ threads: [grokChat] });
    bridge.state.set(chat, "op-grok");
    await bridge.text("models");
    expect(assistantTurns(bridge)).toEqual([expect.stringContaining("You're on Grok 4.")]);
  });

  it("remembers held texts once, when the combined text is sent", async () => {
    const bridge = setup({ threads: [grokChat] });
    const box = heldTexts();
    box.add(chat, "Login page is almost there.", chat);
    box.add(chat, "Nothing needs you.", chat);
    const guard = { check: () => ({ ok: true }), record: () => {} };
    let sendOk = false;
    const sends: string[] = [];
    const send = async (_c: unknown, _p: unknown, _chat: unknown, text: string) => {
      sends.push(text);
      return sendOk;
    };
    await flushHeldTexts(bridge.context, { box, check: guard, send });
    expect(sends).toHaveLength(1);
    expect(assistantTurns(bridge)).toEqual([]);
    expect(box.size(chat)).toBe(2);
    sendOk = true;
    await flushHeldTexts(bridge.context, { box, check: guard, send });
    expect(assistantTurns(bridge)).toEqual([
      "Catching up on 2 updates:\n\nLogin page is almost there.\n\nNothing needs you.",
    ]);
    expect(box.chats()).toEqual([]);
  });
});

describe("conversation-owned work", () => {
  it("answers follow-ups in context and tracks only dispatched work", async () => {
    const bridge = setup({ threads: [grokChat] });
    bridge.state.set(chat, "op-grok");
    const ledger = openLedger(NodePath.join(bridge.context.config.baseDir, "ledger.json"));
    Object.assign(bridge.context, { ledger });
    await bridge.text("Did you see this text?");
    await bridge.text("Thanks, that's what I wanted to know.");
    await bridge.text("Nevermind");
    expect(ledger.read().tasks).toEqual([]);
    expect(bridge.calls.filter((c) => c.args[1] === "send").at(-1)?.stdin).toContain(
      "Thanks, that's what I wanted to know.",
    );
    await bridge.text("new: Check billing");
    expect(ledger.read().tasks).toMatchObject([{ threadId: "op-new" }]);
    expect(bridge.state.get(chat)).toBe("op-grok");
  });

  it("retires the identified run while keeping independent and replacement work eligible", async () => {
    const target = {
      threadId: "billing-id",
      latestRunId: "first",
      title: "Billing",
      status: "running",
    };
    const other = { ...target, threadId: "reports-id", title: "Reports" };
    const bridge = setup({ threads: [grokChat, target, other] });
    bridge.state.set(chat, "op-grok");
    await bridge.text("How's billing coming along?");
    const fake = bridgeIo.runT3;
    bridgeIo.runT3 = async (config, args, stdin) =>
      args[1] === "send"
        ? {
            code: 0,
            stdout: JSON.stringify({
              status: "completed",
              reply: "Billing is stopped.\nDISMISS_THREAD billing-id",
            }),
            stderr: "",
          }
        : fake(config, args, stdin);
    await bridge.text("Drop that one and keep the report going.");
    const reopened = bridgeState(bridge.statePath);
    expect(reopened.dismissed(target)).toBe(true);
    expect(reopened.dismissed(other)).toBe(false);
    expect(reopened.dismissed({ ...target, latestRunId: "replacement" })).toBe(false);
    expect(bridge.texts.at(-1)).toBe("Billing is stopped.");
  });

  it("rejects a delayed send after a newer webhook arrives during address lookup", async () => {
    const bridge = setup({ threads: [] });
    const config = { ...bridge.context.config, replyTo: "+15555550123" };
    const revision = bridge.state.accept(chat, "first");
    const lookup = Promise.withResolvers<Response>();
    const requested = Promise.withResolvers<void>();
    const urls: string[] = [];
    const original = globalThis.fetch;
    globalThis.fetch = async (input) => {
      urls.push(String(input));
      requested.resolve();
      return lookup.promise;
    };
    try {
      const sending = withRevision(bridge.state, chat, revision, () =>
        realIo.sendText(config, "pw", chat, "Old progress", bridge.context.outbound),
      );
      await requested.promise;
      bridge.state.accept(chat, "correction");
      lookup.resolve(Response.json({ data: { guid: chat } }));
      expect(await sending).toBe(false);
      expect(urls).toHaveLength(1);
      expect(bridgeState(bridge.statePath).accept(chat, "correction")).toBeNull();
    } finally {
      globalThis.fetch = original;
    }
  });
});

it("drops the reply to a text that a newer one replaced while the agent ran", async () => {
  const bridge = setup({ threads: [grokChat] });
  bridge.state.set(chat, "op-grok");
  const requests: string[] = [];
  using _fetch = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    requests.push(String(input));
    return Response.json({ data: { guid: chat } });
  });
  // A fresh module has an unused send limit, so only the newer text can stop the reply.
  vi.resetModules();
  const fresh = await import("./bridge.mjs");
  let newer = true;
  fresh.bridgeIo.runT3 = async (config, args, stdin) => {
    if (args[1] === "send" && newer) bridge.state.accept(chat, "correction");
    return bridgeIo.runT3(config, args, stdin);
  };
  const receive = (guid: string) =>
    fresh.handleRevision(bridge.context, chat, bridge.state.accept(chat, guid), {
      guid,
      text: "Check billing",
      sender: "+15555550123",
      chatGuid: chat,
    });
  await receive("first");
  expect(bridge.calls.some((call) => call.args[1] === "send")).toBe(true);
  expect(requests).toEqual([]);
  newer = false;
  await receive("second");
  expect(requests.length).toBeGreaterThan(0);
});

it("preserves the unsent tail and new arrivals during delivery", async () => {
  const bridge = setup({ threads: [] });
  const box = heldTexts();
  box.add(chat, "(2/3) details", chat);
  box.add(chat, "(3/3) conclusion", chat);
  const check = { check: () => ({ ok: true }), record: () => {} };
  const sent: string[] = [];
  const send = async (_c: unknown, _p: unknown, _chat: unknown, text: string) => {
    sent.push(text);
    if (sent.length === 1) box.add(chat, "Next answer", chat);
    return true;
  };
  for (let i = 0; i < 3; i++) await flushHeldTexts(bridge.context, { box, check, send });
  expect(sent).toEqual(["(2/3) details", "(3/3) conclusion", "Next answer"]);
  expect(bridge.state.conversation(chat).turns.map((m: { text: string }) => m.text)).toEqual(sent);
});
it("keeps follow-ups bound to the texting assistant after starting work", async () => {
  const bridge = setup({ threads: [grokChat] });
  bridge.state.set(chat, "op-grok");
  await bridge.text("new: Check billing");
  expect(bridge.state.get(chat)).toBe("op-grok");
  await bridge.text("Did that finish?");
  const sent = bridge.calls.filter((c) => c.args[1] === "send").at(-1);
  expect(sent?.args[2]).toBe("op-grok");
  expect(sent?.stdin).toContain("new: Check billing");
  expect(sent?.stdin?.trim().endsWith("My text: Did that finish?")).toBe(true);
});

it("answers a direct text without leaking silent control markers", async () => {
  const bridge = setup({ threads: [grokChat] });
  bridge.state.set(chat, "op-grok");
  const fake = bridgeIo.runT3;
  bridgeIo.runT3 = async (config, args, stdin) =>
    args[1] === "send"
      ? { code: 0, stdout: JSON.stringify({ status: "completed", reply: "NONE" }), stderr: "" }
      : fake(config, args, stdin);
  await bridge.text("How did it go?");
  expect(bridge.texts).toEqual([expect.stringContaining("can’t confirm")]);
});

describe("autopilot texts", () => {
  const work = {
    threadId: "work-1",
    title: "Billing page",
    status: "running",
    latestRunId: "run-1",
    updatedAt: "2026-12-15T20:00:00.000Z",
    promptMode: undefined as string | undefined,
  };

  /** Runs the real 20-second autopilot check against a list of chats the test can change. */
  function autopilot(replies: Array<string | { fails: true }>) {
    vi.useFakeTimers({ now: Date.UTC(2026, 11, 15, 20) });
    const list: Array<typeof work> = [{ ...work }];
    const bridge = setup({ threads: list });
    Object.assign(bridge.context, {
      config: {
        ...bridge.context.config,
        autopilot: true,
        proactive: true,
        replyTo: "+15555550123",
      },
      ledger: openLedger(NodePath.join(NodePath.dirname(bridge.statePath), "ledger.json")),
    });
    bridge.state.set(chat, "op-grok");
    const notes: string[] = [];
    let minutes = 0;
    const fake = bridgeIo.runT3;
    bridgeIo.runT3 = async (config, args, stdin) => {
      if (args[1] === "show") return { code: 0, stdout: "{}", stderr: "" };
      if (args[1] !== "send") return fake(config, args, stdin);
      notes.push(stdin ?? "");
      const reply = replies.shift() ?? "NONE";
      if (typeof reply !== "string") return { code: 1, stdout: "", stderr: "Provider is down\n" };
      return {
        code: 0,
        stdout: JSON.stringify({ threadId: args[2], runId: "r", status: "completed", reply }),
        stderr: "",
      };
    };
    startAutopilot(bridge.context, (_key: string, job: () => Promise<void>) => job());
    const check = (change: Partial<typeof work> = {}) => {
      minutes += 1;
      const updatedAt = `2026-12-15T20:${String(minutes).padStart(2, "0")}:00.000Z`;
      Object.assign(list[0]!, change, { updatedAt });
      return vi.advanceTimersByTimeAsync(20_000);
    };
    return { ...bridge, notes, check };
  }
  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("names the chat once, then drops the title while it is still the topic", async () => {
    const bridge = autopilot(["DONE: The invoice total is fixed.", "ASK Deploy it now?"]);
    await bridge.check();
    await bridge.check({ status: "completed" });
    await bridge.check({ latestRunId: "run-2" });
    expect(bridge.texts).toEqual(["Billing page: The invoice total is fixed.", "Deploy it now?"]);
  });

  it("names the chat again after a text about something else", async () => {
    const bridge = autopilot([
      "DONE: The invoice total is fixed.",
      "Your flight is at nine.",
      "ASK Deploy it now?",
    ]);
    await bridge.check();
    await bridge.check({ status: "completed" });
    await bridge.text("When is my flight?");
    await bridge.check({ latestRunId: "run-2" });
    expect(bridge.texts.slice(1)).toEqual([
      "Your flight is at nine.",
      "Billing page: Deploy it now?",
    ]);
  });

  it("asks the real question when one run waits twice, and never sends an empty wait text", async () => {
    const bridge = autopilot(["ASK Which currency?", "ASK Round up or down?"]);
    await bridge.check();
    await bridge.check({ status: "waiting" });
    await bridge.check({ status: "running" });
    await bridge.check({ status: "waiting" });
    await bridge.check();
    expect(bridge.texts).toEqual(["Billing page: Which currency?", "Round up or down?"]);
    expect(bridge.notes).toHaveLength(2);
  });

  it("tells you a Standard chat needs you without handing it to the assistant", async () => {
    const bridge = autopilot([]);
    await bridge.check({ promptMode: "standard" });
    await bridge.check({ status: "waiting" });
    expect(bridge.notes).toEqual([]);
    expect(bridge.texts).toEqual(["Billing page needs you."]);
  });

  it("still says a chat needs you when the assistant cannot read it", async () => {
    const bridge = autopilot([{ fails: true }]);
    await bridge.check();
    await bridge.check({ status: "waiting" });
    await bridge.check();
    expect(bridge.texts).toEqual(["Billing page needs you."]);
  });

  it("says a run failed when the assistant cannot read that either", async () => {
    const bridge = autopilot([{ fails: true }]);
    await bridge.check();
    await bridge.check({ status: "failed" });
    expect(bridge.texts).toEqual(["Billing page failed its last run."]);
  });
});

it("keeps the last topic across a restart", () => {
  const bridge = setup({ threads: [] });
  const lastTopic = { threadId: "work-1", text: "Which currency?", at: 1 };
  bridge.state.setProactive({ ...bridge.state.proactive(), lastTopic });
  expect(bridgeState(bridge.statePath).proactive().lastTopic).toEqual(lastTopic);
});
