/**
 * Model and prompt for the composer's next-step suggestion.
 * The thread's model is not used, a removed Grok default never drafts one,
 * and a tiny local model is only used when nothing capable is ready.
 */

export interface SuggestionModelCandidate {
  readonly instanceId: string;
  readonly driver: string;
  readonly model: string;
  readonly available: boolean;
}

export interface SuggestionProviderSnapshot {
  readonly instanceId: string;
  readonly driver: string;
  readonly available: boolean;
  readonly models: readonly string[];
  readonly fallbackModel: string;
}

const PREFERRED_DRIVERS = ["claudeAgent", "cursor", "codex"] as const;

const TINY_LOCAL_BILLIONS = 8;

/** Grok the provider, not a Cursor model that happens to be named Grok. */
function isRemovedGrokDefault(
  candidate: Pick<SuggestionModelCandidate, "driver" | "instanceId">,
): boolean {
  return candidate.driver === "grok" || candidate.instanceId === "grok";
}

/** An embedding model cannot draft a prompt. */
function isEmbeddingModel(model: string): boolean {
  return /embed/i.test(model);
}

/** A small local chat tag, such as `qwen3.5:4b`. Embedding models are not chat models. */
export function isTinyLocalModel(model: string): boolean {
  if (isEmbeddingModel(model)) return false;
  const size = /(?:[:/_-]|^)(\d+(?:\.\d+)?)b\b/i.exec(model);
  if (size?.[1] !== undefined) return Number(size[1]) <= TINY_LOCAL_BILLIONS;
  return /ollama/i.test(model);
}

function suggestionModelForProvider(provider: SuggestionProviderSnapshot): string {
  if (isRemovedGrokDefault(provider)) return provider.fallbackModel;
  const usable = provider.models.filter(
    (model) => model.trim().length > 0 && !isEmbeddingModel(model),
  );
  if (usable.length === 0) return provider.fallbackModel;
  if (usable.includes(provider.fallbackModel) && !isTinyLocalModel(provider.fallbackModel)) {
    return provider.fallbackModel;
  }
  return (
    usable.find((model) => !isTinyLocalModel(model)) ??
    usable.find((model) => isTinyLocalModel(model)) ??
    provider.fallbackModel
  );
}

function suggestionRank(candidate: SuggestionModelCandidate): number {
  const preferred = PREFERRED_DRIVERS.indexOf(
    candidate.driver as (typeof PREFERRED_DRIVERS)[number],
  );
  const tiny = isTinyLocalModel(candidate.model);
  if (preferred >= 0 && !tiny) return preferred;
  if (!tiny) return PREFERRED_DRIVERS.length;
  return PREFERRED_DRIVERS.length + 1;
}

/** Claude, then Cursor, then Codex. A tiny local model only when nothing else is ready. */
export function selectSuggestionModel(
  candidates: readonly SuggestionModelCandidate[],
): SuggestionModelCandidate | null {
  const ready = candidates.filter(
    (candidate) =>
      candidate.available &&
      candidate.model.trim().length > 0 &&
      !isRemovedGrokDefault(candidate) &&
      !isEmbeddingModel(candidate.model),
  );
  if (ready.length === 0) return null;
  return [...ready].sort((left, right) => suggestionRank(left) - suggestionRank(right))[0] ?? null;
}

export function selectSuggestionModelFromProviders(
  providers: readonly SuggestionProviderSnapshot[],
): SuggestionModelCandidate | null {
  return selectSuggestionModel(
    providers.map((provider) => ({
      instanceId: provider.instanceId,
      driver: provider.driver,
      available: provider.available,
      model: suggestionModelForProvider(provider),
    })),
  );
}

export const SUGGESTION_RECENT_MESSAGE_LIMIT = 12;
export const SUGGESTION_MESSAGE_CHAR_LIMIT = 2_000;
export const SUGGESTION_LAST_ASSISTANT_CHAR_LIMIT = 4_000;

export interface SuggestionContextMessage {
  readonly role: "user" | "assistant" | "system";
  readonly text: string;
}

export interface SuggestionContext {
  readonly goal?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly repo?: string | null | undefined;
  readonly branch?: string | null | undefined;
  readonly messages: readonly SuggestionContextMessage[];
  readonly lastAssistant?: string | null | undefined;
}

function clip(text: string, max: number): string {
  const trimmed = text.replace(/[ \t]+\n/g, "\n").trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1).trimEnd()}…`;
}

/** The prompt a capable model completes into one composer suggestion. */
export function assembleSuggestionPrompt(input: SuggestionContext): string {
  const conversational = input.messages.filter(
    (message) =>
      (message.role === "user" || message.role === "assistant") && message.text.trim().length > 0,
  );
  const recent = conversational.slice(-SUGGESTION_RECENT_MESSAGE_LIMIT);
  const lastAssistant =
    input.lastAssistant?.trim() ||
    [...conversational].reverse().find((message) => message.role === "assistant")?.text ||
    "";
  const lines = [
    "You suggest the single next message the user will send in this coding thread.",
    "Reply with only that message, written as the user would type it: one concrete next step specific to this thread, in under 30 words.",
    "Do not use tools. Do not explain the suggestion. If the assistant is waiting on the user, or the task is already done, reply with nothing.",
    "If the response must be JSON, put that message in the transcription string and add nothing else.",
    "",
  ];
  if (input.repo?.trim()) lines.push(`Repo: ${clip(input.repo, 200)}`);
  if (input.branch?.trim()) lines.push(`Branch: ${clip(input.branch, 120)}`);
  if (input.goal?.trim()) lines.push(`Goal: ${clip(input.goal, 400)}`);
  if (input.title?.trim()) lines.push(`Thread: ${clip(input.title, 200)}`);
  lines.push("", "Recent conversation:");
  if (recent.length === 0) {
    lines.push("(none)");
  } else {
    for (const message of recent) {
      const isLastAssistant = message.role === "assistant" && message.text.trim() === lastAssistant;
      lines.push(
        `${message.role === "user" ? "User" : "Assistant"}: ${clip(
          message.text,
          isLastAssistant ? SUGGESTION_LAST_ASSISTANT_CHAR_LIMIT : SUGGESTION_MESSAGE_CHAR_LIMIT,
        )}`,
      );
    }
  }
  if (lastAssistant) {
    lines.push(
      "",
      "Last assistant turn:",
      clip(lastAssistant, SUGGESTION_LAST_ASSISTANT_CHAR_LIMIT),
    );
  }
  return lines.join("\n");
}

/** The model's reply, or null when it produced nothing usable. */
export function readSuggestionReply(text: string | null | undefined): string | null {
  if (!text) return null;
  let reply = text.trim();
  if (reply.startsWith("{") && reply.endsWith("}")) {
    try {
      const parsed = JSON.parse(reply) as { transcription?: unknown; text?: unknown };
      if (typeof parsed.transcription === "string") reply = parsed.transcription.trim();
      else if (typeof parsed.text === "string") reply = parsed.text.trim();
    } catch {
      // The model answered in prose.
    }
  }
  reply = reply
    .replace(/^["'`]+|["'`]+$/g, "")
    .replace(/^(?:suggestion|next prompt)\s*:\s*/i, "")
    .trim();
  if (reply.length < 8) return null;
  if (reply.length > 400) return `${reply.slice(0, 399).trimEnd()}…`;
  return reply;
}
