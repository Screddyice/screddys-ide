import * as NodeFS from "node:fs";

import { describe, expect, it } from "vitest";

import {
  directChatGuidCandidates,
  incomingFromWebhook,
  isAllowedSender,
  isDirectChatWithHandle,
  keyedQueue,
  loadConfig,
  parseCommand,
  preferredReplyChatGuid,
  replyFromRun,
  routeText,
  threadKey,
  autopilotChanges,
  SHORT_TEXT_RULE,
  autopilotNote,
  autopilotText,
  assistantWakeReports,
  settledAssistantRun,
  runIdFromRun,
  commandCheckRequest,
  isConfidentCommand,
  recentTextLog,
  sentMessageLog,
  threadArgs,
  isReactionMessage,
  isStatusQuestion,
  stripMarkdown,
  splitPlainTexts,
  sanitizePlainText,
  outgoingParts,
  hasInternalIds,
  hasContradictoryAgentCount,
  isInternalWork,
  isAutomatedChat,
  redactLogText,
  isMeaningfulProactiveEvent,
  looksLikeHelpMenu,
  ideStateFromThreads,
  naturalStatusTexts,
  applyProactiveEvent,
  emptyConversation,
  loadConversation,
  recordTurn,
  MEMORY_MAX_TURNS,
  operatorMessage,
  isQuietHours,
  proactiveDecision,
  flushProactiveQueue,
  proactiveEventId,
  batchProactiveEvents,
  runningSyncAgents,
  classifyFailure,
  friendlyFailureText,
  isSwitchConfirmation,
  isOperatorThread,
  modelCatalog,
  modelDisplayName,
  matchModel,
  modelsListText,
  modelMatchText,
  fallbackModel,
  availableAlternatives,
  allUnavailableText,
  asksForAnyAvailableModel,
  switchPlan,
  handoffMessage,
  switchedText,
  formatIdeState,
  HELP_TEXT,
} from "./core.mjs";

const home = "/fixture";
const config = loadConfig(
  {
    blueBubblesUrl: "http://127.0.0.1:1234",
    blueBubblesPasswordFile: "/fixture/.screddys-ide/bluebubbles-password",
    webhookToken: "a".repeat(32),
    allowedSenders: ["+1 (555) 555-0123", "Me@iCloud.com"],
    t3Command: "/Applications/Screddy.app/Contents/Resources/t3",
    defaultProject: "/fixture/projects/app",
    projects: { nebos: "/fixture/projects/nebos" },
  },
  home,
);

describe("loadConfig", () => {
  it("fills defaults and expands the base dir", () => {
    expect(config.baseDir).toBe("/fixture/.screddys-ide");
    expect(config.listenHost).toBe("127.0.0.1");
    expect(config.t3Command).toEqual(["/Applications/Screddy.app/Contents/Resources/t3"]);
  });

  it("refuses a config that could let strangers in or that names no way to reach Screddy", () => {
    const valid = {
      blueBubblesUrl: "http://127.0.0.1:1234",
      blueBubblesPasswordFile: "/p",
      webhookToken: "a".repeat(32),
      allowedSenders: ["+15555550123"],
      t3Command: "/t3",
      defaultProject: "/repo",
    };
    expect(() => loadConfig({ ...valid, allowedSenders: [] }, home)).toThrow(/allowedSenders/);
    expect(() => loadConfig({ ...valid, webhookToken: "short" }, home)).toThrow(/webhookToken/);
    expect(() => loadConfig({ ...valid, t3Command: "t3" }, home)).toThrow(/t3Command/);
    const { t3Command: _command, ...withoutCommand } = valid;
    expect(loadConfig(withoutCommand, home).t3Command).toEqual(["/fixture/.screddys-ide/bin/t3"]);
    expect(() => loadConfig({ ...valid, defaultProject: "repo" }, home)).toThrow(/defaultProject/);
    expect(() => loadConfig({ ...valid, listenHost: "0.0.0.0" }, home)).toThrow(/listenHost/);
    expect(() => loadConfig({ ...valid, listenPort: "4319" }, home)).toThrow(/listenPort/);
    expect(() => loadConfig({ ...valid, botHandle: "not-an-address" }, home)).toThrow(/botHandle/);
    expect(loadConfig({ ...valid, botHandle: "Bot@Example.com" }, home).botHandle).toBe(
      "bot@example.com",
    );
    expect(loadConfig(valid, home).botHandle).toBeUndefined();
    expect(() => loadConfig({ ...valid, replyTo: "not-an-address" }, home)).toThrow(/replyTo/);
    expect(loadConfig({ ...valid, replyTo: "+1 (555) 555-0142" }, home).replyTo).toBe(
      "+15555550142",
    );
    expect(loadConfig(valid, home).replyTo).toBeUndefined();
  });
});

describe("incomingFromWebhook", () => {
  const message = {
    type: "new-message",
    data: {
      guid: "m-1",
      text: " fix the build ",
      isFromMe: false,
      handle: { address: "+15555550123" },
      chats: [{ guid: "iMessage;-;+15555550123" }],
    },
  };

  it("reads an incoming text and its chat", () => {
    expect(incomingFromWebhook(message)).toEqual({
      guid: "m-1",
      text: "fix the build",
      sender: "+15555550123",
      chatGuid: "iMessage;-;+15555550123",
    });
  });

  it("ignores its own replies, other events and empty texts", () => {
    expect(incomingFromWebhook({ ...message, data: { ...message.data, isFromMe: true } })).toBe(
      undefined,
    );
    expect(incomingFromWebhook({ ...message, type: "updated-message" })).toBe(undefined);
    expect(incomingFromWebhook({ ...message, data: { ...message.data, text: "  " } })).toBe(
      undefined,
    );
    expect(incomingFromWebhook(null)).toBe(undefined);
  });

  it("falls back to the sender's direct chat when the payload carries no chats", () => {
    const { chats: _chats, ...data } = message.data;
    expect(incomingFromWebhook({ type: "new-message", data })?.chatGuid).toBe(
      "iMessage;-;+15555550123",
    );
  });

  it("with botHandle, keeps same-account texts in that 1:1 chat and ignores other chats", () => {
    const bot = { botHandle: "bot@example.com" };
    const selfChat = {
      guid: "any;-;bot@example.com",
      chatIdentifier: "bot@example.com",
      lastAddressedHandle: "+15555550123",
    };
    const selfMessage = {
      type: "new-message",
      data: {
        guid: "m-self",
        text: "help",
        isFromMe: true,
        handle: null,
        chats: [selfChat],
      },
    };
    expect(incomingFromWebhook(selfMessage, bot)).toEqual({
      guid: "m-self",
      text: "help",
      sender: "+15555550123",
      chatGuid: "any;-;bot@example.com",
    });
    expect(
      incomingFromWebhook(
        {
          ...selfMessage,
          data: {
            ...selfMessage.data,
            chats: [{ guid: "any;-;+15555550123", chatIdentifier: "+15555550123" }],
          },
        },
        bot,
      ),
    ).toBe(undefined);
    expect(
      incomingFromWebhook(
        {
          ...selfMessage,
          data: {
            ...selfMessage.data,
            chats: [
              {
                guid: "any;+;chat123",
                chatIdentifier: "chat123",
                lastAddressedHandle: "bot@example.com",
                participants: ["+15555550123", "+16085550199", "bot@example.com"],
              },
            ],
          },
        },
        bot,
      ),
    ).toBe(undefined);
  });
});

describe("isDirectChatWithHandle", () => {
  it("matches a 1:1 chat with the handle and rejects groups", () => {
    expect(
      isDirectChatWithHandle(
        { guid: "any;-;bot@example.com", chatIdentifier: "bot@example.com" },
        "Bot@Example.com",
      ),
    ).toBe(true);
    expect(
      isDirectChatWithHandle(
        { guid: "iMessage;-;+15555550123", chatIdentifier: "+1 (555) 555-0123" },
        "+15555550123",
      ),
    ).toBe(true);
    expect(
      isDirectChatWithHandle(
        {
          guid: "any;+;chat123",
          chatIdentifier: "chat123",
          participants: ["+15555550123", "bot@example.com"],
        },
        "bot@example.com",
      ),
    ).toBe(false);
  });
});

describe("directChatGuidCandidates", () => {
  it("lists BlueBubbles GUID forms for a phone number or email", () => {
    expect(directChatGuidCandidates("+1 (555) 555-0142")).toEqual([
      "any;-;+15555550142",
      "iMessage;-;+15555550142",
      "SMS;-;+15555550142",
    ]);
    // ";+;" is a group chat; a reply must never be sent there.
    expect(directChatGuidCandidates("+15555550142").some((guid) => guid.includes(";+;"))).toBe(
      false,
    );
    expect(directChatGuidCandidates("Bot@Example.com")).toEqual([
      "any;-;bot@example.com",
      "iMessage;-;bot@example.com",
    ]);
  });
});

describe("preferredReplyChatGuid", () => {
  it("uses the replyTo 1:1 chat when set, otherwise the inbound chat", () => {
    expect(preferredReplyChatGuid({ replyTo: "+15555550142" }, "any;-;bot@example.com")).toBe(
      "any;-;+15555550142",
    );
    expect(preferredReplyChatGuid({}, "any;-;bot@example.com")).toBe("any;-;bot@example.com");
  });
});

describe("sentMessageLog", () => {
  it("remembers a sent text and expires it", () => {
    let t = 1000;
    const log = sentMessageLog({ ttlMs: 50, now: () => t });
    log.remember("any;-;bot@icloud.com", "help text", "g-1");
    expect(log.has("any;-;bot@icloud.com", "help text", "g-1")).toBe(true);
    expect(log.has("any;-;bot@icloud.com", "help text")).toBe(true);
    expect(log.has("any;-;bot@icloud.com", "other")).toBe(false);
    t = 1060;
    expect(log.has("any;-;bot@icloud.com", "help text", "g-1")).toBe(false);
  });

  it("forgets a text whose send failed, so the same text from the user still gets through", () => {
    const log = sentMessageLog({ ttlMs: 50, now: () => 1000 });
    log.remember("any;-;bot@icloud.com", "help text");
    log.forget("any;-;bot@icloud.com", "help text");
    expect(log.has("any;-;bot@icloud.com", "help text")).toBe(false);
  });

  it("treats the same words as an echo even when the webhook's chat GUID differs", () => {
    const log = sentMessageLog({ ttlMs: 50, now: () => 1000 });
    log.remember(
      "any;-;+15555550123",
      "Sample status check, not a real update: the task tracker is on.",
    );
    expect(
      log.has(
        "iMessage;-;+15555550123",
        "Sample status check, not a real update: the task tracker is on.",
      ),
    ).toBe(true);
    log.forget(
      "any;-;+15555550123",
      "Sample status check, not a real update: the task tracker is on.",
    );
    expect(
      log.has(
        "iMessage;-;+15555550123",
        "Sample status check, not a real update: the task tracker is on.",
      ),
    ).toBe(false);
  });
});

describe("isAllowedSender", () => {
  it("matches phone numbers by digits and emails without case", () => {
    expect(isAllowedSender("+15555550123", config.allowedSenders)).toBe(true);
    expect(isAllowedSender("me@icloud.com", config.allowedSenders)).toBe(true);
    expect(isAllowedSender("+15555550199", config.allowedSenders)).toBe(false);
    expect(isAllowedSender("5555550123", config.allowedSenders)).toBe(false);
    expect(isAllowedSender("", config.allowedSenders)).toBe(false);
  });
});

describe("parseCommand", () => {
  it.each([
    ["help", { kind: "help" }],
    ["Status", { kind: "status" }],
    ["forget", { kind: "forget" }],
    ["new: add a login page", { kind: "new", project: undefined, message: "add a login page" }],
    ["new nebos: fix the digest", { kind: "new", project: "nebos", message: "fix the digest" }],
    ["new nebos:", { kind: "help" }],
    ["looks good, ship it", { kind: "send", message: "looks good, ship it" }],
    ["newsletter idea: x", { kind: "send", message: "newsletter idea: x" }],
    ["models", { kind: "models" }],
    ["What models can I use?", { kind: "models" }],
    ["what models do you have", { kind: "models" }],
    ["Which models?", { kind: "models" }],
    ["list models", { kind: "models" }],
    ["What models are available?", { kind: "models" }],
    ["can you list the available models", { kind: "models" }],
    ["show me all models please", { kind: "models" }],
    ["which models are there right now?", { kind: "models" }],
    ["what are the available models", { kind: "models" }],
    ["available models", { kind: "models" }],
    [
      "what models should I use for the essay",
      { kind: "send", message: "what models should I use for the essay" },
    ],
    ["which model are you on?", { kind: "send", message: "which model are you on?" }],
    [
      "the models in the report look off",
      { kind: "send", message: "the models in the report look off" },
    ],
    ["Use Claude", { kind: "use", query: "Claude" }],
    ["use grok.", { kind: "use", query: "grok" }],
    ["switch to claude sonnet", { kind: "use", query: "claude sonnet" }],
    [
      "use the staging database for the migration test",
      { kind: "send", message: "use the staging database for the migration test" },
    ],
  ])("%s", (text, expected) => {
    expect(parseCommand(text)).toEqual(expected);
  });
});

describe("threadArgs", () => {
  it("starts in a named or default project and sends to the chat's thread", () => {
    expect(threadArgs(config, { kind: "new", project: "nebos", message: "hi" })).toEqual([
      "thread",
      "start",
      "/fixture/projects/nebos",
      "-",
      "--wait",
      "--json",
      "--base-dir",
      "/fixture/.screddys-ide",
      "--log-level",
      "error",
    ]);
    expect(threadArgs(config, { kind: "new", project: undefined, message: "hi" })[2]).toBe(
      "/fixture/projects/app",
    );
    expect(threadArgs(config, { kind: "new", project: "NEBOS", message: "hi" })[2]).toBe(
      "/fixture/projects/nebos",
    );
    expect(threadArgs(config, { kind: "send", threadId: "t-1", message: "hi" })).toEqual([
      "thread",
      "send",
      "t-1",
      "-",
      "--wait",
      "--json",
      "--base-dir",
      "/fixture/.screddys-ide",
      "--log-level",
      "error",
    ]);
  });

  it("starts on a chosen provider and model, and can skip waiting for the first run", () => {
    const args = threadArgs(config, {
      kind: "new",
      title: "Texting assistant",
      model: { provider: "claudeAgent", model: "claude-sonnet-4-5" },
      wait: false,
    });
    expect(args).toEqual([
      "thread",
      "start",
      "/fixture/projects/app",
      "--title",
      "Texting assistant",
      "--provider",
      "claudeAgent",
      "--model",
      "claude-sonnet-4-5",
      "-",
      "--json",
      "--base-dir",
      "/fixture/.screddys-ide",
      "--log-level",
      "error",
    ]);
  });

  it("rejects a project name that is not configured and actions that run no thread", () => {
    expect(() => threadArgs(config, { kind: "new", project: "other", message: "hi" })).toThrow(
      /other/,
    );
    expect(() => threadArgs(config, { kind: "status" })).toThrow(/status/);
  });
});

describe("replyFromRun", () => {
  const run = (code: number, out: object | null, stderr = "") => ({
    code,
    stdout: out === null ? "" : JSON.stringify(out),
    stderr,
  });

  it("texts the agent's reply, a waiting notice, or the failure", () => {
    const done = { threadId: "t-1", runId: "r", status: "completed", reply: "Done.", error: null };
    expect(replyFromRun(run(0, done))).toEqual({ threadId: "t-1", text: "Done." });
    expect(
      replyFromRun({
        code: 0,
        stdout: `[19:12] INFO migrations ran\n${JSON.stringify(done)}\n`,
        stderr: "",
      }),
    ).toEqual({ threadId: "t-1", text: "Done." });
    expect(replyFromRun(run(2, { ...done, status: "waiting", reply: null }))).toEqual({
      threadId: "t-1",
      text: "The agent is waiting for your answer. Open Screddy to respond.",
    });
    expect(
      replyFromRun(run(1, { ...done, status: "failed", reply: null, error: "Out of credits" })),
    ).toEqual({
      threadId: "t-1",
      failure: "rateLimit",
      detail: "Out of credits",
      text: "The assistant hit its usage limit for now. Try again in a bit.",
    });
    expect(
      replyFromRun(run(1, null, "No running T3 Code server uses /x. Start T3 Code.\n")),
    ).toEqual({
      threadId: undefined,
      failure: "unavailable",
      detail: "No running T3 Code server uses /x. Start T3 Code.",
      text: "Screddy isn't reachable right now. Make sure it's open, then try again.",
    });
  });

  it("never texts a raw error, id or stack trace", () => {
    const raw =
      "Error: session/load failed for 0b6f3c2e-1d2a-4f5b-9c8d-7e6f5a4b3c2d at Object.<anonymous> (/Users/x/app.js:12:3)";
    const { text, failure } = replyFromRun(
      run(1, { threadId: "t-1", runId: "r", status: "failed", reply: null, error: raw }),
    );
    expect(failure).toBe("other");
    expect(text).toBe("That didn't work on Screddy's side. Try again in a bit.");
    expect(hasInternalIds(text)).toBe(false);
  });

  it("keeps the whole reply and numbers long texts", () => {
    const long = "x".repeat(5000);
    const { text } = replyFromRun(
      run(0, { threadId: "t", runId: "r", status: "completed", reply: long, error: null }),
    );
    expect(text).toBe(long);
    const parts = outgoingParts(text);
    expect(parts).toHaveLength(3);
    expect(
      parts
        .map((part, index) => {
          expect(part.startsWith(`(${index + 1}/3) `)).toBe(true);
          expect(part.length).toBeLessThanOrEqual(1800);
          return part.slice(6);
        })
        .join(""),
    ).toBe(long);
  });
  it("leaves out silent control replies and protects emoji", () => {
    expect(outgoingParts("NONE")).toEqual([]);
    const long = "👩🏽‍💻".repeat(800);
    const parts = outgoingParts(long);
    for (const part of parts) expect(part.slice(6)).toMatch(/^(👩🏽‍💻)+$/u);
    expect(parts.map((p) => p.slice(6)).join("")).toBe(long);
  });
});

describe("keyedQueue", () => {
  it("runs jobs for one chat in order and other chats alongside", async () => {
    const enqueue = keyedQueue();
    const order: string[] = [];
    let releaseFirst = () => {};
    const first = enqueue("a", () =>
      new Promise<void>((resolve) => (releaseFirst = resolve)).then(() => {
        order.push("a1");
      }),
    );
    const second = enqueue("a", async () => {
      order.push("a2");
    });
    await enqueue("b", async () => {
      order.push("b1");
    });
    expect(order).toEqual(["b1"]);
    releaseFirst();
    await Promise.all([first, second]);
    expect(order).toEqual(["b1", "a1", "a2"]);
  });

  it("keeps going after a job fails", async () => {
    const enqueue = keyedQueue();
    await expect(enqueue("a", async () => Promise.reject(new Error("boom")))).rejects.toThrow(
      "boom",
    );
    await expect(enqueue("a", async () => "ok")).resolves.toBe("ok");
  });
});

describe("routeText", () => {
  const assistant = loadConfig(
    {
      blueBubblesUrl: "http://127.0.0.1:1234",
      blueBubblesPasswordFile: "/fixture/pw",
      webhookToken: "a".repeat(32),
      allowedSenders: ["+15555550123"],
      t3Command: "/t3",
      defaultProject: "/fixture/projects/app",
      operator: true,
    },
    home,
  );
  const brief = "You are my texting assistant.";

  it("starts the assistant chat with its brief from your first plain text", () => {
    expect(
      routeText(assistant, parseCommand("can you check the login page?"), undefined, brief),
    ).toEqual({
      kind: "new",
      project: undefined,
      title: "Texting assistant",
      message: "You are my texting assistant.\n\n---\n\nMy text: can you check the login page?",
    });
  });

  it("sends later texts to the assistant chat as you wrote them", () => {
    expect(routeText(assistant, parseCommand("okay do that"), "t-9", brief)).toEqual({
      kind: "send",
      threadId: "t-9",
      message: "okay do that",
    });
  });

  it("keeps the old behavior when the assistant is off", () => {
    expect(routeText(config, parseCommand("hello"), undefined, brief)).toBeNull();
    expect(routeText(config, parseCommand("hello"), "t-1", brief)).toEqual({
      kind: "send",
      threadId: "t-1",
      message: "hello",
    });
    expect(routeText(config, parseCommand("new: x"), undefined, brief)).toEqual({
      kind: "new",
      project: undefined,
      message: "x",
    });
  });

  it("names the assistant chat when it starts it, and refuses a non-boolean switch", () => {
    const action = routeText(assistant, parseCommand("hi"), undefined, brief);
    expect(threadArgs(assistant, action!).slice(0, 5)).toEqual([
      "thread",
      "start",
      "/fixture/projects/app",
      "--title",
      "Texting assistant",
    ]);
    expect(() =>
      loadConfig(
        {
          blueBubblesUrl: "http://127.0.0.1:1234",
          blueBubblesPasswordFile: "/p",
          webhookToken: "a".repeat(32),
          allowedSenders: ["+15555550123"],
          t3Command: "/t3",
          defaultProject: "/repo",
          operator: "yes",
        },
        home,
      ),
    ).toThrow(/operator/);
  });
});

describe("command check", () => {
  it("asks JEV one yes/no question about the text", () => {
    const request = commandCheckRequest("merge 88");
    expect(request.state).toEqual({ text: "merge 88" });
    expect(Object.keys(request.questions)).toEqual(["is_command"]);
    expect(request.questions.is_command.type).toBe("noul");
  });

  it("treats a text as a command only when JEV is confident", () => {
    const answer = (noul: number) =>
      JSON.stringify({ answers: { is_command: { type: "noul", noul } } });
    expect(isConfidentCommand(answer(0.95))).toBe(true);
    expect(isConfidentCommand(answer(0.8))).toBe(true);
    expect(isConfidentCommand(answer(0.79))).toBe(false);
    expect(isConfidentCommand(answer(0.02))).toBe(false);
    expect(isConfidentCommand("not json")).toBe(false);
    expect(isConfidentCommand(JSON.stringify({ error: "rate limited" }))).toBe(false);
  });
});

describe("texting yourself from more than one address", () => {
  const config = loadConfig(
    {
      blueBubblesUrl: "http://127.0.0.1:1234",
      blueBubblesPasswordFile: "/fixture/pw",
      webhookToken: "a".repeat(32),
      allowedSenders: ["+15555550123", "me@icloud.com"],
      t3Command: "/t3",
      defaultProject: "/fixture/projects/app",
      botHandle: ["+1 (555) 555-0123", "Me@iCloud.com"],
      replyTo: "+15555550123",
    },
    home,
  );
  const message = (chat: string, guid: string) => ({
    type: "new-message",
    data: {
      guid,
      text: "what's running?",
      isFromMe: false,
      handle: { address: chat },
      chats: [{ guid: `any;-;${chat}`, chatIdentifier: chat }],
    },
  });

  it("checks direct operator identity before accepting desktop requests", () => {
    const operator = { ...config, operator: true };
    const body = message("me@icloud.com", "fixture");
    const chat = body.data.chats[0]!;
    const receive = (changes: object) =>
      incomingFromWebhook({ ...body, data: { ...body.data, ...changes } }, operator);
    expect(receive({})?.guid).toBe("fixture");
    expect(
      receive({
        isFromMe: true,
        handle: null,
        chats: [{ ...chat, lastAddressedHandle: "+15555550123" }],
      })?.guid,
    ).toBe("fixture");
    for (const changes of [
      { chats: [] },
      { chats: [chat, chat] },
      { service: "SMS" },
      { chats: [{ ...chat, guid: "any;+;me@icloud.com" }] },
      { chats: [{ ...chat, guid: "any;-;someone@else.com" }] },
      { chats: [{ ...chat, participants: ["me@icloud.com", "someone@else.com"] }] },
      { handle: { address: "someone@else.com" } },
      { isFromMe: "true" },
      { chats: [{ ...chat, participants: ["someone@else.com"] }] },
    ])
      expect(receive(changes)).toBeUndefined();
  });

  it("listens to the chat with each of your addresses", () => {
    expect(config.botHandles).toEqual(["+15555550123", "me@icloud.com"]);
    expect(incomingFromWebhook(message("+15555550123", "a"), config)?.chatGuid).toBe(
      "any;-;+15555550123",
    );
    expect(incomingFromWebhook(message("me@icloud.com", "b"), config)?.chatGuid).toBe(
      "any;-;me@icloud.com",
    );
    expect(incomingFromWebhook(message("someone@else.com", "c"), config)).toBeUndefined();
  });

  it("keeps one thread for all of them, filed under the chat replies go to", () => {
    expect(threadKey(config, "any;-;me@icloud.com")).toBe("any;-;+15555550123");
    expect(threadKey(config, "any;-;+15555550123")).toBe("any;-;+15555550123");
    const noReplyTo = loadConfig(
      {
        blueBubblesUrl: "http://127.0.0.1:1234",
        blueBubblesPasswordFile: "/fixture/pw",
        webhookToken: "a".repeat(32),
        allowedSenders: ["+15555550123"],
        t3Command: "/t3",
        defaultProject: "/fixture/projects/app",
      },
      home,
    );
    expect(threadKey(noReplyTo, "iMessage;-;+15555550123")).toBe("iMessage;-;+15555550123");
  });

  it("refuses a list with an entry that isn't an address", () => {
    expect(() =>
      loadConfig(
        {
          blueBubblesUrl: "http://127.0.0.1:1234",
          blueBubblesPasswordFile: "/p",
          webhookToken: "a".repeat(32),
          allowedSenders: ["+15555550123"],
          t3Command: "/t3",
          defaultProject: "/repo",
          botHandle: ["+15555550123", "nope"],
        },
        home,
      ),
    ).toThrow(/botHandle/);
  });
});

describe("autopilot", () => {
  const thread = (fields: Record<string, unknown>) => ({
    threadId: "t-1",
    title: "Login page",
    status: "completed",
    latestRunId: "run-1",
    settled: false,
    snoozed: false,
    ...fields,
  });

  it("only remembers what is there the first time, so starting up doesn't flood you", () => {
    const { triggers, seen } = autopilotChanges([thread({})], null, []);
    expect(triggers).toEqual([]);
    expect(seen).toEqual({ "t-1": "run-1" });
  });

  it("picks up a chat whose new run finished, failed or is waiting on you, once", () => {
    const seen = { "t-1": "run-1", "t-2": "run-1", "t-3": "run-1" };
    const threads = [
      thread({ latestRunId: "run-2" }),
      thread({ threadId: "t-2", status: "waiting", latestRunId: "run-2" }),
      thread({ threadId: "t-3", status: "failed", latestRunId: "run-2" }),
    ];
    const first = autopilotChanges(threads, seen, []);
    expect(first.triggers.map((trigger) => [trigger.threadId, trigger.status])).toEqual([
      ["t-1", "completed"],
      ["t-2", "waiting"],
      ["t-3", "failed"],
    ]);
    expect(autopilotChanges(threads, first.seen, []).triggers).toEqual([]);
  });

  it("leaves running, settled and snoozed chats and the assistant chat alone", () => {
    const seen = { "t-1": "run-1", "t-2": "run-1", "t-3": "run-1", op: "run-1" };
    const threads = [
      thread({ status: "running", latestRunId: "run-2" }),
      thread({ threadId: "t-2", settled: true, latestRunId: "run-2" }),
      thread({ threadId: "t-3", snoozed: true, latestRunId: "run-2" }),
      thread({ threadId: "op", latestRunId: "run-2" }),
    ];
    const next = autopilotChanges(threads, seen, ["op"]);
    expect(next.triggers).toEqual([]);
    expect(next.seen["t-1"]).toBe("run-1");
  });

  it("leaves a Standard chat to you, and acts only on runs after it goes back to Auto", () => {
    const seen = { "t-1": "run-1" };
    const next = autopilotChanges(
      [thread({ latestRunId: "run-2", promptMode: "standard" })],
      seen,
      [],
    );
    expect(next.triggers).toEqual([]);
    expect(next.seen["t-1"]).toBe("run-2");
  });

  it("gives the server one look to prompt an Auto chat before picking it up", () => {
    const seen = { "t-1": "run-1" };
    const finished = [thread({ latestRunId: "run-2", promptMode: "auto" })];
    const first = autopilotChanges(finished, seen, []);
    expect(first.triggers).toEqual([]);
    const unanswered = autopilotChanges(finished, first.seen, [], first.held);
    expect(unanswered.triggers.map((trigger) => trigger.latestRunId)).toEqual(["run-2"]);
    const prompted = [thread({ status: "running", latestRunId: "run-3", promptMode: "auto" })];
    expect(autopilotChanges(prompted, first.seen, [], first.held).triggers).toEqual([]);
    const waiting = [thread({ status: "waiting", latestRunId: "run-2", promptMode: "auto" })];
    expect(autopilotChanges(waiting, seen, []).triggers).toHaveLength(1);
  });

  it("never wakes the assistant for internal checks or other texting-assistant chats", () => {
    const titles = [
      "Grok session check (auto test)",
      "SCR-30 install check",
      "Texting assistant",
      "Claude texting assistant check",
      "Canary: grok provider",
    ];
    const threads = titles.map((title, index) =>
      thread({ threadId: `i-${index}`, title, latestRunId: "run-2" }),
    );
    const seen = Object.fromEntries(threads.map((item) => [item.threadId, "run-1"]));
    const next = autopilotChanges(
      [...threads, thread({ latestRunId: "run-2" })],
      { ...seen, "t-1": "run-1" },
      [],
    );
    expect(next.triggers.map((trigger) => trigger.threadId)).toEqual(["t-1"]);
    // Still recorded, so a later real run is measured from here.
    expect(next.seen["i-0"]).toBe("run-2");
  });

  it("tells the assistant which chat finished and how to answer", () => {
    const note = autopilotNote({ threadId: "t-1", title: "Login page", status: "completed" });
    expect(note).toContain('"Login page" (t-1)');
    expect(note).toContain("NONE");
    expect(note).toContain("ASK");
    expect(note).toContain("DONE");
    expect(note).toContain(SHORT_TEXT_RULE);
    expect(note).not.toMatch(/three short sentences/i);
  });

  it("needs the assistant on, since the assistant decides each next step", () => {
    const base = {
      blueBubblesUrl: "http://127.0.0.1:1234",
      blueBubblesPasswordFile: "/p",
      webhookToken: "a".repeat(32),
      allowedSenders: ["+15555550123"],
      t3Command: "/t3",
      defaultProject: "/repo",
    };
    expect(() => loadConfig({ ...base, autopilot: true }, home)).toThrow(/autopilot/);
    expect(loadConfig({ ...base, operator: true, autopilot: true }, home).autopilot).toBe(true);
  });

  it("texts you only what needs you", () => {
    expect(autopilotText("NONE")).toBeNull();
    expect(autopilotText("  none. ")).toBeNull();
    expect(autopilotText("ASK Login page: which provider?")).toBe("Login page: which provider?");
    expect(autopilotText("DONE: Hey, I just completed the login page.")).toBe(
      "Hey, I just completed the login page.",
    );
    expect(autopilotText("Sent it the next step.")).toBeNull();
  });
});

describe("reports the assistant writes on its own", () => {
  const assistant = (fields: Record<string, unknown>) => ({
    threadId: "op",
    status: "completed",
    latestRunId: "run-5",
    ...fields,
  });
  const message = (runId: string, text: string) => ({ role: "assistant", runId, text });

  it("reads the run id the CLI printed last", () => {
    expect(runIdFromRun("[log] migrations\n" + JSON.stringify({ runId: "run-3" }))).toBe("run-3");
    expect(runIdFromRun("not json")).toBeUndefined();
  });

  it("texts a finished run the bridge didn't start, such as a swarm's final report", () => {
    const report = "Swarm done: API by Claude, UI by Codex. PR #12 merged.";
    expect(
      assistantWakeReports(assistant({}), new Set(["run-4"]), new Set(), [
        message("run-5", report),
      ]),
    ).toEqual([{ runId: "run-5", text: report }]);
  });

  it("still texts a report when a later run came right after it", () => {
    // The swarm report (run-5) and an autopilot step the bridge started (run-6) land in one check.
    const messages = [message("run-5", "Swarm done: all six parts in."), message("run-6", "NONE")];
    expect(
      assistantWakeReports(
        assistant({ latestRunId: "run-6", status: "running" }),
        new Set(["run-6"]),
        new Set(),
        messages,
      ),
    ).toEqual([{ runId: "run-5", text: "Swarm done: all six parts in." }]);
  });

  it("stays quiet for runs the bridge started, already texted, unfinished, and NONE", () => {
    const one = (fields: Record<string, unknown>, bridge: string[], done: string[], text: string) =>
      assistantWakeReports(assistant(fields), new Set(bridge), new Set(done), [
        message("run-5", text),
      ]);
    expect(one({}, ["run-5"], [], "hi")).toEqual([]);
    expect(one({}, [], ["run-5"], "Swarm done: again")).toEqual([]);
    expect(one({ status: "running" }, [], [], "half way")).toEqual([]);
    expect(one({}, [], [], "NONE")).toEqual([]);
  });
});

describe("recentTextLog", () => {
  it("drops the second copy of the same text in the same chat within 30 seconds", () => {
    let clock = 0;
    const recent = recentTextLog({ windowMs: 30_000, now: () => clock });
    expect(recent.isRepeat("chat-a", "swarm: test")).toBe(false);
    clock = 2_000;
    expect(recent.isRepeat("chat-a", "swarm: test")).toBe(true);
    expect(recent.isRepeat("chat-b", "swarm: test")).toBe(false);
    expect(recent.isRepeat("chat-a", "something else")).toBe(false);
  });

  it("lets the same words through again once the window has passed", () => {
    let clock = 0;
    const recent = recentTextLog({ windowMs: 30_000, now: () => clock });
    expect(recent.isRepeat("chat-a", "yes")).toBe(false);
    clock = 31_000;
    expect(recent.isRepeat("chat-a", "yes")).toBe(false);
  });
});

describe("settledAssistantRun", () => {
  it("only counts a run as looked at once it has finished, so an unfinished one is read again", () => {
    expect(settledAssistantRun({ latestRunId: "run-19", status: "running" }, "run-18")).toBe(
      "run-18",
    );
    expect(settledAssistantRun({ latestRunId: "run-19", status: "completed" }, "run-18")).toBe(
      "run-19",
    );
    expect(settledAssistantRun({ latestRunId: "run-19", status: "failed" }, "run-18")).toBe(
      "run-19",
    );
  });
});

describe("operator brief", () => {
  const brief = NodeFS.readFileSync(new URL("./operator-brief.md", import.meta.url), "utf8");

  it("points the assistant at past lessons and keeps health data to direct answers", () => {
    expect(brief).toContain("`corpus_search`");
    expect(brief).toMatch(/health_window.*only when I ask about my health/s);
    expect(brief).toContain("Never put health data in another chat, a swarm part");
  });

  it("has JEV pick what a text means and asks when JEV isn't sure", () => {
    expect(brief).toContain("call `jev_decide`");
    expect(brief).toMatch(/below 0\.80, or within 0\.20/);
    expect(brief).toContain("Never send JEV health data");
  });
});

describe("isStatusQuestion", () => {
  it("recognizes natural status questions and leaves follow-ups alone", () => {
    expect(isStatusQuestion("status")).toBe(true);
    expect(isStatusQuestion("What tasks are you running right now")).toBe(true);
    expect(isStatusQuestion("what's running?")).toBe(true);
    expect(isStatusQuestion("Anything waiting on me?")).toBe(true);
    expect(isStatusQuestion("how many agents are running right now")).toBe(true);
    expect(isStatusQuestion("Can you help me see what's running on my IDE")).toBe(true);
    expect(isStatusQuestion("Can you help me see what’s running on my IDE")).toBe(true);
    expect(isStatusQuestion("what's being worked on")).toBe(true);
    expect(isStatusQuestion("what's left to do")).toBe(true);
    expect(isStatusQuestion("what needs me")).toBe(true);
    expect(isStatusQuestion("what are you working on")).toBe(true);
    expect(isStatusQuestion("What's in motion right now?")).toBe(true);
    expect(isStatusQuestion("what about the second one?")).toBe(false);
    expect(isStatusQuestion("is that done yet")).toBe(false);
    expect(isStatusQuestion("merge 88")).toBe(false);
    expect(isStatusQuestion("please help me fix the login page")).toBe(false);
  });
});

describe("reactions", () => {
  const message = {
    type: "new-message",
    data: {
      guid: "m-like",
      text: "Liked “Hey”",
      isFromMe: false,
      associated_message_type: 2001,
      associated_message_guid: "m-1",
      handle: { address: "+15555550123" },
      chats: [{ guid: "iMessage;-;+15555550123" }],
    },
  };

  it("ignores tapbacks, emoji reactions and reaction events, with no reply", () => {
    expect(isReactionMessage(message.data, message.type)).toBe(true);
    expect(incomingFromWebhook(message)).toBeUndefined();
    expect(
      incomingFromWebhook({
        ...message,
        data: { ...message.data, associated_message_type: 2000, text: "Loved “Hey”" },
      }),
    ).toBeUndefined();
    expect(
      incomingFromWebhook({
        ...message,
        data: {
          ...message.data,
          associated_message_type: undefined,
          associatedMessageType: 2003,
          text: "Laughed at “Hey”",
        },
      }),
    ).toBeUndefined();
    expect(
      incomingFromWebhook({
        type: "new-reaction",
        data: { ...message.data, associated_message_type: undefined, text: "👍" },
      }),
    ).toBeUndefined();
    expect(
      incomingFromWebhook({
        ...message,
        data: { ...message.data, associated_message_type: 0, text: "what's running?" },
      })?.text,
    ).toBe("what's running?");
  });
});

describe("stripMarkdown and splitPlainTexts", () => {
  it("strips markdown links, t3-thread URIs and emphasis, leaving the words", () => {
    expect(
      stripMarkdown("See [Texting assistant](t3-thread://v2/abc?mcp:foo) and **the login page**."),
    ).toBe("See Texting assistant and the login page.");
    expect(stripMarkdown("Read https://example.com/pr/1 please").replace(/ +/g, " ")).toBe(
      "Read please",
    );
  });

  it("splits a status answer into separate texts on --- or a blank line", () => {
    const source = [
      "The swarm sidebar fix is rebuilding the app.",
      "",
      "Two agents are running right now.",
      "---",
      "Nothing is waiting on you.",
    ].join("\n");
    expect(splitPlainTexts(source)).toEqual([
      "The swarm sidebar fix is rebuilding the app.",
      "Two agents are running right now.",
      "Nothing is waiting on you.",
    ]);
    expect(
      splitPlainTexts(
        "[Texting assistant](t3-thread://v2/abc)\n\n**Two agents** are running right now.",
      ),
    ).toEqual(["Texting assistant", "Two agents are running right now."]);
  });
});

describe("natural status texts and live IDE state", () => {
  const threads = [
    {
      threadId: "t-1",
      title: "Swarm sidebar fix",
      projectId: "p-ide",
      status: "running",
      goal: "rebuilding the app",
    },
    {
      threadId: "t-2",
      title: "Texting assistant",
      projectId: "p-ide",
      status: "running",
    },
    {
      threadId: "t-3",
      title: "Login page",
      projectId: "p-app",
      status: "waiting",
    },
    {
      threadId: "t-done",
      title: "Old work",
      status: "completed",
    },
  ];

  it("lists running work, counts agents, and says what is waiting, skipping the assistant", () => {
    const state = ideStateFromThreads(threads, {
      projectNames: { "p-ide": "screddys-ide", "p-app": "app" },
      assistantThreadIds: ["t-2"],
      pending: [{ title: "Login page", need: "it needs an approval" }],
      agentCount: 3,
    });
    expect(state.threads.map((thread) => thread.title)).toEqual([
      "Swarm sidebar fix",
      "Texting assistant",
      "Login page",
    ]);
    expect(state.agentCount).toBe(1);
    const texts = naturalStatusTexts(state);
    expect(texts).toEqual([
      "One agent is running. Swarm sidebar fix in screddys-ide is rebuilding the app.",
      "Nothing you asked for has finished since the last update.",
      "Two things are left. Swarm sidebar fix is still in progress. Login page still needs to be finished.",
      "I need you to approve the Login page.",
    ]);
    expect(texts).toHaveLength(4);
    for (const text of texts) expect(hasInternalIds(text)).toBe(false);
    expect(hasContradictoryAgentCount(texts)).toBe(false);
  });

  it("includes a how-close note on running work when the ledger provides one", () => {
    const state = ideStateFromThreads(threads, {
      projectNames: { "p-ide": "screddys-ide", "p-app": "app" },
      assistantThreadIds: ["t-2"],
    });
    state.work = state.work.map((thread) =>
      thread.title === "Swarm sidebar fix" ? { ...thread, progressNote: "almost there" } : thread,
    );
    const texts = naturalStatusTexts(state);
    expect(texts[0]).toContain("almost there");
    expect(hasInternalIds(texts[0])).toBe(false);
  });
});

describe("conversation memory", () => {
  it("records turns, caps history, and summarizes older ones", () => {
    let memory = emptyConversation();
    for (let i = 1; i <= 26; i++) {
      memory = recordTurn(memory, "user", `question ${i}`, i);
      memory = recordTurn(memory, "assistant", `answer ${i}`, i);
    }
    expect(memory.turns).toHaveLength(MEMORY_MAX_TURNS);
    expect(memory.turns[0].text).toBe("question 15");
    expect(memory.summary).toContain("question 1");
    expect(memory.summary).toContain("answer 14");
    expect(memory.summary).not.toContain("question 26");
  });

  it("survives a restart from the object written to disk", () => {
    const stored = recordTurn(
      recordTurn(emptyConversation(), "user", "What tasks are you running right now", 1),
      "assistant",
      "Two agents are running right now.",
      2,
    );
    const json = JSON.stringify({ conversations: { chat: stored } });
    const loaded = loadConversation(JSON.parse(json).conversations.chat);
    expect(loaded.turns).toEqual(stored.turns);
    expect(loaded.summary).toBe(stored.summary);
  });
});

describe("operator context pack", () => {
  it("feeds recent texts and live IDE state so a follow-up can refer to them", () => {
    const ideState = ideStateFromThreads(
      [
        {
          threadId: "t-1",
          title: "Swarm sidebar fix",
          status: "running",
          goal: "rebuilding the app",
        },
        { threadId: "t-3", title: "Login page", status: "running" },
      ],
      { agentCount: 2 },
    );
    const packed = operatorMessage({
      summary: "Shawn asked about the billing swarm earlier.",
      turns: [
        { role: "user", text: "What tasks are you running right now" },
        { role: "assistant", text: "The swarm sidebar fix is rebuilding the app." },
        { role: "assistant", text: "Two agents are running right now." },
      ],
      ideState,
      userText: "what about the second one?",
    });
    expect(packed).toContain("Earlier conversation:");
    expect(packed).toContain("billing swarm");
    expect(packed).toContain("Recent texts:");
    expect(packed).toContain("Shawn: What tasks are you running right now");
    expect(packed).toContain("You: The swarm sidebar fix is rebuilding the app.");
    expect(packed).toContain("Live IDE state:");
    expect(packed).toContain("Login page");
    expect(packed).toContain("Agents running: 2");
    expect(packed).toContain("My text: what about the second one?");
    expect(packed).not.toContain("t3-thread://");
  });

  it("wraps the first operator text with the brief, context and the user's words", () => {
    const assistant = loadConfig(
      {
        blueBubblesUrl: "http://127.0.0.1:1234",
        blueBubblesPasswordFile: "/fixture/pw",
        webhookToken: "a".repeat(32),
        allowedSenders: ["+15555550123"],
        t3Command: "/t3",
        defaultProject: "/fixture/projects/app",
        operator: true,
      },
      home,
    );
    const brief = "You are my texting assistant.";
    const action = routeText(
      assistant,
      { kind: "send", message: "what's running?" },
      undefined,
      brief,
      { turns: [], ideState: ideStateFromThreads([], { agentCount: 0 }) },
    );
    expect(action?.kind).toBe("new");
    expect(action?.title).toBe("Texting assistant");
    expect(action?.message).toContain(brief);
    expect(action?.message).toContain("Live IDE state:");
    expect(action?.message).toContain("My text: what's running?");
  });
});

describe("proactive texts", () => {
  // 11:30 PM PT on Nov 30, 2026 is 2026-12-01T07:30:00Z (PST is UTC-8).
  const late = new Date("2026-12-01T07:30:00Z");
  // 7:15 AM PT is 2026-12-01T15:15:00Z.
  const morning = new Date("2026-12-01T15:15:00Z");

  it("is on by default when autopilot is on, and can be turned off", () => {
    const base = {
      blueBubblesUrl: "http://127.0.0.1:1234",
      blueBubblesPasswordFile: "/p",
      webhookToken: "a".repeat(32),
      allowedSenders: ["+15555550123"],
      t3Command: "/t3",
      defaultProject: "/repo",
      operator: true,
      autopilot: true,
    };
    expect(loadConfig(base, home).proactive).toBe(true);
    expect(loadConfig({ ...base, proactive: false }, home).proactive).toBe(false);
    expect(loadConfig({ ...base, autopilot: false, proactive: true }, home).proactive).toBe(true);
    expect(() => loadConfig({ ...base, proactive: "yes" }, home)).toThrow(/proactive/);
  });

  it("sends items that need Shawn immediately, even during quiet hours", () => {
    const waiting = { threadId: "t-2", latestRunId: "run-2", kind: "waiting", needsYou: true };
    expect(
      proactiveDecision({ enabled: true, event: waiting, now: late, alreadySent: false }),
    ).toEqual({ action: "send", reason: "needs-you" });
  });

  it("queues non-urgent events during quiet hours and flushes them in the morning", () => {
    const done = { threadId: "t-1", latestRunId: "run-2", kind: "completed" };
    expect(isQuietHours(late)).toBe(true);
    expect(isQuietHours(morning)).toBe(false);
    expect(proactiveDecision({ enabled: true, event: done, now: late })).toEqual({
      action: "queue",
      reason: "quiet-hours",
    });
    expect(proactiveDecision({ enabled: true, event: done, now: morning })).toEqual({
      action: "send",
      reason: "now",
    });
    const flushed = flushProactiveQueue(
      [{ event: done, text: "The login page just finished." }],
      morning,
    );
    expect(flushed.send).toHaveLength(1);
    expect(flushed.queue).toEqual([]);
    const held = flushProactiveQueue(
      [{ event: done, text: "The login page just finished." }],
      late,
    );
    expect(held.send).toEqual([]);
    expect(held.queue).toHaveLength(1);
  });

  it("drops events when proactive is off or the same event was already sent", () => {
    const done = { threadId: "t-1", latestRunId: "run-2", kind: "completed" };
    expect(proactiveDecision({ enabled: false, event: done, now: morning })).toEqual({
      action: "drop",
      reason: "disabled",
    });
    expect(
      proactiveDecision({ enabled: true, event: done, now: morning, alreadySent: true }),
    ).toEqual({ action: "drop", reason: "deduped" });
    expect(proactiveEventId(done)).toBe("t-1:run-2");
  });

  it("batches urgent and non-urgent events separately", () => {
    const batches = batchProactiveEvents([
      { threadId: "t-1", kind: "completed" },
      { threadId: "t-2", kind: "waiting", needsYou: true },
      { threadId: "t-3", kind: "failed" },
    ]);
    expect(
      batches.map((batch) => [batch.urgency, batch.events.map((event) => event.threadId)]),
    ).toEqual([
      ["urgent", ["t-2"]],
      ["normal", ["t-1", "t-3"]],
    ]);
  });
});

describe("runningSyncAgents", () => {
  it("counts sessions still working and ignores ones that already ended", () => {
    const now = Date.parse("2026-11-30T20:00:00Z");
    const hour = 60 * 60 * 1000;
    const events = [
      { sessionId: "a", event: "sessionStart", at: now - 30 * 60 * 1000 },
      { sessionId: "a", event: "promptSubmit", at: now - 5 * 60 * 1000 },
      { sessionId: "b", event: "sessionStart", at: now - 2 * hour },
      { sessionId: "b", event: "sessionEnd", at: now - hour },
      { sessionId: "c", event: "stop", at: now - 10 * 60 * 1000 },
    ];
    expect(runningSyncAgents(events, now)).toBe(2);
  });
});

describe("plain-language status texts", () => {
  it("rejects leftover internal IDs, links, paths and entry counts", () => {
    expect(hasInternalIds("I just completed the SCR-30 install check.")).toBe(true);
    expect(hasInternalIds("See t3-thread://v2/abc?mcp:foo for the chat.")).toBe(true);
    expect(hasInternalIds("The delegated count came back as 7 entries.")).toBe(true);
    expect(hasInternalIds("Wrote /Users/screddy/projects/SRC/screddys-ide/README.md")).toBe(true);
    expect(hasInternalIds("One agent is running. The login page is rebuilding the app.")).toBe(
      false,
    );
    expect(
      sanitizePlainText(
        "I just completed the SCR-30 install check. The delegated count came back as 7 entries and nothing was changed. See [chat](t3-thread://v2/abc) in /Users/screddy/projects/app.",
      ),
    ).not.toMatch(/SCR-\d+|t3-thread:|7 entries|\/Users\//);
  });

  it("rejects a status burst that contradicts its own agent count", () => {
    expect(
      hasContradictoryAgentCount([
        "Only this texting chat is running right now.",
        "The IDE snapshot also had 5 agents up.",
      ]),
    ).toBe(true);
    expect(
      hasContradictoryAgentCount([
        "Nothing is running right now.",
        "Five agents are running right now.",
      ]),
    ).toBe(true);
    expect(
      hasContradictoryAgentCount([
        "One agent is running. The login page is rebuilding the app.",
        "Nothing you asked for has finished since the last update.",
        "The login page is still in progress.",
        "Nothing needs you right now.",
      ]),
    ).toBe(false);
  });

  it("ignores an inflated agent count and never mentions internal checks as work", () => {
    const state = ideStateFromThreads(
      [
        { threadId: "t-assist", title: "Texting assistant", status: "running" },
        {
          threadId: "t-probe",
          title: "SCR-30 install check: delegate",
          status: "running",
        },
      ],
      { assistantThreadIds: ["t-assist"], agentCount: 5 },
    );
    expect(state.agentCount).toBe(0);
    const texts = naturalStatusTexts(state);
    expect(texts).toEqual([
      "Nothing is running right now.",
      "Nothing you asked for has finished since the last update.",
      "Nothing is left to do right now.",
      "Nothing needs you right now.",
    ]);
    for (const text of texts) expect(hasInternalIds(text)).toBe(false);
    expect(hasContradictoryAgentCount(texts)).toBe(false);
    expect(texts.join("\n")).not.toMatch(/5 agents|five agents|SCR-/i);
  });

  it("strips a ticket key from a real task but still reports the goal", () => {
    const state = ideStateFromThreads([
      {
        threadId: "t-1",
        title: "SCR-30: Login page",
        status: "running",
        goal: "rebuilding the app",
      },
    ]);
    const texts = naturalStatusTexts(state);
    expect(texts[0]).toBe("One agent is running. Login page is rebuilding the app.");
    expect(texts).toHaveLength(4);
    for (const text of texts) expect(hasInternalIds(text)).toBe(false);
    expect(hasContradictoryAgentCount(texts)).toBe(false);
  });

  it("sends the help menu only for the exact help command, never from a status-like question", () => {
    expect(parseCommand("help")).toEqual({ kind: "help" });
    expect(parseCommand("?")).toEqual({ kind: "help" });
    expect(parseCommand("Can you help me see what's running on my IDE")).toEqual({
      kind: "status",
    });
    expect(parseCommand("please help me fix the login page").kind).toBe("send");
    expect(looksLikeHelpMenu("Text me to drive Screddy:\nnew: <task> — start a thread")).toBe(true);
    expect(outgoingParts("Text me to drive Screddy:\nnew: <task> — start a thread")).toEqual([]);
    expect(
      outgoingParts("Text me to drive Screddy:\nnew: <task> — start a thread", { allowHelp: true })
        .length,
    ).toBeGreaterThan(0);
  });
});

describe("meaningful proactive events", () => {
  const morning = new Date("2026-12-01T15:15:00Z");

  it.each([
    "Grok session check (auto test)",
    "SCR-30 install check",
    "Session check",
    "Auto-test: provider login",
    "Canary deploy for the bridge",
    "Probe MCP tools",
    "Smoke test after release",
    "Health check",
    "Texting assistant",
    "texting assistant",
    "Grok texting assistant check",
    "SCR-41",
    "Grok auth check (throwaway)",
    "Autopilot loop test",
    "Throwaway: bridge restart",
    "Model routing test",
    "Bridge reply (test)",
    "Login check for Cursor",
    "Smoke run after deploy",
    "test",
    "Cloud deploy-readiness check",
  ])("treats %s as internal work", (title) => {
    expect(isInternalWork(title)).toBe(true);
    expect(isMeaningfulProactiveEvent({ kind: "completed", title, text: "All done." })).toBe(false);
  });

  it.each([
    "SCR-41 Add model switching to the iMessage bridge",
    "Fix the billing page",
    "Texting assistant onboarding copy",
    "Fix the failing billing tests",
    "Add tests for the auth flow",
    "Run the test suite and fix flaky specs",
    "Test the new checkout page on mobile",
    "Write the A/B test plan for pricing",
    "Auth: rotate the session keys",
    "Loop in Ian on the launch plan",
  ])("keeps %s as real work", (title) => {
    expect(isInternalWork(title, "Shipped the PR.")).toBe(false);
  });

  it("only treats check words in a title as internal, not in a real task's goal", () => {
    expect(isInternalWork("Billing page", "Add a health check to the deploy")).toBe(false);
  });

  it("treats install checks, probes and entry counts as internal, not user-facing work", () => {
    expect(
      isInternalWork(
        "SCR-30 install check: delegate",
        "The delegated count came back as 7 entries",
      ),
    ).toBe(true);
    expect(isInternalWork("rebuild the login page", "The login page is live")).toBe(false);
    expect(
      isMeaningfulProactiveEvent({
        kind: "completed",
        title: "SCR-30 install check: delegate",
        text: "The delegated count came back as 7 entries and nothing was changed. No pull request was part of this",
      }),
    ).toBe(false);
    expect(
      isMeaningfulProactiveEvent({
        kind: "completed",
        title: "Login page",
        text: "The login page is live.",
      }),
    ).toBe(true);
  });

  it("drops internal-check completions even after quiet hours, and never texts a help menu", () => {
    const probe = {
      threadId: "t-probe",
      latestRunId: "run-7",
      kind: "completed",
      title: "SCR-30 install check: delegate",
      text: "I just completed the SCR-30 install check. The delegated count came back as 7 entries and nothing was changed. No pull request was part of this",
    };
    expect(
      proactiveDecision({ enabled: true, event: probe, text: probe.text, now: morning }),
    ).toEqual({ action: "drop", reason: "internal" });
    expect(
      proactiveDecision({
        enabled: true,
        event: { kind: "completed", title: "Login page" },
        text: "Text me to drive Screddy:\nnew: <task> — start a thread",
        now: morning,
      }),
    ).toEqual({ action: "drop", reason: "internal" });
    const login = {
      threadId: "t-1",
      latestRunId: "run-2",
      kind: "completed",
      title: "Login page",
      text: "The login page is live.",
    };
    expect(
      proactiveDecision({ enabled: true, event: login, text: login.text, now: morning }),
    ).toEqual({
      action: "send",
      reason: "now",
    });
    const burst = naturalStatusTexts(
      applyProactiveEvent(ideStateFromThreads([]), login, login.text),
    );
    expect(burst).toHaveLength(4);
    expect(burst[0]).toBe("Nothing is running right now.");
    expect(burst[1]).toMatch(/login page/i);
    expect(burst[2]).toBe("Nothing is left to do right now.");
    expect(burst[3]).toBe("Nothing needs you right now.");
    for (const text of burst) expect(hasInternalIds(text)).toBe(false);
    expect(hasContradictoryAgentCount(burst)).toBe(false);
  });
});

describe("automated and harness chats", () => {
  it("does not treat test or harness chats as user-facing work or proactive texts", () => {
    expect(isAutomatedChat({ title: "Grok session check (auto test)" })).toBe(true);
    expect(isInternalWork("Grok session check (auto test)")).toBe(true);
    expect(
      isMeaningfulProactiveEvent({
        kind: "completed",
        title: "Grok session check (auto test)",
        text: "OK",
      }),
    ).toBe(false);
    expect(
      isMeaningfulProactiveEvent({
        kind: "completed",
        title: "Texting assistant",
        text: "I just completed starting another texting assistant.",
      }),
    ).toBe(false);
    expect(
      isAutomatedChat({
        title: "Login page",
        project: "/Users/screddy/projects/_workspace/ide-grok-fix",
      }),
    ).toBe(true);
    expect(isAutomatedChat({ title: "Login page" })).toBe(false);
    expect(
      isMeaningfulProactiveEvent({
        kind: "completed",
        title: "Login page",
        text: "The login page is live.",
      }),
    ).toBe(true);
  });

  it("does not hand test chats or extra texting-assistant threads to autopilot", () => {
    const { triggers } = autopilotChanges(
      [
        { threadId: "t-live", title: "Texting assistant", status: "completed", latestRunId: "r1" },
        { threadId: "t-clone", title: "Texting assistant", status: "completed", latestRunId: "r2" },
        {
          threadId: "t-probe",
          title: "Grok session check (auto test)",
          status: "completed",
          latestRunId: "r3",
        },
        { threadId: "t-real", title: "Login page", status: "completed", latestRunId: "r4" },
      ],
      {},
      ["t-live"],
    );
    expect(triggers.map((thread) => thread.threadId)).toEqual(["t-real"]);
  });
});

describe("log redaction", () => {
  it("never prints env values for secret-looking keys", () => {
    const env = {
      TMN_COMPOSIO_API_KEY: "composio-secret-value",
      NEBOS_OS_BEARER_TOKEN: "neb-secret-value",
      PATH: "/usr/bin",
    };
    expect(redactLogText("TMN_COMPOSIO_API_KEY=composio-secret-value leaked", env)).toBe(
      "TMN_COMPOSIO_API_KEY=<redacted> leaked",
    );
    expect(redactLogText("token neb-secret-value in a sentence", env)).not.toContain(
      "neb-secret-value",
    );
    expect(redactLogText("token neb-secret-value in a sentence", env)).toContain("<redacted>");
    expect(redactLogText('{"NEBOS_OS_BEARER_TOKEN":"neb-secret-value"}', env)).toBe(
      '{"NEBOS_OS_BEARER_TOKEN":"<redacted>"}',
    );
    expect(redactLogText("PATH=/usr/bin is fine", env)).toBe("PATH=/usr/bin is fine");
  });
});

describe("operator brief voice", () => {
  const brief = NodeFS.readFileSync(new URL("./operator-brief.md", import.meta.url), "utf8");

  it("asks for short natural split status texts with no markdown or filler", () => {
    expect(brief).toContain("line that is only ---");
    expect(brief).toMatch(/no markdown/i);
    expect(brief).toContain("[context]");
    expect(brief).toContain("what about the second one?");
    expect(brief).toContain("Don't send filler like \"Okay, I'll look into it\"");
    expect(brief).toContain("`corpus_search`");
    expect(brief).toContain("that text is the approval");
    expect(brief).toContain("text me a password, key, token, or the contents of a .env");
    expect(brief).toContain("every model is unavailable");
    expect(brief).toContain("agent-desktop");
    expect(brief).toContain("screddy-computer-use");
  });

  it("carries the same length rule as every reply and autopilot step", () => {
    expect(brief.replace(/\s+/g, " ")).toContain(SHORT_TEXT_RULE);
    expect(brief).not.toMatch(/three short sentences/i);
  });
});

describe("switching models", () => {
  const providers = [
    {
      providerInstanceId: "grok",
      driverKind: "grok",
      displayName: "Grok",
      models: [{ id: "grok-4" }, { id: "grok-code-fast", label: "Grok Code Fast" }],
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
    {
      providerInstanceId: "codex",
      driverKind: "codex",
      displayName: null,
      models: [{ id: "gpt-5-codex", label: "GPT-5 Codex" }],
      constraints: [],
    },
    {
      providerInstanceId: "cursor",
      driverKind: "cursor",
      displayName: "Cursor",
      models: [{ id: "sonnet-4.5", label: "Sonnet 4.5" }],
      constraints: ["Cursor is not signed in."],
    },
  ];
  const catalog = modelCatalog(providers);
  const pick = (query: string, current?: { provider: string; model: string }) => {
    const result = matchModel(catalog, query, current);
    return result.kind === "match" ? `${result.entry.provider}/${result.entry.model}` : result.kind;
  };

  it("reads every provider and model the server lists, with friendly names", () => {
    expect(catalog.map((entry) => `${entry.provider}/${entry.model}`)).toEqual([
      "grok/grok-4",
      "grok/grok-code-fast",
      "claudeAgent/claude-sonnet-4-5",
      "claudeAgent/claude-opus-4-1",
      "codex/gpt-5-codex",
      "cursor/sonnet-4.5",
    ]);
    expect(modelDisplayName(catalog[2])).toBe("Claude Sonnet 4.5");
    expect(modelDisplayName(catalog[0])).toBe("Grok 4");
    expect(catalog[4].providerName).toBe("Codex");
    expect(modelDisplayName(catalog[5])).toBe("Cursor Sonnet 4.5");
  });

  it("matches providers, models and display names without caring about case or typos", () => {
    expect(pick("claude")).toBe("claudeAgent/claude-sonnet-4-5");
    expect(pick("CLAUDE", { provider: "claudeAgent", model: "claude-opus-4-1" })).toBe(
      "claudeAgent/claude-opus-4-1",
    );
    expect(pick("grok")).toBe("grok/grok-4");
    expect(pick("opus")).toBe("claudeAgent/claude-opus-4-1");
    expect(pick("claude opus")).toBe("claudeAgent/claude-opus-4-1");
    expect(pick("claude-sonnet-4-5")).toBe("claudeAgent/claude-sonnet-4-5");
    expect(pick("Grok Code Fast")).toBe("grok/grok-code-fast");
    expect(pick("codex")).toBe("codex/gpt-5-codex");
    expect(pick("gpt 5")).toBe("codex/gpt-5-codex");
    expect(pick("llama")).toBe("none");
  });

  it("skips providers that can't run right now, and says what's close or available", () => {
    // Only Cursor has a bare "sonnet-4.5", but Cursor isn't signed in.
    expect(pick("sonnet")).toBe("claudeAgent/claude-sonnet-4-5");
    const typo = matchModel(catalog, "claud");
    expect(typo.kind).toBe("match");
    const near = matchModel(catalog, "clade opsu");
    expect(modelMatchText(near, catalog)).toBe(
      "I couldn't find that model. Did you mean Claude Opus 4.1?",
    );
    expect(modelMatchText(matchModel(catalog, "llama"), catalog)).toBe(
      "I couldn't find that model. You can use Grok, Claude, Codex or Cursor. Text models for the full list.",
    );
  });

  it("asks which one when a name fits several providers", () => {
    const shared = modelCatalog([providers[1], { ...providers[3], constraints: [] }]);
    const result = matchModel(shared, "sonnet");
    expect(result.kind).toBe("ambiguous");
    expect(modelMatchText(result, shared)).toBe(
      "Did you mean Claude Sonnet 4.5 or Cursor Sonnet 4.5?",
    );
  });

  it("lists models in plain text with the current one marked", () => {
    const text = modelsListText(catalog, { provider: "grok", model: "grok-4" });
    expect(text).toContain("You're on Grok 4.");
    expect(text).toContain("Grok: grok-4 (current), Grok Code Fast");
    expect(text).toContain("Cursor (not ready right now): Sonnet 4.5");
    expect(text).toContain("use claude");
    expect(hasInternalIds(text)).toBe(false);
  });

  it("switches in place on the same provider and starts a new thread across providers", () => {
    const grok = { provider: "grok", model: "grok-4" };
    expect(switchPlan(grok, { provider: "grok", model: "grok-4" })).toBe("same");
    expect(switchPlan(grok, { provider: "grok", model: "grok-code-fast" })).toBe("configure");
    expect(switchPlan(grok, { provider: "claudeAgent", model: "claude-sonnet-4-5" })).toBe(
      "newThread",
    );
    expect(switchPlan(undefined, grok)).toBe("newThread");
    expect(switchedText(catalog[2], true)).toBe(
      "Switched to Claude Sonnet 4.5. I carried over what we were talking about.",
    );
  });

  it("opens the new thread with the brief and a summary of the recent conversation", () => {
    const turns = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      text: `turn ${index}`,
    }));
    const message = handoffMessage({
      brief: "You are Shawn's assistant.",
      summary: "Earlier we fixed the login page.",
      turns,
      from: "Grok grok-4",
      to: "Claude Sonnet 4.5",
    });
    expect(message.startsWith("You are Shawn's assistant.")).toBe(true);
    expect(message).toContain("from Grok grok-4 to you (Claude Sonnet 4.5)");
    expect(message).toContain("Earlier we fixed the login page.");
    expect(message).toContain("turn 19");
    expect(message).not.toContain("turn 7\n");
    expect(message).toContain("Reply with only NONE");
    const answering = handoffMessage({ turns, userText: "what's next?", to: "Claude" });
    expect(answering.endsWith("My text: what's next?")).toBe(true);
  });

  it("offers the first usable other provider after a failure", () => {
    expect(fallbackModel(catalog, "grok")?.provider).toBe("claudeAgent");
    expect(fallbackModel(catalog, "claudeAgent")?.provider).toBe("grok");
    expect(fallbackModel(modelCatalog([providers[0]]), "grok")).toBeUndefined();
  });

  it("lists every other usable model, other providers first", () => {
    expect(
      availableAlternatives(catalog, { provider: "grok", model: "grok-4" }).map(
        (entry) => `${entry.provider}/${entry.model}`,
      ),
    ).toEqual(["claudeAgent/claude-sonnet-4-5", "codex/gpt-5-codex", "grok/grok-code-fast"]);
    expect(allUnavailableText()).toMatch(/none of them are available/);
  });

  it("hears a request for any working model, and leaves a named model alone", () => {
    expect(asksForAnyAvailableModel("switch it to another model that is available")).toBe(true);
    expect(asksForAnyAvailableModel("switch to another available model")).toBe(true);
    expect(asksForAnyAvailableModel("use a model that works")).toBe(true);
    expect(asksForAnyAvailableModel("use claude")).toBe(false);
    expect(asksForAnyAvailableModel("switch to cursor")).toBe(false);
    expect(asksForAnyAvailableModel("try the other one")).toBe(false);
    expect(
      asksForAnyAvailableModel("switch", "Opus 5.5 isn't available in Screddy right now."),
    ).toBe(true);
    expect(asksForAnyAvailableModel("switch", "You're on Grok 4.")).toBe(false);
    expect(asksForAnyAvailableModel("switch", allUnavailableText())).toBe(false);
  });

  it("lists the new commands in help", () => {
    expect(HELP_TEXT).toContain("models");
    expect(HELP_TEXT).toContain("use <model or provider>");
  });
});

describe("plain-English errors", () => {
  it.each([
    ["Authentication required", "auth"],
    ["session/load returned 'Authentication required'", "auth"],
    ["Your session has expired. Please log in again.", "auth"],
    ["HTTP 401 Unauthorized", "auth"],
    ["Rate limit exceeded, retry after 30s", "rateLimit"],
    ["429 Too Many Requests", "rateLimit"],
    ["The request timed out after 600000ms", "timeout"],
    ["Thread thread-123 not found", "unknownThread"],
    ["'abc' is not a thread id.", "unknownThread"],
    ["Provider grok is not installed", "unavailable"],
    ["connect ECONNREFUSED 127.0.0.1:3773", "unavailable"],
    ["Something odd happened", "other"],
  ])("%s is %s", (detail, kind) => {
    expect(classifyFailure(detail)).toBe(kind);
  });

  it("names the provider and offers the best other one", () => {
    expect(
      friendlyFailureText("auth", { provider: "Grok", alternative: "Claude Sonnet 4.5" }),
    ).toBe("Grok needs you to sign in again in Screddy. Want me to switch to Claude Sonnet 4.5?");
    expect(friendlyFailureText("rateLimit", { provider: "Grok", alternative: "Claude" })).toBe(
      "Grok hit its usage limit for now. Want me to switch to Claude?",
    );
    expect(friendlyFailureText("timeout", { provider: "Grok" })).toBe(
      "Grok took too long to answer. Try again in a bit.",
    );
    expect(friendlyFailureText("unavailable", { provider: "Grok", alternative: "Claude" })).toBe(
      "Grok isn't available in Screddy right now. Want me to switch to Claude?",
    );
    expect(friendlyFailureText("unknownThread")).toBe(
      "I lost track of our chat in Screddy, so your next text starts a fresh one.",
    );
  });

  it.each(["yes", "Yes!", "switch", "yes please", "ok switch", "sure", "go ahead"])(
    "%s accepts the switch offer",
    (text) => {
      expect(isSwitchConfirmation(text)).toBe(true);
    },
  );

  it.each(["no", "use grok", "yes but first check the login page", "what?"])(
    "%s does not accept the switch offer",
    (text) => {
      expect(isSwitchConfirmation(text)).toBe(false);
    },
  );

  it("reads the autoFallback flag, off by default", () => {
    expect(config.autoFallback).toBe(false);
    const raw = {
      blueBubblesUrl: "http://127.0.0.1:1234",
      blueBubblesPasswordFile: "/fixture/pw",
      webhookToken: "a".repeat(32),
      allowedSenders: ["+15555550123"],
      defaultProject: "/fixture/projects/app",
    };
    expect(loadConfig({ ...raw, autoFallback: true }, home).autoFallback).toBe(true);
    expect(() => loadConfig({ ...raw, autoFallback: "yes" }, home)).toThrow(/autoFallback/);
  });
});

describe("the operator chat stays out of work reports", () => {
  // A thread the bridge made after a model switch, before its title synced: only the registry knows it.
  const operatorIds = ["op-grok", "op-claude"];
  const threads = [
    {
      threadId: "op-grok",
      title: "Texting assistant",
      status: "running",
      goal: "Chat with Shawn about the login page",
    },
    {
      threadId: "op-claude",
      title: "Untitled thread",
      status: "waiting",
      goal: "Shawn's private texts",
    },
    { threadId: "old-op", title: "Texting assistant", status: "waiting" },
    {
      threadId: "w-1",
      title: "Billing page",
      status: "running",
      goal: "shipping the billing page",
    },
  ];

  it("recognises operator threads by registry or by title", () => {
    expect(isOperatorThread(threads[0], [])).toBe(true);
    expect(isOperatorThread(threads[1], operatorIds)).toBe(true);
    expect(isOperatorThread(threads[1], [])).toBe(false);
    expect(isOperatorThread(threads[2], [])).toBe(true);
    expect(isOperatorThread(threads[3], operatorIds)).toBe(false);
  });

  it("leaves every operator thread out of status digests and the agent count", () => {
    const state = ideStateFromThreads(threads, {
      assistantThreadIds: operatorIds,
      pending: [{ title: "Texting assistant", need: "it's waiting for you" }],
      finished: [{ title: "Texting assistant", outcome: "Talked about the login page" }],
    });
    expect(state.work.map((thread) => thread.threadId)).toEqual(["w-1"]);
    expect(state.agentCount).toBe(1);
    const texts = naturalStatusTexts(state).join("\n");
    expect(texts).toContain("Billing page");
    expect(texts).not.toMatch(/texting assistant|login page|private texts/i);
    const pack = formatIdeState(state);
    expect(pack).not.toMatch(/- Texting assistant|private texts|Untitled thread/);
  });

  it("drops proactive wrap-ups about the operator chat", () => {
    for (const title of ["Texting assistant", "Grok texting assistant check"]) {
      expect(
        isMeaningfulProactiveEvent({ kind: "completed", title, text: "Shawn asked about lunch." }),
      ).toBe(false);
    }
  });

  it("never wakes the assistant for any operator thread", () => {
    const list = threads.map((thread) => ({
      ...thread,
      status: "completed",
      latestRunId: "run-2",
      settled: false,
      snoozed: false,
    }));
    const seen = Object.fromEntries(list.map((thread) => [thread.threadId, "run-1"]));
    const next = autopilotChanges(list, seen, operatorIds);
    expect(next.triggers.map((trigger) => trigger.threadId)).toEqual(["w-1"]);
  });
});
