import { type ChatFileAttachment, type ChatImageAttachment } from "../../types";
import type { ComposerContextRecord, KnownComposerContextRecord } from "@t3tools/contracts";
import { collaborationModelName, collaborationPartyName } from "@t3tools/shared/modelCollaboration";
import { asKnownContextRecord } from "~/lib/composerContextRecords";

/** A closed `[context] … [/context]` block. An unclosed tag does not match. */
const CARRIED_CONTEXT_BLOCK = /(?:^|\r?\n)\[context\]\r?\n([\s\S]*?)\r?\n\[\/context\](?=\r?\n|$)/g;

export interface CarriedConversationSplit {
  readonly context: string | null;
  readonly ownText: string;
}

/** Pull well-formed carried-context blocks out of a message. The rest is unchanged. */
export function splitCarriedConversation(text: string): CarriedConversationSplit {
  const pattern = new RegExp(CARRIED_CONTEXT_BLOCK.source, "g");
  const blocks: string[] = [];
  const parts: string[] = [];
  let cursor = 0;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    blocks.push(match[1] ?? "");
    parts.push(text.slice(cursor, start));
    cursor = start + match[0].length;
  }
  if (blocks.length === 0) return { context: null, ownText: text };
  parts.push(text.slice(cursor));
  return {
    context: blocks.join("\n\n"),
    ownText: collapseSeparatorLines(parts.join("")),
  };
}

function collapseSeparatorLines(text: string): string {
  return text
    .replace(/^\n+/, "")
    .replace(/\n+$/, "")
    .replace(/\n{3,}/g, "\n\n");
}

/** Model named on a cross-model note. Never the route label ("Another model to this thread"). */
export function carriedConversationModelName(input: {
  readonly modelSlug?: string | null | undefined;
  readonly threadTitle?: string | null | undefined;
}): string {
  return (
    collaborationModelName(input.modelSlug) ??
    collaborationPartyName({
      modelSlug: input.modelSlug,
      threadTitle: input.threadTitle,
    })
  );
}

export function userMessageFileLabel(file: Pick<ChatFileAttachment, "name" | "source">) {
  return file.source?._tag === "pasted-text" ? "Pasted text" : file.name;
}

export function resolvePreviewAnnotationImage(input: {
  record: Extract<KnownComposerContextRecord, { kind: "preview-annotation" }>;
  recordsById: ReadonlyMap<string, ComposerContextRecord>;
  userImages: ReadonlyArray<ChatImageAttachment>;
  previewImages: ReadonlyArray<ChatImageAttachment>;
  annotationRecordIds: ReadonlyArray<string>;
}): ChatImageAttachment | null {
  const screenshotRecord = input.record.screenshotContextId
    ? asKnownContextRecord(input.recordsById.get(input.record.screenshotContextId))
    : undefined;
  return (
    (screenshotRecord?.kind === "image"
      ? input.userImages.find((image) => image.id === screenshotRecord.attachmentId)
      : undefined) ??
    input.previewImages.find(
      (image) => image.name === `preview-annotation-${input.record.annotationId}.png`,
    ) ??
    input.previewImages[input.annotationRecordIds.indexOf(input.record.contextId)] ??
    null
  );
}
