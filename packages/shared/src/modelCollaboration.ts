/** Labels for collaboration between models in a thread. */

export type CollaborationCheckRole = "primary" | "secondary" | "third";

export type CollaborationHandoffKind = "queued" | "transcript" | "check-result";

const GENERIC_THREAD_TITLES = new Set([
  "new thread",
  "new chat",
  "untitled",
  "untitled thread",
  "agent",
  "chat",
]);

/** Short family name people recognize, e.g. Claude, Codex, Grok. */
export function collaborationModelName(slug: string | null | undefined): string | undefined {
  const raw = slug?.trim();
  if (!raw) return undefined;
  const value = raw.toLowerCase();
  if (value.includes("codex")) return "Codex";
  if (/(^|[/.])gpt(?:-\d|$)|openai/.test(value) || value.includes("chatgpt")) return "Codex";
  if (value.includes("opus")) return "Opus";
  if (value.includes("sonnet")) return "Sonnet";
  if (value.includes("haiku")) return "Haiku";
  if (value.includes("claude") || value.includes("anthropic")) return "Claude";
  if (value.includes("grok")) return "Grok";
  if (value.includes("gemini")) return "Gemini";
  if (value.includes("composer")) return "Composer";
  if (value.includes("cursor")) return "Cursor";
  const leaf = raw.split("/").pop()?.trim();
  return leaf && leaf.length > 0 ? leaf : undefined;
}

function titlesEquivalent(title: string, model: string): boolean {
  return title.trim().toLowerCase() === model.trim().toLowerCase();
}

function isGenericThreadTitle(title: string): boolean {
  return GENERIC_THREAD_TITLES.has(title.trim().toLowerCase());
}

/** A person-facing name for one side of a handoff: "Codex" or "Supervisor (Opus)". */
export function collaborationPartyName(input: {
  readonly modelSlug?: string | null | undefined;
  readonly modelLabel?: string | null | undefined;
  readonly threadTitle?: string | null | undefined;
}): string {
  const model =
    input.modelLabel?.trim() || collaborationModelName(input.modelSlug) || "Another model";
  const title = input.threadTitle?.trim();
  if (title && !isGenericThreadTitle(title) && !titlesEquivalent(title, model)) {
    return `${title} (${model})`;
  }
  return model;
}

export function checkOrderRoleLabel(role: CollaborationCheckRole): string {
  switch (role) {
    case "primary":
      return "Primary";
    case "secondary":
      return "Secondary";
    case "third":
      return "Third";
  }
}

/** e.g. "★ Claude (Primary)" or "Codex (Secondary)". */
export function labeledCheckParticipant(role: CollaborationCheckRole, modelName: string): string {
  const name = modelName.trim() || "Another model";
  const order = checkOrderRoleLabel(role);
  return role === "primary" ? `★ ${name} (${order})` : `${name} (${order})`;
}

export function firstMeaningfulLine(text: string, maxLength = 160): string {
  const line =
    text
      .split(/\r?\n/)
      .map((value) => value.trim())
      .find((value) => value.length > 0) ?? "";
  if (line.length <= maxLength) return line;
  return `${line.slice(0, Math.max(0, maxLength - 1)).trimEnd()}…`;
}

export interface CollaborationHandoffInput {
  readonly kind: CollaborationHandoffKind;
  readonly preview: string;
  readonly reason?: string | null | undefined;
  readonly sender?: {
    readonly modelSlug?: string | null | undefined;
    readonly modelLabel?: string | null | undefined;
    readonly threadTitle?: string | null | undefined;
    readonly checkRole?: Exclude<CollaborationCheckRole, "primary"> | null | undefined;
  };
  readonly receiver?: {
    readonly modelSlug?: string | null | undefined;
    readonly modelLabel?: string | null | undefined;
    readonly threadTitle?: string | null | undefined;
  };
}

export interface CollaborationHandoffPresentation {
  readonly badge: "Cross-model note" | "Model handoff";
  readonly label: string;
  readonly route: string;
  readonly summary: string;
  readonly heading: string;
}

function checkResultHeading(input: CollaborationHandoffInput): string {
  const sourceRole = input.sender?.checkRole ?? "secondary";
  const source = collaborationPartyName({
    modelSlug: input.sender?.modelSlug,
    modelLabel: input.sender?.modelLabel,
    threadTitle: null,
  });
  return `★ Primary got a check from ${labeledCheckParticipant(sourceRole, source).replace(/^★ /, "")}`;
}

/** Presentation for a queued or sent model-to-model note. Never returns the bare label "Agent". */
export function collaborationHandoffPresentation(
  input: CollaborationHandoffInput,
): CollaborationHandoffPresentation {
  const summary = firstMeaningfulLine(input.reason?.trim() || input.preview);
  const sender = collaborationPartyName({
    modelSlug: input.sender?.modelSlug,
    modelLabel: input.sender?.modelLabel,
    threadTitle: input.sender?.threadTitle,
  });
  const receiver = collaborationPartyName({
    modelSlug: input.receiver?.modelSlug,
    modelLabel: input.receiver?.modelLabel,
    threadTitle: input.receiver?.threadTitle,
  });
  const isCheckResult =
    input.kind === "check-result" ||
    (input.sender?.checkRole !== undefined && input.sender.checkRole !== null);

  if (isCheckResult) {
    const heading = checkResultHeading(input);
    return {
      badge: "Cross-model note",
      label: heading,
      route: heading,
      summary,
      heading: summary ? `${heading}: ${summary}` : heading,
    };
  }

  const receiverIsGeneric = receiver === "Another model";
  const route = receiverIsGeneric ? `${sender} to this thread` : `${sender} to ${receiver}`;
  const badge = input.kind === "queued" ? "Model handoff" : "Cross-model note";
  return {
    badge,
    label: route,
    route,
    summary,
    heading: summary ? `${route}: ${summary}` : route,
  };
}

export const QUEUED_HANDOFF_ACTION_TOOLTIPS = {
  sendNow:
    "Send this cross-model note into the chat now. The model in this thread will see it on its next turn.",
  stopAndSend: "Stop the current turn and send this cross-model note into the chat now.",
  edit: "Edit this note in the composer before sending it.",
  dismiss: "Dismiss this note without sending it to the model in this thread.",
} as const;

/** Next unused check role on a parent: first check is Secondary, then Third. */
export function nextCheckRole(
  existing: ReadonlyArray<Exclude<CollaborationCheckRole, "primary"> | null | undefined>,
): Exclude<CollaborationCheckRole, "primary"> {
  return existing.some((role) => role === "secondary") ? "third" : "secondary";
}
