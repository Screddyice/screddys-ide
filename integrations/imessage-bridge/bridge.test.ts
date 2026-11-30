import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { bridgeIo, bridgeState, handle } from "./bridge.mjs";
import { loadConfig, sentMessageLog } from "./core.mjs";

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
function setup({ threads, sendFails }: { threads: object[]; sendFails?: string }) {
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
    if (verb === "models") return json(providers);
    if (verb === "list") return json(threads);
    if (verb === "configure") return json({ ok: true });
    if (verb === "send" && sendFails) return { code: 1, stdout: "", stderr: `${sendFails}\n` };
    if (verb === "send") {
      return json({ threadId: args[2], runId: "run-send", status: "completed", reply: "Hi." });
    }
    if (verb === "start") return json({ threadId: "op-new", projectId: "p", runId: "run-start" });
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
  return { calls, texts, state, text, statePath: NodePath.join(dir, "state.json") };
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
      "You're on Grok 4.",
      "Grok: grok-4 (current)\nClaude: Claude Sonnet 4.5, Claude Opus 4.1",
      "Text use and a name to switch, like use claude.",
      "I couldn't find that model. Did you mean Claude Opus 4.1?",
    ]);
  });

  it("turns a Grok sign-in failure into a plain offer, and 'yes' takes it", async () => {
    const bridge = setup({
      threads: [grokChat],
      sendFails:
        "session/load failed: Authentication required (req 0b6f3c2e-1d2a-4f5b-9c8d-7e6f5a4b3c2d)",
    });
    bridge.state.set(chat, "op-grok");

    await bridge.text("what's on my plate today?");
    expect(bridge.texts).toEqual([
      "Grok needs you to sign in again in Screddy. Want me to switch to Claude Sonnet 4.5?",
    ]);

    await bridge.text("yes");
    expect(bridge.texts.at(-1)).toBe(
      "Switched to Claude Sonnet 4.5. I carried over what we were talking about.",
    );
    expect(bridge.state.get(chat)).toBe("op-new");

    // The offer is used up: another "yes" is just a text to the new chat.
    const before = bridge.calls.length;
    await bridge.text("yes");
    const sends = bridge.calls.slice(before).filter((call) => call.args[1] === "send");
    expect(sends.map((call) => call.args[2])).toEqual(["op-new"]);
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
    expect(all).toContain("One agent is running. Billing page is still running.");
    expect(all).toContain("Nothing needs you right now.");
    expect(all).not.toMatch(/texting assistant|untitled/i);
  });
});
