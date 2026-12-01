import {
  isDelegatedAppThread,
  isProviderAvailable,
  isProviderTextGenerationCapable,
  ProviderInstanceId,
  type RunId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { defaultTextGenerationModel } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import { forkParked } from "../serverActivation.ts";
import {
  assembleSuggestionPrompt,
  readSuggestionReply,
  selectSuggestionModelFromProviders,
  type SuggestionContextMessage,
  type SuggestionProviderSnapshot,
} from "./promptSuggestion.ts";

const SUGGESTION_TIMEOUT = "8 seconds";

const providerCanSuggest = (provider: ServerProvider): boolean =>
  provider.enabled &&
  provider.installed &&
  provider.auth.status !== "unauthenticated" &&
  provider.status !== "error" &&
  isProviderAvailable(provider) &&
  isProviderTextGenerationCapable(provider);

const snapshotForSuggestion = (provider: ServerProvider): SuggestionProviderSnapshot => ({
  instanceId: provider.instanceId,
  driver: provider.driver,
  available: providerCanSuggest(provider),
  models: provider.models.map((model) => model.slug),
  fallbackModel: defaultTextGenerationModel(provider.driver),
});

const make = Effect.gen(function* () {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
  const projects = yield* ProjectService.ProjectService;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const settings = yield* ServerSettings.ServerSettingsService;
  const scope = yield* Scope.Scope;
  const attempted = new Set<string>();

  const consider = Effect.fn("PromptSuggestionWorker.consider")(
    function* (threadId: ThreadId, runId: RunId) {
      if (attempted.has(runId)) return;
      attempted.add(runId);
      // Off means no extra provider call at all. Unreadable settings count as off.
      const enabled = yield* settings.getSettings.pipe(
        Effect.map((current) => current.followUpSuggestionsEnabled),
        Effect.orElseSucceed(() => false),
      );
      if (!enabled) return;
      const thread = yield* projections.getThread(threadId).pipe(Effect.option);
      if (Option.isNone(thread) || thread.value.deletedAt !== null) return;
      if (isDelegatedAppThread(thread.value)) return;
      const shell = Option.getOrNull(
        yield* projections.getThreadShell(threadId).pipe(Effect.option),
      );
      if (shell !== null && shell.activeRunId !== null && shell.activeRunId !== runId) {
        return;
      }

      const project = yield* projects
        .getShell(thread.value.projectId)
        .pipe(Effect.catchCause(() => Effect.succeedNone));
      const projectShell = Option.getOrNull(project);
      const cwd = thread.value.worktreePath ?? projectShell?.workspaceRoot ?? null;
      if (cwd === null) return;

      const instances = yield* registry.listInstances;
      const snapshots = yield* Effect.forEach(
        instances,
        (instance) => instance.snapshot.getSnapshot,
      );
      const selected = selectSuggestionModelFromProviders(snapshots.map(snapshotForSuggestion));
      if (selected === null) {
        yield* Effect.logDebug("prompt-suggestion.no-capable-model", { threadId, runId });
        return;
      }

      const records = yield* projections
        .getThreadRecords(threadId, ["messages"])
        .pipe(Effect.option);
      const messages: SuggestionContextMessage[] = Option.isNone(records)
        ? []
        : records.value.messages.flatMap((message) =>
            (message.role === "user" || message.role === "assistant") &&
            !message.streaming &&
            message.text.trim().length > 0
              ? [{ role: message.role, text: message.text }]
              : [],
          );
      const lastFromThread = [...messages]
        .reverse()
        .find((message) => message.role === "assistant");
      const visible = shell?.latestVisibleMessage ?? null;
      const lastAssistant =
        lastFromThread?.text ?? (visible?.role === "assistant" ? visible.text : null);
      const identity = projectShell?.repositoryIdentity ?? null;
      const repo =
        identity?.displayName ??
        (identity?.owner && identity?.name ? `${identity.owner}/${identity.name}` : null) ??
        projectShell?.title ??
        null;
      const prompt = assembleSuggestionPrompt({
        goal: shell?.goal?.objective ?? null,
        title: thread.value.title,
        repo,
        branch: thread.value.branch,
        messages,
        lastAssistant,
      });
      const instance = yield* registry.getInstance(ProviderInstanceId.make(selected.instanceId));
      if (instance === undefined) return;
      // Call this provider directly. The shared text-generation helper can substitute Grok.
      const drafted = yield* instance.textGeneration
        .generateTranscriptionPostProcessing({
          cwd,
          prompt,
          modelSelection: {
            instanceId: instance.instanceId,
            model: selected.model,
            ...(selected.driver === "codex"
              ? { options: [{ id: "reasoningEffort", value: "low" }] }
              : {}),
          },
        })
        .pipe(
          Effect.timeout(SUGGESTION_TIMEOUT),
          Effect.map((result) => readSuggestionReply(result.transcription)),
          Effect.catchCause((cause) =>
            Effect.logDebug("prompt-suggestion.draft-failed", { threadId, runId, cause }).pipe(
              Effect.as(null),
            ),
          ),
        );
      if (drafted === null) return;
      const latest = Option.getOrNull(
        yield* projections.getThreadShell(threadId).pipe(Effect.option),
      );
      if (latest !== null && latest.activeRunId !== null && latest.activeRunId !== runId) {
        return;
      }
      yield* sessions.offerPromptSuggestion({ threadId, runId, text: drafted });
    },
    (effect, threadId, runId) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("prompt-suggestion.failed", { threadId, runId, cause }),
        ),
      ),
  );

  yield* forkParked(
    Stream.runForEach(orchestrator.streamDomainEvents, (event) => {
      if (event.type !== "run.updated" || event.payload.status !== "completed") return Effect.void;
      return consider(event.payload.threadId, event.payload.id).pipe(
        Effect.forkIn(scope),
        Effect.asVoid,
      );
    }),
  );
});

export const layer = Layer.effectDiscard(make);
