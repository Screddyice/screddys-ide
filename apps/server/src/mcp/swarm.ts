import {
  ORCHESTRATOR_MCP_SWARM_NEXT,
  OrchestratorMcpFailure,
  type OrchestratorMcpSwarmRunInput,
  type OrchestratorMcpSwarmRunResult,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { CurrentSelfPromptSite } from "../selfPrompt/SelfPromptJudge.ts";
import type { OrchestratorMcpServiceShape } from "./OrchestratorMcpService.ts";

type SwarmService = Pick<OrchestratorMcpServiceShape, "capabilities" | "delegateTask">;
type Scope = Parameters<OrchestratorMcpServiceShape["delegateTask"]>[0];

/**
 * Runs the parts of one task in parallel as child tasks spread over several models, round
 * robin. Without named targets it uses every provider that can run a child task right now.
 * Each child starts async, so its completion wakes the caller; a part that cannot start is
 * reported in `failed` instead of stopping the rest.
 */
export const runSwarm = Effect.fn("swarm.run")(function* (
  service: SwarmService,
  scope: Scope,
  input: OrchestratorMcpSwarmRunInput,
) {
  const targets =
    input.targets ??
    (yield* service.capabilities(scope)).providers
      .filter((provider) => provider.canRunChildTask)
      .map((provider) => ({ providerInstanceId: provider.providerInstanceId }));
  if (targets.length === 0) {
    return yield* new OrchestratorMcpFailure({
      code: "orchestration_error",
      message:
        "No provider can run a child task right now. Check `orchestrator_capabilities` for why.",
    });
  }

  const started: Array<OrchestratorMcpSwarmRunResult["started"][number]> = [];
  const failed: Array<OrchestratorMcpSwarmRunResult["failed"][number]> = [];
  for (const [index, part] of input.parts.entries()) {
    const target = targets[index % targets.length]!;
    const title = part.title ?? `Part ${index + 1}`;
    const outcome = yield* Effect.result(
      service
        .delegateTask(scope, {
          task: part.task,
          title,
          target,
          isolation: input.isolation ?? "worktree",
          mode: "async",
        })
        .pipe(
          // Each part's prompt goes through the self-prompt judge as a swarm part.
          Effect.provideService(CurrentSelfPromptSite, "swarm_part"),
        ),
    );
    if (outcome._tag === "Failure") {
      failed.push({
        title,
        providerInstanceId: target.providerInstanceId ?? null,
        message: outcome.failure.message,
      });
      continue;
    }
    const task = outcome.success;
    started.push({
      title,
      taskId: task.taskId,
      childThreadId: task.childThreadId,
      ...(task.link === undefined ? {} : { link: task.link }),
      providerInstanceId: task.providerInstanceId,
      model: task.model,
    });
  }
  return {
    started,
    failed,
    next: ORCHESTRATOR_MCP_SWARM_NEXT,
  } satisfies OrchestratorMcpSwarmRunResult;
});
