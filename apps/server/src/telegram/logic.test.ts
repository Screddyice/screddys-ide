import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_TELEGRAM_CONFIG,
  HELP_TEXT,
  TELEGRAM_TEXT_LIMIT,
  addAllowed,
  answerForQuestion,
  claimNotice,
  confirmPairing,
  decideInbound,
  isAllowedSender,
  isStockT3Home,
  looksLikeBotToken,
  parseCommand,
  parseTelegramConfig,
  presentAgentText,
  redactSecrets,
  removeAllowed,
  requestNotice,
  runNotice,
  shouldNotifyThread,
  threadPointer,
  type InboundSender,
  type TelegramConfig,
} from "./logic.ts";

const shawn: InboundSender = { userId: 42, chatId: 42, name: "Shawn" };
const stranger: InboundSender = { userId: 99, chatId: 99, name: "Pat" };

const allowedConfig = (overrides: Partial<TelegramConfig> = {}): TelegramConfig => ({
  ...EMPTY_TELEGRAM_CONFIG,
  allowed: [{ userId: 42, chatId: 42, label: "Shawn" }],
  ...overrides,
});

describe("allowlist", () => {
  it("ignores anyone who is not the configured user and chat", () => {
    const config = allowedConfig();
    expect(isAllowedSender(config, shawn)).toBe(true);
    expect(isAllowedSender(config, { userId: 42, chatId: 7 })).toBe(false);
    expect(isAllowedSender(config, stranger)).toBe(false);
    expect(decideInbound(config, stranger, "/threads", 1_000, "ABCDEF")).toEqual({
      action: "ignore",
    });
    expect(decideInbound(config, stranger, "approve", 1_000, "ABCDEF")).toEqual({
      action: "ignore",
    });
    expect(decideInbound(EMPTY_TELEGRAM_CONFIG, stranger, "hello", 1_000, "ABCDEF")).toEqual({
      action: "ignore",
    });
  });

  it("gives an unknown /start a one-time code and confirms it in settings", () => {
    const paired = decideInbound(EMPTY_TELEGRAM_CONFIG, shawn, "/start", 5_000, "H4K2NP");
    expect(paired.action).toBe("pair");
    if (paired.action !== "pair") return;
    expect(paired.reply).toContain("H4K2NP");
    expect(paired.reply).not.toContain("bot");
    expect(paired.config.allowed).toEqual([]);
    expect(paired.config.pending).toEqual([
      expect.objectContaining({ userId: 42, chatId: 42, code: "H4K2NP", name: "Shawn" }),
    ]);

    const expired = confirmPairing(paired.config, "H4K2NP", paired.config.pending[0]!.expiresAt);
    expect(expired.ok).toBe(false);
    const confirmed = confirmPairing(paired.config, "h4k2np", 5_000);
    expect(confirmed.ok).toBe(true);
    if (!confirmed.ok) return;
    expect(confirmed.user).toEqual({ userId: 42, chatId: 42, label: "Shawn" });
    expect(isAllowedSender(confirmed.config, shawn)).toBe(true);
    expect(decideInbound(confirmed.config, stranger, "/start extra", 5_000, "ZZZZZZ").action).toBe(
      "pair",
    );
    expect(decideInbound(confirmed.config, stranger, "/projects", 5_000, "ZZZZZZ")).toEqual({
      action: "ignore",
    });
  });

  it("adds and removes an allowed id without keeping a token", () => {
    const added = addAllowed(EMPTY_TELEGRAM_CONFIG, { userId: 7, chatId: -100, label: "home" });
    expect(removeAllowed(added, 7).allowed).toEqual([]);
    const parsed = parseTelegramConfig(
      { token: "123456789:ABCDEFghij-klmnopqrstuv", allowed: added.allowed, updateOffset: 4 },
      0,
    );
    expect(parsed.embeddedToken).toBe("123456789:ABCDEFghij-klmnopqrstuv");
    expect(JSON.stringify(parsed.config)).not.toContain("ABCDEFghij");
    expect(parsed.config.updateOffset).toBe(4);
    expect(parsed.config.allowed).toEqual(added.allowed);
  });

  it("stays off for the stock T3 home and redacts a bot token", () => {
    expect(isStockT3Home("/Users/shawn/.t3", "/Users/shawn")).toBe(true);
    expect(isStockT3Home("/Users/shawn/.screddys-ide", "/Users/shawn")).toBe(false);
    expect(isStockT3Home("/work/screddys-ide/.t3", "/Users/shawn")).toBe(false);
    const token = "123456789:ABCDEFghij-klmnopqrstuv";
    expect(looksLikeBotToken(token)).toBe(true);
    expect(looksLikeBotToken("not-a-token")).toBe(false);
    expect(redactSecrets(`failed https://api.telegram.org/bot${token}/getUpdates`, [token])).toBe(
      "failed https://api.telegram.org/bot[redacted]/getUpdates",
    );
  });
});

describe("command parsing", () => {
  const command = (text: string, pending?: { kind: "approval" | "user_input" }) => {
    const decision = decideInbound(allowedConfig(), shawn, text, 0, "ABCDEF", pending ?? null);
    return decision.action === "command" ? decision.command : decision.action;
  };

  it("parses project, thread, follow-up, stop, and approval commands", () => {
    expect(parseCommand("/projects")).toEqual({ type: "projects" });
    expect(parseCommand("/threads@ScreddyBot")).toEqual({ type: "threads" });
    expect(parseCommand('/new "Screddy IDE" fix the login')).toEqual({
      type: "new",
      project: "Screddy IDE",
      prompt: "fix the login",
    });
    expect(parseCommand("/new screddys-ide fix the login")).toEqual({
      type: "new",
      project: "screddys-ide",
      prompt: "fix the login",
    });
    expect(parseCommand("/send thread-1 please continue")).toEqual({
      type: "send",
      thread: "thread-1",
      message: "please continue",
    });
    expect(parseCommand("/stop thread-1")).toEqual({ type: "stop", thread: "thread-1" });
    expect(parseCommand("/approve")).toEqual({ type: "approve" });
    expect(parseCommand("/deny thread-9")).toEqual({ type: "deny", thread: "thread-9" });
    expect(parseCommand("/answer use the blue one")).toEqual({
      type: "answer",
      text: "use the blue one",
    });
    expect(parseCommand("/new only-project")).toEqual({
      type: "unknown",
      text: "/new only-project",
    });
    expect(command("/help")).toEqual({ type: "help" });
    expect(HELP_TEXT).toContain("/stop");
  });

  it("treats a plain reply as the pending approval or question", () => {
    expect(command("yes", { kind: "approval" })).toEqual({ type: "approve" });
    expect(command("decline", { kind: "approval" })).toEqual({ type: "deny" });
    expect(command("ship it", { kind: "user_input" })).toEqual({
      type: "answer",
      text: "ship it",
    });
    expect(command("hello")).toEqual({ type: "unknown", text: "hello" });
    expect(
      answerForQuestion(
        {
          id: "color",
          question: "Which color?",
          options: [
            { label: "Blue", value: "blue" },
            { label: "Red", value: "red" },
          ],
        },
        "2",
      ),
    ).toBe("red");
  });
});

describe("notification triggers", () => {
  it("notifies when a listed thread finishes or needs input, once", () => {
    expect(runNotice("completed")).toBe("finished");
    expect(runNotice("failed")).toBe("finished");
    expect(runNotice("interrupted")).toBe("finished");
    expect(runNotice("running")).toBeNull();
    expect(runNotice("waiting")).toBeNull();
    expect(requestNotice({ status: "pending", kind: "user_input" })).toBe("user_input");
    expect(requestNotice({ status: "pending", kind: "command" })).toBe("approval");
    expect(requestNotice({ status: "pending", kind: "permission" })).toBe("approval");
    expect(requestNotice({ status: "resolved", kind: "user_input" })).toBeNull();
    expect(requestNotice({ status: "pending", kind: "auth_refresh" })).toBeNull();
    expect(shouldNotifyThread({ listed: true, archived: false, internal: false })).toBe(true);
    expect(shouldNotifyThread({ listed: false, archived: false, internal: false })).toBe(false);
    expect(shouldNotifyThread({ listed: true, archived: true, internal: false })).toBe(false);
    expect(shouldNotifyThread({ listed: true, archived: false, internal: true })).toBe(false);

    const seen = new Set<string>();
    expect(claimNotice(seen, "run:1")).toBe(true);
    expect(claimNotice(seen, "run:1")).toBe(false);
    expect(claimNotice(seen, "request:9")).toBe(true);
  });

  it("truncates a long reply and points at the thread", () => {
    const pointer = threadPointer("thread-7");
    const body = `${"alpha ".repeat(2000)}END`;
    const shown = presentAgentText(body, pointer);
    expect(shown.length).toBeLessThanOrEqual(TELEGRAM_TEXT_LIMIT);
    expect(shown).toContain("…");
    expect(shown).toContain(pointer);
    expect(shown.endsWith("END")).toBe(false);
    expect(presentAgentText("short reply", pointer)).toBe(`short reply\n\n${pointer}`);
  });
});
