import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  RunId,
  ThreadId,
  type OrchestrationV2ServerCommand,
  type OrchestrationV2DomainEvent,
  type ThreadPromptMode,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as FollowUpDraft from "./FollowUpDraft.ts";
import * as SelfPromptJudge from "./SelfPromptJudge.ts";
import * as ThreadSelfPromptWorker from "./ThreadSelfPromptWorker.ts";

const NEXT = "Store the Bitwarden API key in the Keychain.";

/** Finishes one run and returns what the worker sent. */
const finishRun = Effect.fn("test.finishRun")(function* (options: {
  readonly name: string;
  readonly promptMode?: ThreadPromptMode;
  readonly fromImessage?: boolean;
  /** The user's choice while the next prompt is being drafted. */
  readonly choosesMeanwhile?: ThreadPromptMode;
}) {
  const threadId = ThreadId.make(`thread:${options.name}`);
  const runId = RunId.make(`run:${options.name}`);
  const sent: OrchestrationV2ServerCommand[] = [];
  let promptMode = options.promptMode;
  const sweep = yield* Deferred.make<Effect.Effect<void>>();
  const read = yield* Deferred.make<void>();
  const layerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
    prefix: "t3-self-prompt-",
  });
  yield* Effect.gen(function* () {
    if (options.fromImessage) {
      const fs = yield* FileSystem.FileSystem;
      const { baseDir } = yield* ServerConfig.ServerConfig;
      yield* fs.writeFileString(
        `${baseDir}/imessage-task-ledger.json`,
        `{"tasks":[{"threadId":"${threadId}","status":"running","title":"Unlock Bitwarden"}]}`,
      );
    }
    const event = {
      type: "run.updated",
      payload: { id: runId, threadId, status: "completed" },
    } as OrchestrationV2DomainEvent;
    yield* Layer.build(
      ThreadSelfPromptWorker.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(Scheduler.Scheduler)({
              register: <E, R>(_name: string, run: Effect.Effect<void, E, R>) =>
                Effect.context<R>().pipe(
                  Effect.flatMap((context) =>
                    Deferred.succeed(sweep, run.pipe(Effect.provideContext(context), Effect.orDie)),
                  ),
                  Effect.asVoid,
                ),
            }),
            Layer.mock(Orchestrator.OrchestratorV2)({
              streamDomainEvents: Stream.make(event).pipe(
                Stream.concat(Stream.fromEffectDrain(Deferred.succeed(read, undefined))),
                Stream.concat(Stream.never),
              ),
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadShell: () =>
                Effect.succeed({
                  id: threadId,
                  title: "Unlock Bitwarden",
                  status: "completed",
                  latestRunId: runId,
                  settledOverride: null,
                  archivedAt: null,
                  pendingRuntimeRequest: null,
                  latestVisibleMessage: null,
                  hasActionableProposedPlan: false,
                  providerInstanceId: "codex",
                  modelSelection: { instanceId: "codex", model: "gpt-6" },
                  ...(promptMode === undefined ? {} : { promptMode }),
                } as never),
              getThreadRecords: () =>
                Effect.succeed({
                  messages: [
                    { id: "m1", role: "user", text: "Unlock Bitwarden and sync the vault" },
                    {
                      id: "m2",
                      role: "assistant",
                      text: "The CLI is signed in. Next I'll store the API key in the Keychain.",
                    },
                  ],
                } as never),
            }),
            Layer.mock(ThreadManagement.ThreadManagementService)({
              dispatch: (command) =>
                Effect.sync(() => {
                  sent.push(command);
                  return {} as never;
                }),
            }),
            Layer.mock(FollowUpDraft.FollowUpDraft)({
              suggest: () =>
                Effect.sync(() => {
                  promptMode = options.choosesMeanwhile ?? promptMode;
                  return NEXT;
                }),
            }),
            Layer.mock(SelfPromptJudge.SelfPromptJudge)({
              choose: () => Effect.succeed({ text: NEXT } as never),
            }),
          ),
        ),
      ),
    );
    yield* Deferred.await(read);
    yield* yield* Deferred.await(sweep);
  }).pipe(Effect.provide(layerConfig));
  return sent.map((command) =>
    command.type === "thread.metadata.update" ? command.promptMode : command.type,
  );
});

it.layer(NodeServices.layer)("ThreadSelfPromptWorker", (it) => {
  it.effect.each([
    [{ name: "auto", promptMode: "auto" }, ["message.dispatch"]],
    [{ name: "standard", promptMode: "standard", fromImessage: true }, []],
    [{ name: "manual" }, []],
    // Records the mode it ran in, so the thread's label says Auto.
    [{ name: "texted", fromImessage: true }, ["auto", "message.dispatch"]],
    [{ name: "changed", promptMode: "auto", choosesMeanwhile: "standard" }, []],
  ] as const)("prompts only an Auto thread: %o", ([options, expected]) =>
    Effect.gen(function* () {
      assert.deepEqual(yield* finishRun(options), [...expected]);
    }).pipe(Effect.scoped),
  );
});
