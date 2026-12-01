const EMBEDDING_NAME = /(?:^|[/:_-])(?:embed|embedding|embeddings)(?:$|[/:_.-])/i;

export interface LocalEmbeddingModelInput {
  readonly name: string;
  readonly family?: string | null;
  readonly families?: ReadonlyArray<string> | null;
  readonly capabilities?: ReadonlyArray<string> | null;
}

export interface LocalChatModel {
  readonly id: string;
  readonly name: string;
  readonly toolCalling: boolean;
  readonly context: number | null;
}

/** Chat models stay. Embedding models, including nomic-embed-text, do not. */
export function isLocalEmbeddingModel(input: LocalEmbeddingModelInput): boolean {
  if (EMBEDDING_NAME.test(input.name)) return true;
  const families = [input.family, ...(input.families ?? [])]
    .filter((family): family is string => typeof family === "string" && family.length > 0)
    .map((family) => family.toLowerCase());
  if (families.some((family) => family === "bert" || family.includes("nomic-bert"))) return true;
  const capabilities = (input.capabilities ?? []).map((capability) => capability.toLowerCase());
  return (
    capabilities.includes("embedding") &&
    !capabilities.includes("completion") &&
    !capabilities.includes("tools")
  );
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function stringList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function contextLength(info: unknown): number | null {
  const fields = record(info);
  if (!fields) return null;
  for (const [key, value] of Object.entries(fields)) {
    if (!key.endsWith("context_length")) continue;
    if (
      typeof value === "number" &&
      Number.isFinite(value) &&
      value >= 1024 &&
      value <= 2_000_000
    ) {
      return Math.trunc(value);
    }
  }
  return null;
}

/**
 * Chat models reported by Ollama's `/api/tags`, with `/api/show` bodies keyed by model id.
 * Names are taken from the response. Embedding models are left out.
 */
export function ollamaChatModels(
  tags: unknown,
  shows: Readonly<Record<string, unknown>> = {},
): ReadonlyArray<LocalChatModel> {
  const models = record(tags)?.models;
  if (!Array.isArray(models)) return [];
  const seen = new Set<string>();
  const chat: LocalChatModel[] = [];
  for (const entry of models) {
    const tag = record(entry);
    if (!tag) continue;
    const id = (
      typeof tag.name === "string" ? tag.name : typeof tag.model === "string" ? tag.model : ""
    ).trim();
    if (!id || id.length > 160 || seen.has(id)) continue;
    seen.add(id);
    const show = record(shows[id]);
    const details = record(show?.details) ?? record(tag.details);
    const capabilities = [...stringList(tag.capabilities), ...stringList(show?.capabilities)];
    const family = typeof details?.family === "string" ? details.family : null;
    const families = stringList(details?.families);
    if (isLocalEmbeddingModel({ name: id, family, families, capabilities })) continue;
    chat.push({
      id,
      name: id,
      toolCalling: capabilities.some((capability) => capability.toLowerCase() === "tools"),
      context: contextLength(show?.model_info),
    });
  }
  return chat;
}
