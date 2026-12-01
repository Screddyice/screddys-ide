import { redactSecrets } from "./logic.ts";

export interface TelegramInbound {
  readonly updateId: number;
  readonly text: string;
  readonly chatId: number;
  readonly userId: number;
  readonly name: string;
}

export type TelegramCallResult =
  | { readonly ok: true; readonly result: unknown }
  | { readonly ok: false; readonly status: number; readonly description: string };

type FetchLike = typeof fetch;

function safeDescription(status: number, body: string, token: string): string {
  const description = redactSecrets(body, [token]).slice(0, 180);
  return description || `Telegram returned ${status}`;
}

export async function callTelegram(
  token: string,
  method: string,
  params: Readonly<Record<string, unknown>>,
  fetchImpl: FetchLike = fetch,
): Promise<TelegramCallResult> {
  const url = `https://api.telegram.org/bot${token}/${method}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(params),
      signal: AbortSignal.timeout(method === "getUpdates" ? 40_000 : 15_000),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, status: 0, description: redactSecrets(message, [token]).slice(0, 180) };
  }
  const raw = await response.text();
  if (!response.ok) {
    return {
      ok: false,
      status: response.status,
      description: safeDescription(response.status, raw, token),
    };
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "ok" in parsed &&
      parsed.ok === true &&
      "result" in parsed
    ) {
      return { ok: true, result: parsed.result };
    }
    const description =
      typeof parsed === "object" && parsed !== null && "description" in parsed
        ? String(parsed.description)
        : raw;
    return {
      ok: false,
      status: response.status,
      description: redactSecrets(description, [token]).slice(0, 180),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      status: response.status,
      description: redactSecrets(message, [token]).slice(0, 180),
    };
  }
}

function readInbound(value: unknown): TelegramInbound | null {
  if (typeof value !== "object" || value === null) return null;
  const updateId = "update_id" in value ? value.update_id : undefined;
  const message = "message" in value ? value.message : undefined;
  if (typeof updateId !== "number" || typeof message !== "object" || message === null) return null;
  const text = "text" in message ? message.text : undefined;
  const chat = "chat" in message ? message.chat : undefined;
  const from = "from" in message ? message.from : undefined;
  if (typeof text !== "string" || typeof chat !== "object" || chat === null) return null;
  if (typeof from !== "object" || from === null) return null;
  const chatId = "id" in chat ? chat.id : undefined;
  const userId = "id" in from ? from.id : undefined;
  if (typeof chatId !== "number" || typeof userId !== "number") return null;
  const username = "username" in from && typeof from.username === "string" ? from.username : "";
  const first = "first_name" in from && typeof from.first_name === "string" ? from.first_name : "";
  return {
    updateId,
    text,
    chatId,
    userId,
    name: username || first,
  };
}

export function readUpdates(result: unknown): {
  readonly messages: ReadonlyArray<TelegramInbound>;
  readonly nextOffset: number | null;
} {
  if (!Array.isArray(result)) return { messages: [], nextOffset: null };
  let maxId: number | null = null;
  const messages: Array<TelegramInbound> = [];
  for (const entry of result) {
    if (typeof entry === "object" && entry !== null && "update_id" in entry) {
      const id = entry.update_id;
      if (typeof id === "number") maxId = maxId === null ? id : Math.max(maxId, id);
    }
    const message = readInbound(entry);
    if (message) messages.push(message);
  }
  return { messages, nextOffset: maxId === null ? null : maxId + 1 };
}

export function readBotUsername(result: unknown): string | null {
  if (typeof result !== "object" || result === null || !("username" in result)) return null;
  return typeof result.username === "string" && result.username ? result.username : null;
}
