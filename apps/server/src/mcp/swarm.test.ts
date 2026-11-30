import { assert, it } from "@effect/vitest";
import {
  NodeId,
  OrchestratorMcpFailure,
  ProviderInstanceId,
  ThreadId,
  type OrchestratorMcpCapabilitiesResult,
  type OrchestratorMcpDelegateTaskInput,
  type OrchestratorMcpDelegateTaskResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { runSwarm } from "./swarm.ts";

const provider = (id: string, canRun = true) => ({
  providerInstanceId: ProviderInstanceId.make(id),
  driverKind: id,
  displayName: id,
  models: [{ id: `${id}-model` }],
  canRunChildTask: canRun,
  canRunCrossProviderChildTask: canRun,
  constraints: canRun ? [] : ["not authenticated"],
});

const capabilities = (providers: ReadonlyArray<ReturnType<typeof provider>>) =>
  ({ providers }) as unknown as OrchestratorMcpCapabilitiesResult;

/** A stand-in service: records each delegation and refuses tasks containing "boom". */
const fakeService = (providers: ReadonlyArray<ReturnType<typeof provider>>) => {
  const delegated: Array<OrchestratorMcpDelegateTaskInput> = [];
  return {
    delegated,
    service: {
      capabilities: () => Effect.succeed(capabilities(providers)),
      delegateTask: (_scope: unknown, input: OrchestratorMcpDelegateTaskInput) => {
        delegated.push(input);
        if (input.task.includes("boom")) {
          return Effect.fail(
            new OrchestratorMcpFailure({ code: "orchestration_error", message: "provider down" }),
          );
        }
        const n = delegated.length;
        return Effect.succeed({
          taskId: NodeId.make(`task-${n}`),
          childThreadId: ThreadId.make(`thread-${n}`),
          providerInstanceId: input.target!.providerInstanceId!,
          model: input.target?.model ?? null,
        } as unknown as OrchestratorMcpDelegateTaskResult);
      },
    },
  };
};

const scope = {} as never;

it.effect("spreads the parts over every provider that can run a child, in parallel", () =>
  Effect.gen(function* () {
    const { service, delegated } = fakeService([
      provider("claude"),
      provider("codex"),
      provider("grok", false),
    ]);
    const result = yield* runSwarm(service, scope, {
      parts: [
        { title: "API", task: "Build the API" },
        { title: "UI", task: "Build the UI" },
        { task: "Write the docs" },
      ],
    });

    assert.deepStrictEqual(
      delegated.map((input) => [
        String(input.target?.providerInstanceId),
        input.isolation,
        input.mode,
      ]),
      [
        ["claude", "worktree", "async"],
        ["codex", "worktree", "async"],
        ["claude", "worktree", "async"],
      ],
    );
    assert.deepStrictEqual(
      result.started.map((task) => [
        task.title,
        String(task.taskId),
        String(task.providerInstanceId),
      ]),
      [
        ["API", "task-1", "claude"],
        ["UI", "task-2", "codex"],
        ["Part 3", "task-3", "claude"],
      ],
    );
    assert.deepStrictEqual(result.failed, []);
  }),
);

it.effect("uses the models you name, and reports a part that could not start", () =>
  Effect.gen(function* () {
    const { service } = fakeService([provider("claude")]);
    const result = yield* runSwarm(service, scope, {
      parts: [
        { title: "One", task: "fine" },
        { title: "Two", task: "boom" },
      ],
      targets: [{ providerInstanceId: ProviderInstanceId.make("cursor"), model: "composer" }],
      isolation: "shared",
    });

    assert.deepStrictEqual(
      result.started.map((task) => [task.title, String(task.providerInstanceId), task.model]),
      [["One", "cursor", "composer"]],
    );
    assert.deepStrictEqual(
      result.failed.map((part) => [part.title, String(part.providerInstanceId), part.message]),
      [["Two", "cursor", "provider down"]],
    );
  }),
);

it.effect("fails loudly when no provider can run a child task", () =>
  Effect.gen(function* () {
    const { service, delegated } = fakeService([provider("grok", false)]);
    const exit = yield* Effect.exit(runSwarm(service, scope, { parts: [{ task: "x" }] }));
    assert.isTrue(exit._tag === "Failure");
    assert.strictEqual(delegated.length, 0);
  }),
);
