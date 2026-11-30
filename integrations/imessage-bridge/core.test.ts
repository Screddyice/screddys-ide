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
    ).toEqual({ threadId: "t-1", text: "The run stopped (failed): Out of credits" });
    expect(
      replyFromRun(run(1, null, "No running T3 Code server uses /x. Start T3 Code.\n")),
    ).toEqual({
      threadId: undefined,
      text: "Screddy couldn't run that: No running T3 Code server uses /x. Start T3 Code.",
    });
  });

  it("shortens long replies", () => {
    const long = "x".repeat(5000);
    const { text } = replyFromRun(
      run(0, { threadId: "t", runId: "r", status: "completed", reply: long, error: null }),
    );
    expect(text.length).toBeLessThan(4100);
    expect(text.endsWith("Open Screddy for the rest.")).toBe(true);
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
    expect(routeText(assistant, parseCommand("what's waiting on me?"), undefined, brief)).toEqual({
      kind: "new",
      project: undefined,
      title: "Texting assistant",
      message: "You are my texting assistant.\n\n---\n\nMy text: what's waiting on me?",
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

  it("tells the assistant which chat finished and how to answer", () => {
    const note = autopilotNote({ threadId: "t-1", title: "Login page", status: "completed" });
    expect(note).toContain('"Login page" (t-1)');
    expect(note).toContain("NONE");
    expect(note).toContain("ASK");
    expect(note).toContain("DONE");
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
    expect(autopilotText("Sent it the next step.")).toBe("Sent it the next step.");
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
