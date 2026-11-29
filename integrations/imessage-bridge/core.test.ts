import { describe, expect, it } from "vitest";

import {
  incomingFromWebhook,
  isAllowedSender,
  keyedQueue,
  loadConfig,
  parseCommand,
  replyFromRun,
  threadArgs,
} from "./core.mjs";

const home = "/Users/me";
const config = loadConfig(
  {
    blueBubblesUrl: "http://127.0.0.1:1234",
    blueBubblesPasswordFile: "/Users/me/.screddys-ide/bluebubbles-password",
    webhookToken: "a".repeat(32),
    allowedSenders: ["+1 (555) 555-0123", "Me@iCloud.com"],
    t3Command: "/Applications/Screddy.app/Contents/Resources/t3",
    defaultProject: "/Users/me/projects/app",
    projects: { nebos: "/Users/me/projects/nebos" },
  },
  home,
);

describe("loadConfig", () => {
  it("fills defaults and expands the base dir", () => {
    expect(config.baseDir).toBe("/Users/me/.screddys-ide");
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
    expect(loadConfig(withoutCommand, home).t3Command).toEqual(["/Users/me/.screddys-ide/bin/t3"]);
    expect(() => loadConfig({ ...valid, defaultProject: "repo" }, home)).toThrow(/defaultProject/);
    expect(() => loadConfig({ ...valid, listenHost: "0.0.0.0" }, home)).toThrow(/listenHost/);
    expect(() => loadConfig({ ...valid, listenPort: "4319" }, home)).toThrow(/listenPort/);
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
      "/Users/me/projects/nebos",
      "-",
      "--wait",
      "--json",
      "--base-dir",
      "/Users/me/.screddys-ide",
      "--log-level",
      "error",
    ]);
    expect(threadArgs(config, { kind: "new", project: undefined, message: "hi" })[2]).toBe(
      "/Users/me/projects/app",
    );
    expect(threadArgs(config, { kind: "new", project: "NEBOS", message: "hi" })[2]).toBe(
      "/Users/me/projects/nebos",
    );
    expect(threadArgs(config, { kind: "send", threadId: "t-1", message: "hi" })).toEqual([
      "thread",
      "send",
      "t-1",
      "-",
      "--wait",
      "--json",
      "--base-dir",
      "/Users/me/.screddys-ide",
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
