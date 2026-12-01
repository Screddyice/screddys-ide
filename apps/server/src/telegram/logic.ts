/**
 * Pure Telegram bridge decisions: who may talk, which command they sent,
 * and which orchestration events are worth a phone notification.
 * The token never enters this module.
 */

export const TELEGRAM_TEXT_LIMIT = 3500;
const PAIRING_TTL_MS = 10 * 60 * 1000;
const PAIRING_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const APPROVAL_KINDS = new Set([
  "command",
  "file-read",
  "file-change",
  "mcp-elicitation",
  "permission",
]);

const TERMINAL_RUN = new Set(["completed", "failed", "interrupted", "cancelled"]);

const APPROVE_WORD = /^(y|yes|approve|approved|ok|okay|allow)$/i;
const DENY_WORD = /^(n|no|deny|denied|decline|reject)$/i;

export interface TelegramAllowed {
  readonly userId: number;
  readonly chatId: number;
  readonly label?: string;
}

export interface TelegramPending {
  readonly userId: number;
  readonly chatId: number;
  readonly code: string;
  readonly expiresAt: number;
  readonly name?: string;
}

export interface TelegramConfig {
  readonly allowed: ReadonlyArray<TelegramAllowed>;
  readonly pending: ReadonlyArray<TelegramPending>;
  readonly updateOffset: number;
  readonly tokenFingerprint: string | null;
}

export const EMPTY_TELEGRAM_CONFIG: TelegramConfig = {
  allowed: [],
  pending: [],
  updateOffset: 0,
  tokenFingerprint: null,
};

export interface InboundSender {
  readonly userId: number;
  readonly chatId: number;
  readonly name: string;
}

export type TelegramCommand =
  | { readonly type: "start" }
  | { readonly type: "help" }
  | { readonly type: "projects" }
  | { readonly type: "threads" }
  | { readonly type: "new"; readonly project: string; readonly prompt: string }
  | { readonly type: "send"; readonly thread: string; readonly message: string }
  | { readonly type: "stop"; readonly thread: string }
  | { readonly type: "approve"; readonly thread?: string }
  | { readonly type: "deny"; readonly thread?: string }
  | { readonly type: "answer"; readonly thread?: string; readonly text: string }
  | { readonly type: "unknown"; readonly text: string };

export type InboundDecision =
  | { readonly action: "ignore" }
  | {
      readonly action: "pair";
      readonly reply: string;
      readonly config: TelegramConfig;
    }
  | {
      readonly action: "command";
      readonly command: TelegramCommand;
      readonly sender: InboundSender;
    };

export const HELP_TEXT = [
  "Screddy's IDE on Telegram.",
  "/projects - list projects",
  "/threads - recent threads",
  "/new <project> <prompt> - start a thread",
  "/send <thread> <message> - follow up",
  "/stop <thread> - interrupt a running thread",
  "/approve [thread] or /deny [thread]",
  "/answer <text> - answer the question waiting on you",
  "A plain reply answers the latest question or approval.",
].join("\n");

export function isStockT3Home(baseDir: string, homeDir: string): boolean {
  const normalize = (value: string) => value.replace(/\/+$/, "");
  return normalize(baseDir) === normalize(`${homeDir}/.t3`);
}

export function redactSecrets(text: string, secrets: ReadonlyArray<string>): string {
  let next = text.replace(/bot\d+:[A-Za-z0-9_-]+/g, "bot[redacted]");
  for (const secret of secrets) {
    if (secret.length < 8) continue;
    next = next.split(secret).join("[redacted]");
  }
  return next;
}

export function looksLikeBotToken(token: string): boolean {
  return /^\d{6,}:[A-Za-z0-9_-]{20,}$/.test(token.trim());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function readAllowed(value: unknown): TelegramAllowed | null {
  if (!isRecord(value)) return null;
  const userId = readId(value.userId);
  const chatId = readId(value.chatId);
  if (userId === null || userId <= 0 || chatId === null) return null;
  const label =
    typeof value.label === "string" && value.label.trim() ? value.label.trim() : undefined;
  return label === undefined ? { userId, chatId } : { userId, chatId, label };
}

function readPending(value: unknown, now: number): TelegramPending | null {
  if (!isRecord(value)) return null;
  const userId = readId(value.userId);
  const chatId = readId(value.chatId);
  const expiresAt = readId(value.expiresAt);
  const code = typeof value.code === "string" ? value.code.trim().toUpperCase() : "";
  if (userId === null || userId <= 0 || chatId === null || expiresAt === null || expiresAt <= now)
    return null;
  if (!/^[A-Z2-9]{6}$/.test(code)) return null;
  const name = typeof value.name === "string" && value.name.trim() ? value.name.trim() : undefined;
  return name === undefined
    ? { userId, chatId, code, expiresAt }
    : { userId, chatId, code, expiresAt, name };
}

/** Drops any embedded token so a hand-edited file can be saved back without it. */
export function parseTelegramConfig(
  raw: unknown,
  now: number,
): { readonly config: TelegramConfig; readonly embeddedToken: string | null } {
  if (!isRecord(raw)) return { config: EMPTY_TELEGRAM_CONFIG, embeddedToken: null };
  const allowed = Array.isArray(raw.allowed)
    ? raw.allowed.flatMap((entry) => {
        const parsed = readAllowed(entry);
        return parsed === null ? [] : [parsed];
      })
    : [];
  const pending = Array.isArray(raw.pending)
    ? raw.pending.flatMap((entry) => {
        const parsed = readPending(entry, now);
        return parsed === null ? [] : [parsed];
      })
    : [];
  const updateOffset =
    typeof raw.updateOffset === "number" &&
    Number.isSafeInteger(raw.updateOffset) &&
    raw.updateOffset >= 0
      ? raw.updateOffset
      : 0;
  const tokenFingerprint =
    typeof raw.tokenFingerprint === "string" && raw.tokenFingerprint.trim()
      ? raw.tokenFingerprint.trim()
      : null;
  const embedded = typeof raw.token === "string" && raw.token.trim() ? raw.token.trim() : null;
  return {
    config: { allowed, pending, updateOffset, tokenFingerprint },
    embeddedToken: embedded,
  };
}

export function isAllowedSender(
  config: TelegramConfig,
  sender: Pick<InboundSender, "userId" | "chatId">,
): boolean {
  return config.allowed.some(
    (entry) => entry.userId === sender.userId && entry.chatId === sender.chatId,
  );
}

export function pairingCode(randomByte: (index: number) => number): string {
  let code = "";
  for (let index = 0; index < 6; index += 1) {
    const pick = randomByte(index) % PAIRING_ALPHABET.length;
    code += PAIRING_ALPHABET[pick < 0 ? 0 : pick];
  }
  return code;
}

function tokenize(input: string): Array<string> {
  const tokens: Array<string> = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  for (const match of input.matchAll(pattern)) {
    tokens.push(match[1] ?? match[2] ?? "");
  }
  return tokens;
}

export function parseCommand(text: string): TelegramCommand {
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return { type: "unknown", text: trimmed };
  const [head = "", ...rest] = tokenize(trimmed);
  const command = (head.split("@", 1)[0] ?? "").slice(1).toLowerCase();
  const tail = rest.join(" ").trim();
  switch (command) {
    case "start":
      return { type: "start" };
    case "help":
      return { type: "help" };
    case "projects":
    case "project":
      return { type: "projects" };
    case "threads":
    case "thread":
    case "list":
      return { type: "threads" };
    case "new": {
      const project = rest[0]?.trim() ?? "";
      const prompt = rest.slice(1).join(" ").trim();
      if (!project || !prompt) return { type: "unknown", text: trimmed };
      return { type: "new", project, prompt };
    }
    case "send":
    case "follow":
    case "followup": {
      const thread = rest[0]?.trim() ?? "";
      const message = rest.slice(1).join(" ").trim();
      if (!thread || !message) return { type: "unknown", text: trimmed };
      return { type: "send", thread, message };
    }
    case "stop":
    case "interrupt": {
      const thread = rest[0]?.trim() ?? "";
      if (!thread) return { type: "unknown", text: trimmed };
      return { type: "stop", thread };
    }
    case "approve":
    case "allow":
      return rest[0] ? { type: "approve", thread: rest[0] } : { type: "approve" };
    case "deny":
    case "decline":
      return rest[0] ? { type: "deny", thread: rest[0] } : { type: "deny" };
    case "answer": {
      if (!tail) return { type: "unknown", text: trimmed };
      return { type: "answer", text: tail };
    }
    default:
      return { type: "unknown", text: trimmed };
  }
}

function interpretPlainText(
  text: string,
  pending: { readonly kind: "approval" | "user_input" } | null,
): TelegramCommand {
  const trimmed = text.trim();
  if (pending?.kind === "approval" && APPROVE_WORD.test(trimmed)) return { type: "approve" };
  if (pending?.kind === "approval" && DENY_WORD.test(trimmed)) return { type: "deny" };
  if (pending?.kind === "user_input" && trimmed) return { type: "answer", text: trimmed };
  return { type: "unknown", text: trimmed };
}

export function decideInbound(
  config: TelegramConfig,
  sender: InboundSender,
  text: string,
  now: number,
  code: string,
  pending: { readonly kind: "approval" | "user_input" } | null = null,
): InboundDecision {
  const body = text.trim();
  if (!body) return { action: "ignore" };
  if (!isAllowedSender(config, sender)) {
    const command = body.startsWith("/")
      ? parseCommand(body)
      : { type: "unknown" as const, text: body };
    if (command.type !== "start") return { action: "ignore" };
    const waiting = config.pending.filter(
      (entry) => entry.expiresAt > now && entry.userId !== sender.userId,
    );
    const next: TelegramConfig = {
      ...config,
      pending: [
        ...waiting,
        {
          userId: sender.userId,
          chatId: sender.chatId,
          code,
          expiresAt: now + PAIRING_TTL_MS,
          ...(sender.name ? { name: sender.name } : {}),
        },
      ],
    };
    return {
      action: "pair",
      config: next,
      reply: `Pairing code ${code}. Confirm it in Screddy's IDE under Settings → Telegram. It expires in 10 minutes.`,
    };
  }
  if (!body.startsWith("/")) {
    return { action: "command", command: interpretPlainText(body, pending), sender };
  }
  const command = parseCommand(body);
  if (command.type === "start" || command.type === "help") {
    return { action: "command", command: { type: "help" }, sender };
  }
  return { action: "command", command, sender };
}

export function confirmPairing(
  config: TelegramConfig,
  code: string,
  now: number,
):
  | { readonly ok: true; readonly config: TelegramConfig; readonly user: TelegramAllowed }
  | { readonly ok: false } {
  const normalized = code.trim().toUpperCase();
  const match = config.pending.find((entry) => entry.code === normalized && entry.expiresAt > now);
  if (match === undefined) return { ok: false };
  const user: TelegramAllowed = match.name
    ? { userId: match.userId, chatId: match.chatId, label: match.name }
    : { userId: match.userId, chatId: match.chatId };
  const allowed = config.allowed.some(
    (entry) => entry.userId === user.userId && entry.chatId === user.chatId,
  )
    ? config.allowed
    : [...config.allowed, user];
  return {
    ok: true,
    user,
    config: {
      ...config,
      allowed,
      pending: config.pending.filter((entry) => entry.code !== normalized),
    },
  };
}

export function addAllowed(config: TelegramConfig, user: TelegramAllowed): TelegramConfig {
  const allowed = config.allowed.filter(
    (entry) => !(entry.userId === user.userId && entry.chatId === user.chatId),
  );
  return { ...config, allowed: [...allowed, user] };
}

export function removeAllowed(config: TelegramConfig, userId: number): TelegramConfig {
  return { ...config, allowed: config.allowed.filter((entry) => entry.userId !== userId) };
}

export function presentAgentText(body: string, pointer: string): string {
  const trimmed = body.trim();
  const footer = `\n\n${pointer}`;
  if (!trimmed) return pointer;
  const budget = TELEGRAM_TEXT_LIMIT - footer.length;
  if (trimmed.length <= budget) return `${trimmed}${footer}`;
  const head = Math.max(1, Math.floor(budget * 0.65));
  const tail = Math.max(1, budget - head - 5);
  return `${trimmed.slice(0, head).trimEnd()}\n…\n${trimmed.slice(-tail).trimStart()}${footer}`;
}

export function threadPointer(threadId: string): string {
  return `Open thread ${threadId} in Screddy's IDE.`;
}

export type RunNotice = "finished";
export type RequestNotice = "approval" | "user_input";

export function runNotice(status: string): RunNotice | null {
  return TERMINAL_RUN.has(status) ? "finished" : null;
}

export function requestNotice(input: {
  readonly status: string;
  readonly kind: string;
}): RequestNotice | null {
  if (input.status !== "pending") return null;
  if (input.kind === "user_input") return "user_input";
  if (APPROVAL_KINDS.has(input.kind)) return "approval";
  return null;
}

export function shouldNotifyThread(input: {
  readonly listed: boolean;
  readonly archived: boolean;
  readonly internal: boolean;
}): boolean {
  return input.listed && !input.archived && !input.internal;
}

/** First call for an id wins. Later calls for the same id do not notify again. */
export function claimNotice(seen: Set<string>, id: string): boolean {
  if (seen.has(id)) return false;
  seen.add(id);
  if (seen.size > 4000) {
    const oldest = seen.values().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return true;
}

export interface QuestionShape {
  readonly id: string;
  readonly question: string;
  readonly options: ReadonlyArray<{ readonly label: string; readonly value?: string }>;
}

export function answerForQuestion(question: QuestionShape, text: string): string {
  const trimmed = text.trim();
  const numbered = /^[1-9]\d*$/.exec(trimmed);
  if (numbered) {
    const option = question.options[Number(numbered[0]) - 1];
    if (option) return option.value ?? option.label;
  }
  const match = question.options.find(
    (option) =>
      option.label.toLowerCase() === trimmed.toLowerCase() ||
      option.value?.toLowerCase() === trimmed.toLowerCase(),
  );
  return match ? (match.value ?? match.label) : trimmed;
}

export function formatQuestion(question: QuestionShape): string {
  const options = question.options.map((option, index) => `${index + 1}. ${option.label}`);
  return [question.question, ...options].filter((line) => line.trim()).join("\n");
}
