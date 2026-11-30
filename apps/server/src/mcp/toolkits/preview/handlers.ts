import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as FileSystem from "effect/FileSystem";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationActInputs,
  OrchestratorMcpFailure,
  type ToolActivityIcon,
  type ThreadId,
  type PreviewAutomationOperation,
  type PreviewAutomationOpenInput,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSetColorSchemeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";

import {
  parseAttachmentUuid,
  parseAttachmentFileExtension,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../../../attachmentStore.ts";
import { resolveAttachmentRelativePath } from "../../../attachmentPaths.ts";
import * as ServerConfig from "../../../config.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import {
  chromeStuckReason,
  goalFromRequest,
  isFallbackOperation,
  runBrowsingFallback,
  urlFromInput,
  type ChromeOutcome,
} from "../../../preview/browsingFallback.ts";
import {
  createLiveDeps,
  getBrowsingFailureHistory,
} from "../../../preview/browsingFallbackLive.ts";
import { PreviewSnapshotToolkit, PreviewStandardToolkit, PreviewToolkit } from "./tools.ts";

/** Whether a preview the agent
 * said nothing about surfaces is the user's `browserAutoShowFloatingPreview`
 * preference, which is desktop-local and unreadable from here — filling in
 * `true` would silently override it for every `preview_open`.
 */
function normalizePreviewOpenInput(input: PreviewAutomationOpenInput): PreviewAutomationOpenInput {
  const open = input.open ?? input.show;
  return {
    ...input,
    ...(open === undefined ? {} : { open, show: open }),
    reuseExistingTab: input.reuseExistingTab ?? true,
  };
}

const invoke = Effect.fn("PreviewToolkit.invoke")(function* <A>(
  operation: PreviewAutomationOperation,
  input: unknown,
  timeoutMs?: number,
  tabId?: PreviewTabId,
): Effect.fn.Return<
  { result: A; toolIcon?: ToolActivityIcon },
  import("@t3tools/contracts").PreviewAutomationError | OrchestratorMcpFailure,
  | McpInvocationContext.McpInvocationContext
  | PreviewAutomationBroker.PreviewAutomationBroker
  | ServerConfig.ServerConfig
> {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  let targetTabId = tabId;
  const chromeOutcome: ChromeOutcome<A> = yield* broker
    .invoke<A>({
      onTargetTab: (resolvedTabId) => {
        targetTabId = resolvedTabId;
      },
      scope,
      operation,
      input,
      ...(timeoutMs === undefined ? {} : { timeoutMs }),
      ...(tabId === undefined ? {} : { tabId }),
    })
    .pipe(
      Effect.match({
        onSuccess: (value): ChromeOutcome<A> => ({ ok: true, value }),
        onFailure: (error): ChromeOutcome<A> => ({ ok: false, error }),
      }),
    );

  const decorate = (result: A) => {
    if (["status", "open", "navigate", "snapshot"].includes(operation))
      return Effect.succeed({ result });
    const statusTabId =
      (operation !== "evaluate" && typeof result === "object" && result !== null
        ? (result as { tabId?: PreviewTabId }).tabId
        : undefined) ?? targetTabId;
    return broker
      .invoke<PreviewAutomationStatus>({
        scope,
        operation: "status",
        input: {},
        timeoutMs: 500,
        updateCurrentTab: false,
        ...(statusTabId === undefined ? {} : { tabId: statusTabId }),
      })
      .pipe(
        Effect.orElseSucceed(() => null),
        Effect.map((page) => ({
          result,
          ...(page?.url && /^https?:\/\//i.test(page.url) && page.url.length <= 4096
            ? { toolIcon: { _tag: "website" as const, pageUrl: page.url } }
            : {}),
        })),
      );
  };

  if (!isFallbackOperation(operation)) {
    if (!chromeOutcome.ok) return yield* Effect.fail(chromeOutcome.error);
    return yield* decorate(chromeOutcome.value);
  }

  const url = urlFromInput(input);
  const threadKey = String(scope.thread.threadId);
  const history = getBrowsingFailureHistory();
  const stuck = chromeStuckReason(chromeOutcome, history, threadKey, Date.now());
  if (!stuck) {
    if (chromeOutcome.ok) {
      history.clear(threadKey);
      return yield* decorate(chromeOutcome.value);
    }
    history.record(threadKey, Date.now());
    return yield* Effect.fail(chromeOutcome.error);
  }

  const baseDir = yield* Effect.serviceOption(ServerConfig.ServerConfig).pipe(
    Effect.map((serverConfig) => (Option.isSome(serverConfig) ? serverConfig.value.baseDir : "")),
  );
  const chain = yield* Effect.tryPromise({
    try: () =>
      runBrowsingFallback(
        {
          operation,
          input,
          threadKey: String(scope.thread.threadId),
          ...(url ? { url } : {}),
          goal: goalFromRequest(operation, input, url),
        },
        createLiveDeps(baseDir, async () => chromeOutcome),
      ),
    catch: (cause) =>
      !chromeOutcome.ok
        ? chromeOutcome.error
        : new OrchestratorMcpFailure({ code: "internal", message: String(cause) }),
  });

  if (chain.ok && chain.via === "chrome" && chromeOutcome.ok) {
    return yield* decorate(chromeOutcome.value);
  }
  if (chain.ok && chain.fallback) {
    const fallbackResult = {
      available: true,
      visible: false,
      tabId: null,
      url: chain.fallback.url ?? url ?? null,
      title: chain.fallback.title ?? null,
      loading: false,
      via: chain.via,
      fallbackNote: chain.fallback.note,
      ...(chain.fallback.markdown ? { fallbackMarkdown: chain.fallback.markdown } : {}),
      ...(chain.fallback.data !== undefined ? { fallbackData: chain.fallback.data } : {}),
      ...(chain.fallback.handedOff !== undefined ? { handedOff: chain.fallback.handedOff } : {}),
    } as A;
    return {
      result: fallbackResult,
      ...(typeof fallbackResult === "object" &&
      fallbackResult !== null &&
      typeof (fallbackResult as { url?: unknown }).url === "string" &&
      /^https?:\/\//i.test((fallbackResult as { url: string }).url)
        ? {
            toolIcon: {
              _tag: "website" as const,
              pageUrl: (fallbackResult as { url: string }).url,
            },
          }
        : {}),
    };
  }
  if (!chromeOutcome.ok) return yield* Effect.fail(chromeOutcome.error);
  return yield* decorate(chromeOutcome.value);
});

const invokeTargeted = <A extends object>(
  operation: PreviewAutomationOperation,
  input: {
    readonly tabId?: PreviewTabId | undefined;
    readonly [key: string]: unknown;
  },
  timeoutMs?: number,
) => {
  const { tabId, ...operationInput } = input;
  return invoke<A>(operation, operationInput, timeoutMs, tabId).pipe(
    Effect.map(({ result, toolIcon }) => ({
      ...result,
      ...(toolIcon ? { toolIcon } : {}),
    })),
  );
};

const decodeActInput = Record.map(PreviewAutomationActInputs, (schema) =>
  Schema.decodeUnknownEffect(schema),
);

const UploadedRecordingArtifact = Schema.Struct({
  ...PreviewAutomationRecordingArtifact.fields,
  uploadedAttachmentId: Schema.optional(Schema.String),
});
const decodeUploadedRecordingArtifact = Schema.decodeUnknownEffect(UploadedRecordingArtifact);

export const claimPreviewRecording = Effect.fn("PreviewToolkit.claimRecording")(function* (
  threadId: ThreadId,
  response: unknown,
) {
  const artifact = yield* decodeUploadedRecordingArtifact(response).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewAutomationRecordingTransferError({
          threadId,
          cause,
        }),
    ),
  );
  if (!artifact.uploadedAttachmentId) {
    return yield* new PreviewAutomationRecordingDesktopUpdateRequiredError({ threadId });
  }
  const config = yield* ServerConfig.ServerConfig;
  const uuid = parseAttachmentUuid(artifact.uploadedAttachmentId);
  const extension = parseAttachmentFileExtension(artifact.uploadedAttachmentId);
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${uuid}-${extension}`;
  if (!uuid || !extension || !threadSegment || artifact.uploadedAttachmentId !== pendingId) {
    return yield* new PreviewAutomationRecordingTransferError({
      threadId,
    });
  }
  const finalId = `${threadSegment}-${uuid}-${extension}`;
  const currentPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${pendingId}.${extension}`,
  });
  const finalPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${finalId}.${extension}`,
  });
  if (!currentPath || !finalPath) {
    return yield* new PreviewAutomationRecordingTransferError({ threadId });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const validateFile = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.filterOrFail(
        (stat) =>
          stat.type === "File" &&
          Number(stat.size) === artifact.sizeBytes &&
          artifact.sizeBytes > 0 &&
          artifact.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        () => new PreviewAutomationRecordingTransferError({ threadId }),
      ),
    );
  yield* Effect.gen(function* () {
    yield* validateFile(currentPath);
    yield* fileSystem.rename(currentPath, finalPath);
  }).pipe(
    Effect.catchIf(
      (cause) =>
        cause._tag !== "PreviewAutomationRecordingTransferError" &&
        cause.reason._tag === "NotFound",
      () => validateFile(finalPath),
    ),
    Effect.mapError((cause) => new PreviewAutomationRecordingTransferError({ threadId, cause })),
  );
  const { uploadedAttachmentId: _uploadedAttachmentId, ...recording } = artifact;
  return { ...recording, id: finalId, path: finalPath };
});

const handlers = {
  preview_dialog: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("dialog", input),
  ),
  preview_status: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("status", input ?? {}),
  ),
  // Models often pass a dev server as both `url` and `target`; the target knows the environment.
  preview_open: McpToolAccess.actsAsCaller(({ target, url, ...input }) =>
    Effect.gen(function* () {
      const opened = yield* invokeTargeted<PreviewAutomationStatus>(
        "open",
        normalizePreviewOpenInput(
          target === undefined && url !== undefined ? { ...input, url } : input,
        ),
      );
      if (target === undefined || opened.tabId === null) return opened;
      return yield* invokeTargeted<PreviewAutomationStatus>("navigate", {
        target,
        tabId: opened.tabId,
      });
    }),
  ),
  preview_navigate: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("navigate", input, input.timeoutMs),
  ),
  preview_resize: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationResizeResult>("resize", input, input.timeoutMs),
  ),
  preview_set_appearance: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationSetColorSchemeResult>("setColorScheme", input),
  ),
  preview_snapshot: McpToolAccess.readsAsCaller((input) => {
    const { includeImage: _includeImage, save, ...operationInput } = input ?? {};
    // The saved file is for people, so it keeps the resolution the agent's image is capped below.
    return invokeTargeted<PreviewAutomationSnapshot>("snapshot", {
      ...operationInput,
      ...(save === true ? { fullScreenshot: true } : {}),
    });
  }),
  preview_act: McpToolAccess.actsAsCaller(({ action, ...input }) =>
    decodeActInput[action](input).pipe(
      Effect.mapError(
        (cause) => new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
      ),
      Effect.flatMap((decoded) =>
        invokeTargeted<object>(
          action,
          decoded,
          "timeoutMs" in decoded ? decoded.timeoutMs : undefined,
        ),
      ),
    ),
  ),
  preview_evaluate: McpToolAccess.actsAsCaller(({ tabId, ...input }) =>
    invoke<unknown>("evaluate", input, undefined, tabId).pipe(
      Effect.map(({ result, toolIcon }) => ({
        value: result ?? null,
        ...(toolIcon ? { toolIcon } : {}),
      })),
    ),
  ),
  preview_wait_for: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<object>("waitFor", input, input.timeoutMs),
  ),
  preview_recording_start: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationRecordingStatus>("recordingStart", input ?? {}),
  ),
  preview_recording_stop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const { tabId, ...operationInput } = input;
      const response = yield* invoke<unknown>(
        "recordingStop",
        { ...operationInput, transferToEnvironment: true },
        PREVIEW_RECORDING_STOP_TIMEOUT_MS,
        tabId,
      );
      const artifact = yield* claimPreviewRecording(scope.thread.threadId, response.result);
      return { ...artifact, ...(response.toolIcon ? { toolIcon: response.toolIcon } : {}) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PreviewToolkit.tools>;

const { preview_snapshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(PreviewStandardToolkit, standardHandlers);

export const layerSnapshot = McpToolAccess.toLayer(PreviewSnapshotToolkit, {
  preview_snapshot,
});
