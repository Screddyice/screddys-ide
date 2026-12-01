import {
  CommandId,
  isListedThreadLineage,
  MessageId,
  type OrchestrationV2DomainEvent,
  RuntimeRequestId,
  type OrchestrationV2TurnItem,
  type TelegramAllowInput,
  type TelegramBridgeStatus,
  ThreadId,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { randomUuidV4 } from "@t3tools/provider-core/server/randomUuid";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Random from "effect/Random";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isInternalThreadTitle } from "../selfPrompt/threadSelfPrompt.ts";
import { forkParked } from "../serverActivation.ts";
import { callTelegram, readBotUsername, readUpdates, type TelegramInbound } from "./api.ts";
import {
  addAllowed,
  answerForQuestion,
  claimNotice,
  confirmPairing,
  decideInbound,
  formatQuestion,
  HELP_TEXT,
  type InboundDecision,
  looksLikeBotToken,
  pairingCode,
  presentAgentText,
  redactSecrets,
  removeAllowed,
  requestNotice,
  runNotice,
  shouldNotifyThread,
  threadPointer,
  type QuestionShape,
  type TelegramCommand,
  type TelegramConfig,
} from "./logic.ts";
import {
  createTokenStore,
  openPollerLock,
  pollerLockPath,
  readTelegramFiles,
  stockHomeBlocked,
  tokenFingerprint,
  writeTelegramConfig,
  type TokenStore,
} from "./store.ts";

interface Remembered {
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly kind: "approval" | "user_input";
}

function clip(text: string, token: string | null): string {
  return redactSecrets(text, token ? [token] : []).slice(0, 500);
}

function failureText(cause: Cause.Cause<unknown>, token: string | null): string {
  const squashed = Cause.squash(cause);
  const message = squashed instanceof Error ? squashed.message : String(squashed);
  return clip(message || "That didn't work.", token);
}

const freshCommandId = Effect.map(randomUuidV4, (id) => CommandId.make(`telegram:${id}`));
const freshMessageId = Effect.map(randomUuidV4, (id) => MessageId.make(`telegram:${id}`));
const freshThreadId = Effect.map(randomUuidV4, (id) => ThreadId.make(`telegram:${id}`));

function matchBy<T extends { readonly id: string; readonly title: string }>(
  rows: ReadonlyArray<T>,
  query: string,
):
  | { readonly kind: "one"; readonly row: T }
  | { readonly kind: "none" }
  | { readonly kind: "many"; readonly rows: ReadonlyArray<T> } {
  const needle = query.trim().toLowerCase();
  const exact = rows.find((row) => row.id === query.trim());
  if (exact) return { kind: "one", row: exact };
  const titled = rows.filter((row) => row.title.toLowerCase() === needle);
  if (titled.length === 1) return { kind: "one", row: titled[0]! };
  const partial = rows.filter(
    (row) => row.title.toLowerCase().includes(needle) || row.id.toLowerCase().startsWith(needle),
  );
  if (partial.length === 1) return { kind: "one", row: partial[0]! };
  if (partial.length === 0) return { kind: "none" };
  return { kind: "many", rows: partial.slice(0, 8) };
}

function questionsOf(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  requestId: RuntimeRequestId,
): ReadonlyArray<QuestionShape> {
  const item = items.find(
    (candidate) => candidate.type === "user_input_request" && candidate.requestId === requestId,
  );
  if (item?.type !== "user_input_request") return [];
  return item.questions.map((question) => ({
    id: question.id,
    question: question.question,
    options: question.options.map((option) =>
      option.value === undefined
        ? { label: option.label }
        : { label: option.label, value: option.value },
    ),
  }));
}

function approvalText(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  requestId: RuntimeRequestId,
): string {
  const item = items.find(
    (candidate) => candidate.type === "approval_request" && candidate.requestId === requestId,
  );
  if (item?.type !== "approval_request") return "Approval needed.";
  return item.prompt ?? item.reason ?? item.requestKind;
}

export class TelegramBridge extends Context.Service<
  TelegramBridge,
  {
    readonly status: Effect.Effect<TelegramBridgeStatus>;
    readonly saveToken: (token: string) => Effect.Effect<TelegramBridgeStatus>;
    readonly confirmPairingCode: (code: string) => Effect.Effect<TelegramBridgeStatus>;
    readonly allow: (input: TelegramAllowInput) => Effect.Effect<TelegramBridgeStatus>;
    readonly removeAllowedUser: (userId: number) => Effect.Effect<TelegramBridgeStatus>;
  }
>()("t3/telegram/TelegramBridge") {}

const make = Effect.gen(function* () {
  const serverConfig = yield* ServerConfig.ServerConfig;
  const projects = yield* ProjectService.ProjectService;
  const threads = yield* ThreadManagement.ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const settingsService = yield* ServerSettings.ServerSettingsService;
  const providers = yield* ProviderRegistry.ProviderRegistry;
  const baseDir = serverConfig.baseDir;
  const blocked = stockHomeBlocked(baseDir);
  const platform = yield* HostProcess.Platform;
  const store: TokenStore = createTokenStore(baseDir, platform);
  const lock = openPollerLock(pollerLockPath(baseDir));
  const remembered = new Map<number, Remembered>();
  const seenNotices = new Set<string>();
  const loaded = blocked
    ? {
        config: { allowed: [], pending: [], updateOffset: 0, tokenFingerprint: null },
        embeddedToken: null,
      }
    : readTelegramFiles(baseDir, DateTime.toEpochMillis(yield* DateTime.now));
  if (!blocked && loaded.embeddedToken) {
    if (looksLikeBotToken(loaded.embeddedToken)) store.write(loaded.embeddedToken);
    writeTelegramConfig(baseDir, loaded.config);
  }
  const configRef = yield* Ref.make<TelegramConfig>(loaded.config);
  const configured = yield* Ref.make(!blocked && store.read() !== null);
  const polling = yield* Ref.make(false);
  const holding = yield* Ref.make(false);
  const lastError = yield* Ref.make<string | null>(
    blocked ? "Telegram stays off for the stock T3 Code home (~/.t3)." : null,
  );
  const note = yield* Ref.make<string | null>(null);
  const username = yield* Ref.make<string | null>(null);

  const writes = yield* Semaphore.make(1);
  const exclusive = <A>(
    use: (config: TelegramConfig) => {
      readonly config: TelegramConfig;
      readonly value: A;
    },
  ) =>
    writes.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* Ref.get(configRef);
        const result = use(current);
        yield* Ref.set(configRef, result.config);
        if (!blocked) writeTelegramConfig(baseDir, result.config);
        return result.value;
      }),
    );

  const status: TelegramBridge["Service"]["status"] = Effect.gen(function* () {
    const config = yield* Ref.get(configRef);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    return {
      configured: yield* Ref.get(configured),
      polling: yield* Ref.get(polling),
      botUsername: yield* Ref.get(username),
      lastError: yield* Ref.get(lastError),
      note: yield* Ref.get(note),
      allowed: config.allowed.map((entry) => ({ ...entry })),
      pendingPairings: config.pending
        .filter((entry) => entry.expiresAt > now)
        .map((entry) => ({ ...entry })),
      blockedReason: blocked ? ("stock-t3-home" as const) : null,
    };
  });

  const saveToken: TelegramBridge["Service"]["saveToken"] = Effect.fn("TelegramBridge.saveToken")(
    function* (token: string) {
      if (blocked) {
        yield* Ref.set(note, "This home belongs to stock T3 Code, so the bridge stays off.");
        return yield* status;
      }
      const trimmed = token.trim();
      if (!trimmed) {
        store.clear();
        yield* Ref.set(configured, false);
        yield* Ref.set(username, null);
        yield* Ref.set(note, "Removed the bot token. The bridge is off.");
        return yield* status;
      }
      if (!looksLikeBotToken(trimmed)) {
        yield* Ref.set(note, "That doesn't look like a bot token. Nothing was saved.");
        return yield* status;
      }
      store.write(trimmed);
      yield* Ref.set(configured, true);
      yield* Ref.set(lastError, null);
      yield* Ref.set(
        note,
        "Saved. The bridge connects from this server, including after the window closes.",
      );
      const fingerprint = tokenFingerprint(trimmed);
      yield* exclusive((current) => ({
        config:
          current.tokenFingerprint === fingerprint
            ? current
            : { ...current, tokenFingerprint: fingerprint, updateOffset: 0 },
        value: undefined,
      }));
      return yield* status;
    },
  );

  const confirmPairingCode: TelegramBridge["Service"]["confirmPairingCode"] = Effect.fn(
    "TelegramBridge.confirmPairing",
  )(function* (code: string) {
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const allowedLabel = yield* exclusive((config) => {
      const result = confirmPairing(config, code, now);
      return result.ok
        ? { config: result.config, value: result.user.label ?? String(result.user.userId) }
        : { config, value: null };
    });
    yield* Ref.set(
      note,
      allowedLabel === null
        ? "That pairing code is unknown or expired."
        : `Allowed ${allowedLabel}.`,
    );
    return yield* status;
  });

  const allow: TelegramBridge["Service"]["allow"] = Effect.fn("TelegramBridge.allow")(function* (
    input: TelegramAllowInput,
  ) {
    const chatId = input.chatId ?? input.userId;
    const user = input.label
      ? { userId: input.userId, chatId, label: input.label }
      : { userId: input.userId, chatId };
    yield* exclusive((config) => ({ config: addAllowed(config, user), value: undefined }));
    yield* Ref.set(note, `Allowed ${input.label ?? input.userId}.`);
    return yield* status;
  });

  const removeAllowedUser: TelegramBridge["Service"]["removeAllowedUser"] = Effect.fn(
    "TelegramBridge.removeAllowed",
  )(function* (userId: number) {
    yield* exclusive((config) => ({
      config: removeAllowed(config, userId),
      value: undefined,
    }));
    yield* Ref.set(note, `Removed ${userId}.`);
    return yield* status;
  });

  const currentToken = () => (blocked ? null : store.read());

  const sendText = Effect.fn("TelegramBridge.send")(function* (chatId: number, text: string) {
    const token = currentToken();
    if (!token) return;
    const result = yield* Effect.promise(() =>
      callTelegram(token, "sendMessage", {
        chat_id: chatId,
        text: text.slice(0, 4096),
        disable_web_page_preview: true,
      }),
    );
    if (!result.ok) {
      yield* Ref.set(lastError, result.description);
      yield* Effect.logWarning("telegram bridge send failed", { status: result.status });
    }
  });

  const broadcast = Effect.fn("TelegramBridge.broadcast")(function* (
    text: string,
    pending?: Remembered,
  ) {
    if (!(yield* Ref.get(holding))) return;
    const config = yield* Ref.get(configRef);
    for (const user of config.allowed) {
      if (pending) remembered.set(user.chatId, pending);
      yield* sendText(user.chatId, text);
    }
  });

  const activeProjects = Effect.fn("TelegramBridge.projects")(function* () {
    const shells = yield* projects.listShells();
    return shells.filter((shell) => shell.archivedAt == null);
  });

  const activeThreads = Effect.fn("TelegramBridge.threads")(function* () {
    return yield* threads.listProjectThreads({ includeSubagents: false });
  });

  const resolvePending = Effect.fn("TelegramBridge.pending")(function* (
    chatId: number,
    threadHint: string | undefined,
  ) {
    const listed = (yield* activeThreads()).filter(
      (thread) => thread.pendingRuntimeRequest !== null,
    );
    const rememberedPending = remembered.get(chatId);
    const chosen = threadHint
      ? matchBy(listed, threadHint)
      : rememberedPending
        ? {
            kind: "one" as const,
            row: listed.find((thread) => thread.id === rememberedPending.threadId),
          }
        : listed.length === 1
          ? { kind: "one" as const, row: listed[0]! }
          : listed.length === 0
            ? { kind: "none" as const }
            : { kind: "many" as const, rows: listed.slice(0, 8) };
    if (chosen.kind === "many") {
      return `Which thread?\n${chosen.rows.map((row) => `${row.title} - ${row.id}`).join("\n")}`;
    }
    if (chosen.kind !== "one" || chosen.row === undefined) return "Nothing is waiting for you.";
    const request = chosen.row.pendingRuntimeRequest;
    if (request === null) return "Nothing is waiting on that thread.";
    const kind = requestNotice({ status: "pending", kind: request.kind });
    if (kind === null) return "That request can't be answered from Telegram.";
    const pending: Remembered = { threadId: chosen.row.id, requestId: request.id, kind };
    return pending;
  });

  const runCommand = Effect.fn("TelegramBridge.command")(function* (
    chatId: number,
    command: TelegramCommand,
  ) {
    if (command.type === "help" || command.type === "start") return HELP_TEXT;
    if (command.type === "unknown") {
      return command.text.startsWith("/")
        ? "Unknown command.\n\n" + HELP_TEXT
        : "Send /help for commands. A reply answers the latest question.";
    }
    if (command.type === "projects") {
      const shells = yield* activeProjects();
      const lines = shells.slice(0, 30).map((shell) => `${shell.title} - ${shell.id}`);
      return presentAgentText(
        lines.join("\n") || "No projects yet.",
        "Start one with /new <project> <prompt>.",
      );
    }
    if (command.type === "threads") {
      const listed = (yield* activeThreads())
        .filter((thread) => thread.archivedAt === null)
        .slice(0, 12);
      const lines = listed.map((thread) => `${thread.title} - ${thread.status} - ${thread.id}`);
      return presentAgentText(
        lines.join("\n") || "No threads yet.",
        "Start one with /new <project> <prompt>.",
      );
    }
    if (command.type === "new") {
      const shells = yield* activeProjects();
      const match = matchBy(shells, command.project);
      if (match.kind === "none") return `No project matches ${command.project}. Try /projects.`;
      if (match.kind === "many") {
        return `Which project?\n${match.rows.map((row) => `${row.title} - ${row.id}`).join("\n")}`;
      }
      const shell = match.row;
      const settings = yield* settingsService.getSettings;
      const catalog = yield* providers.getProviders;
      const resolved = resolveProjectSettings(settings, shell.id, {
        defaultModelSelection: shell.defaultModelSelection,
      });
      const selection = resolveNewThreadModelSelection({
        defaultSelection: resolved.settings.defaultModelSelection,
        fallbackSelection: resolved.settings.fallbackModelSelection,
        providers: catalog,
        now: DateTime.toEpochMillis(yield* DateTime.now),
        settings: resolved.settings,
        projectId: shell.id,
      }).selection;
      if (selection === null) {
        return `${shell.title} has no default model. Set one in Settings, then try again.`;
      }
      const title = command.prompt.split("\n", 1)[0]?.trim().slice(0, 80) || "Telegram";
      const thread = yield* freshThreadId;
      const launched = yield* ThreadMessageIntake.launchThread({
        commandId: yield* freshCommandId,
        threadId: thread,
        projectId: shell.id,
        title,
        modelSelection: selection,
        runtimeMode: resolved.settings.defaultRuntimeMode,
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: { messageId: yield* freshMessageId, text: command.prompt, attachments: [] },
        createdBy: "user",
        creationSource: "server",
      });
      return `Started "${launched.projection.thread.title}" in ${shell.title}.\n${threadPointer(launched.threadId)}`;
    }
    if (command.type === "send" || command.type === "stop") {
      const listed = yield* activeThreads();
      const match = matchBy(listed, command.thread);
      if (match.kind === "none") return `No thread matches ${command.thread}. Try /threads.`;
      if (match.kind === "many") {
        return `Which thread?\n${match.rows.map((row) => `${row.title} - ${row.id}`).join("\n")}`;
      }
      const target = match.row;
      if (command.type === "stop") {
        const stopped = yield* threads.interruptThread({
          projectId: target.projectId,
          commandId: yield* freshCommandId,
          threadId: target.id,
          reason: "Stopped from Telegram.",
        });
        const detail =
          stopped.type === "interrupt_requested"
            ? "Stopping it."
            : stopped.type === "already_terminal"
              ? `It already ${stopped.run.status}.`
              : "Nothing is running.";
        return `${target.title}: ${detail}\n${threadPointer(target.id)}`;
      }
      const sent = yield* threads.sendToThread({
        projectId: target.projectId,
        commandId: yield* freshCommandId,
        threadId: target.id,
        messageId: yield* freshMessageId,
        text: command.message,
        attachments: [],
        mode: "queue",
        createdBy: "user",
        creationSource: "server",
      });
      const detail = sent.delivery === "queued" ? "Queued for the next turn." : "Sent.";
      return `${target.title}: ${detail}\n${threadPointer(target.id)}`;
    }
    const pending = yield* resolvePending(chatId, command.thread);
    if (typeof pending === "string") return pending;
    if (command.type === "approve" || command.type === "deny") {
      if (pending.kind !== "approval")
        return "That thread is waiting for an answer, not an approval. Reply with the answer.";
      yield* threads.dispatch({
        type: "runtime-request.respond",
        commandId: yield* freshCommandId,
        threadId: pending.threadId,
        requestId: pending.requestId,
        decision: command.type === "approve" ? "accept" : "decline",
      });
      remembered.delete(chatId);
      return `${command.type === "approve" ? "Approved" : "Declined"}.\n${threadPointer(pending.threadId)}`;
    }
    if (pending.kind !== "user_input")
      return "That thread is waiting for approval. Reply approve or deny.";
    const records = yield* threads.getThreadRecords(pending.threadId, ["turnItems"], {
      turnItemTypes: ["user_input_request"],
      turnItemRequestIds: [pending.requestId],
      messageRoles: [],
    });
    const questions = questionsOf(records.turnItems, pending.requestId);
    const question = questions[0];
    if (question === undefined) return "That question is no longer waiting.";
    yield* threads.dispatch({
      type: "runtime-request.respond",
      commandId: yield* freshCommandId,
      threadId: pending.threadId,
      requestId: pending.requestId,
      answers: { [question.id]: answerForQuestion(question, command.text) },
    });
    remembered.delete(chatId);
    const extra = questions.length > 1 ? " Answered the first question." : "";
    return `Answered.${extra}\n${threadPointer(pending.threadId)}`;
  });

  const handleMessage = Effect.fn("TelegramBridge.message")(function* (message: TelegramInbound) {
    const pending = remembered.get(message.chatId);
    const samples = yield* Effect.all(
      Array.from({ length: 6 }, () => Random.nextIntBetween(0, 32, { halfOpen: true })),
    );
    const code = pairingCode((index) => samples[index] ?? 0);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const decision = yield* exclusive(
      (
        config,
      ): {
        readonly config: TelegramConfig;
        readonly value: InboundDecision;
      } => {
        const next = decideInbound(
          config,
          {
            userId: message.userId,
            chatId: message.chatId,
            name: message.name,
          },
          message.text,
          now,
          code,
          pending ? { kind: pending.kind } : null,
        );
        return next.action === "pair"
          ? { config: next.config, value: next }
          : { config, value: next };
      },
    );
    if (decision.action === "ignore") return;
    if (decision.action === "pair") {
      yield* sendText(message.chatId, decision.reply);
      return;
    }
    const reply = yield* runCommand(message.chatId, decision.command).pipe(
      Effect.catchCause((cause) => Effect.succeed(failureText(cause, currentToken()))),
    );
    yield* sendText(message.chatId, reply);
  });

  const onEvent = Effect.fn("TelegramBridge.event")(function* (event: OrchestrationV2DomainEvent) {
    if (!(yield* Ref.get(holding))) return;
    if (event.type === "run.updated") {
      if (runNotice(event.payload.status) === null) return;
      if (!claimNotice(seenNotices, `run:${event.payload.id}`)) return;
      const shell = yield* threads.getThreadShell(event.threadId);
      if (
        shell === null ||
        !shouldNotifyThread({
          listed: isListedThreadLineage(shell.lineage),
          archived: shell.archivedAt !== null,
          internal: isInternalThreadTitle(shell.title),
        })
      )
        return;
      const body =
        shell.latestVisibleMessage?.role === "assistant" ? shell.latestVisibleMessage.text : "";
      const headline = `${shell.title} ${event.payload.status}.`;
      yield* broadcast(
        presentAgentText([headline, body].filter(Boolean).join("\n\n"), threadPointer(shell.id)),
      );
      return;
    }
    if (event.type !== "runtime-request.updated") return;
    const kind = requestNotice({ status: event.payload.status, kind: event.payload.kind });
    if (kind === null) return;
    if (!claimNotice(seenNotices, `request:${event.payload.id}`)) return;
    const shell = yield* threads.getThreadShell(event.threadId);
    if (
      shell === null ||
      !shouldNotifyThread({
        listed: isListedThreadLineage(shell.lineage),
        archived: shell.archivedAt !== null,
        internal: isInternalThreadTitle(shell.title),
      })
    )
      return;
    const records = yield* threads.getThreadRecords(event.threadId, ["turnItems"], {
      turnItemTypes: kind === "user_input" ? ["user_input_request"] : ["approval_request"],
      turnItemRequestIds: [event.payload.id],
      messageRoles: [],
    });
    const detail =
      kind === "user_input"
        ? formatQuestion(
            questionsOf(records.turnItems, event.payload.id)[0] ?? {
              id: "answer",
              question: "A question is waiting.",
              options: [],
            },
          )
        : approvalText(records.turnItems, event.payload.id);
    const headline =
      kind === "user_input"
        ? `${shell.title} needs an answer. Reply with it.`
        : `${shell.title} needs approval. Reply approve or deny.`;
    yield* broadcast(presentAgentText(`${headline}\n\n${detail}`, threadPointer(shell.id)), {
      threadId: shell.id,
      requestId: event.payload.id,
      kind,
    });
  });

  if (!blocked) {
    yield* forkParked(
      Stream.runForEach(orchestrator.streamDomainEvents, (event) =>
        onEvent(event).pipe(Effect.ignoreCause),
      ).pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("telegram bridge notifications stopped", {
            cause: clip(Cause.pretty(cause), null),
          }),
        ),
      ),
    );
    yield* forkParked(
      Effect.forever(
        Effect.gen(function* () {
          const token = currentToken();
          if (!token) {
            yield* Ref.set(polling, false);
            yield* Ref.set(holding, false);
            lock.release();
            yield* Effect.sleep("3 seconds");
            return;
          }
          if (!lock.tryAcquire()) {
            yield* Ref.set(polling, false);
            yield* Ref.set(holding, false);
            yield* Effect.sleep("2 seconds");
            return;
          }
          yield* Ref.set(holding, true);
          const fingerprint = tokenFingerprint(token);
          yield* exclusive((config) => ({
            config:
              config.tokenFingerprint === fingerprint
                ? config
                : { ...config, tokenFingerprint: fingerprint, updateOffset: 0 },
            value: undefined,
          }));
          if ((yield* Ref.get(username)) === null) {
            const me = yield* Effect.promise(() => callTelegram(token, "getMe", {}));
            if (me.ok) yield* Ref.set(username, readBotUsername(me.result));
          }
          const offset = (yield* Ref.get(configRef)).updateOffset;
          const updates = yield* Effect.promise(() =>
            callTelegram(token, "getUpdates", {
              timeout: 25,
              offset,
              allowed_updates: ["message"],
            }),
          );
          if (!updates.ok) {
            yield* Ref.set(polling, false);
            yield* Ref.set(lastError, updates.description);
            if (updates.status === 409) {
              lock.release();
              yield* Ref.set(holding, false);
            }
            yield* Effect.sleep(updates.status === 409 ? "5 seconds" : "3 seconds");
            return;
          }
          yield* Ref.set(polling, true);
          yield* Ref.set(lastError, null);
          const batch = readUpdates(updates.result);
          for (const message of batch.messages) yield* handleMessage(message);
          if (batch.nextOffset !== null) {
            const nextOffset = batch.nextOffset;
            yield* exclusive((config) => ({
              config: { ...config, updateOffset: nextOffset },
              value: undefined,
            }));
          }
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              yield* Ref.set(polling, false);
              yield* Ref.set(lastError, failureText(cause, currentToken()));
              yield* Effect.sleep("3 seconds");
            }),
          ),
        ),
      ).pipe(Effect.ensuring(Effect.sync(() => lock.release()))),
    );
  }

  return TelegramBridge.of({
    status,
    saveToken,
    confirmPairingCode,
    allow,
    removeAllowedUser,
  });
});

export const layer = Layer.effect(TelegramBridge, make);
