// @effect-diagnostics nodeBuiltinImport:off -- Creates the drafting scratch folder and checks the router's log folder.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { appendJsonLine, hostTransports, type Transports } from "./hostTransports.ts";
import {
  applyLessons,
  buildCandidates,
  buildDraftPrompt,
  buildJevRequest,
  type Candidate,
  ensureMustKeep,
  heuristicConsultLessons,
  type JevVerdict,
  type Lesson,
  lessonQuery,
  parseDrafts,
  parseLessons,
  readJevVerdict,
  type SelfPromptLogEntry,
  type SelfPromptRequest,
  sha,
} from "./SelfPromptCore.ts";

export { hostTransports, type Transports } from "./hostTransports.ts";

export interface SelfPromptChoice {
  readonly text: string;
  /** Null when the judge is off; otherwise the id in the decision log. */
  readonly decisionId: string | null;
}

export interface SelfPromptJudgeShape {
  /** Never fails: any problem returns the baseline prompt. */
  readonly choose: (request: SelfPromptRequest) => Effect.Effect<SelfPromptChoice>;
}

const passthrough: SelfPromptJudgeShape = {
  choose: (request) => Effect.succeed({ text: request.baseline, decisionId: null }),
};

/** Defaults to a pass-through so tests and hosts without the layer keep their prompts unchanged. */
export const SelfPromptJudge = Context.Reference<SelfPromptJudgeShape>(
  "t3/selfPrompt/SelfPromptJudge",
  { defaultValue: () => passthrough },
);

/** Which self-prompt site a delegation belongs to; swarm parts set it around delegateTask. */
export const CurrentSelfPromptSite = Context.Reference<"delegated_task" | "swarm_part">(
  "t3/selfPrompt/CurrentSelfPromptSite",
  { defaultValue: () => "delegated_task" },
);

const DECISION_LOG = "self-prompt-decisions.jsonl";

export class SelfPromptStepError extends Schema.TaggedError<SelfPromptStepError>()(
  "SelfPromptStepError",
  { step: Schema.String, cause: Schema.Defect() },
) {}

const isStepError = Schema.is(SelfPromptStepError);

/** Short reason from a Cause, unwrapping wrapper errors to the real one. */
const reasonOf = (cause: Cause.Cause<unknown>) => {
  let error: unknown = Cause.squash(cause);
  while (isStepError(error) || (error instanceof Error && error.cause instanceof Error)) {
    error = (error as { cause: unknown }).cause;
  }
  const text =
    error instanceof Error
      ? error.message
      : typeof (error as { message?: unknown })?.message === "string"
        ? (error as { message: string }).message
        : String(error);
  return text.slice(0, 200);
};

export interface JudgeDeps {
  readonly draft: (
    request: SelfPromptRequest,
  ) => Effect.Effect<{ readonly text: string; readonly by: string }, SelfPromptStepError>;
  readonly transports: Transports;
  readonly writeLog: (entry: SelfPromptLogEntry) => Effect.Effect<void>;
}

let decisionCounter = 0;

/** The judge itself, independent of the server's layers so tests can drive every branch. */
export function makeJudge(deps: JudgeDeps): SelfPromptJudgeShape {
  const choose = Effect.fn("SelfPromptJudge.choose")(
    function* (request: SelfPromptRequest) {
      const startedAt = yield* DateTime.now;
      const started = DateTime.toEpochMillis(startedAt);
      decisionCounter += 1;
      const decisionId = `sp-${started.toString(36)}-${sha(`${request.site}:${request.baseline}:${decisionCounter}`).slice(0, 6)}`;
      const drafted = yield* deps.draft(request).pipe(
        Effect.map((reply) => ({
          text: reply.text,
          by: reply.by as string | null,
          error: null as string | null,
        })),
        Effect.catchCause((cause) =>
          Effect.succeed({ text: "", by: null, error: reasonOf(cause) }),
        ),
      );
      const candidates: Candidate[] = buildCandidates(
        request,
        parseDrafts(drafted.text, request.baseline),
      );
      const jev = yield* Effect.tryPromise({
        try: () => deps.transports.jev(buildJevRequest(request, candidates)),
        catch: (cause) => new SelfPromptStepError({ step: "jev", cause }),
      }).pipe(
        Effect.flatMap(({ response, via }) =>
          Effect.try({
            try: () => ({
              verdict: readJevVerdict(response, candidates) as JevVerdict | null,
              via: via as string | null,
            }),
            catch: (cause) => new SelfPromptStepError({ step: "jev-receipt", cause }),
          }),
        ),
        Effect.map((ok) => ({ ...ok, error: null as string | null })),
        Effect.catchCause((cause) =>
          Effect.succeed({ verdict: null, via: null, error: reasonOf(cause) }),
        ),
      );
      let winner: Candidate;
      let decidedBy: string;
      let reason: string;
      let consult: boolean;
      let lessonsReason: string;
      let lessonsDecidedBy: "jev" | "fallback";
      if (jev.verdict !== null) {
        const verdict = jev.verdict;
        winner = candidates.find((candidate) => candidate.id === verdict.winner) ?? candidates[0]!;
        decidedBy = verdict.decidedBy;
        reason = verdict.reason;
        consult = verdict.consultLessons;
        lessonsReason = `JEV said ${consult ? "yes" : "no"}${verdict.lessonsConfidence === null ? "" : ` (${verdict.lessonsConfidence.toFixed(2)})`}`;
        lessonsDecidedBy = "jev";
      } else {
        // JEV unreachable: the model alone decides (its best draft), and the log says so.
        winner =
          candidates.find((candidate) => candidate.origin === "model_draft") ?? candidates[0]!;
        decidedBy = "model-only";
        reason = `JEV unavailable (${jev.error}); used the model's ${winner.origin === "model_draft" ? "top draft" : "original prompt"}`;
        const heuristic = heuristicConsultLessons(request);
        consult = heuristic.consult;
        lessonsReason = heuristic.reason;
        lessonsDecidedBy = "fallback";
        yield* Effect.logWarning("self-prompt.jev-unavailable", {
          site: request.site,
          reason: jev.error,
        });
      }
      let lessons: Lesson[] = [];
      let lessonsDecision: SelfPromptLogEntry["lessons"]["decision"] = consult
        ? "consulted"
        : "skipped";
      if (consult) {
        const fetched = yield* Effect.tryPromise({
          try: () => deps.transports.lessons(lessonQuery(request)),
          catch: (cause) => new SelfPromptStepError({ step: "smart-agents", cause }),
        }).pipe(
          Effect.map((text) => ({ text, error: null as string | null })),
          Effect.catchCause((cause) => Effect.succeed({ text: "", error: reasonOf(cause) })),
        );
        if (fetched.error !== null) {
          lessonsDecision = "unavailable";
          lessonsReason = `${lessonsReason}; Smart Agents unavailable (${fetched.error}), no lessons used`;
          yield* Effect.logWarning("self-prompt.smart-agents-unavailable", {
            site: request.site,
            reason: fetched.error,
          });
        } else {
          lessons = parseLessons(fetched.text);
        }
      }
      const text = applyLessons(ensureMustKeep(winner.text, request.mustKeep), lessons);
      const finished = DateTime.toEpochMillis(yield* DateTime.now);
      const entry: SelfPromptLogEntry = {
        ts: DateTime.formatIso(startedAt),
        decisionId,
        site: request.site,
        threadId: request.threadId ?? null,
        route: request.route,
        candidates: candidates.map((candidate) => ({
          id: candidate.id,
          origin: candidate.origin,
          sha: sha(candidate.text),
          chars: candidate.text.length,
        })),
        draftedBy: drafted.by,
        draftError: drafted.error,
        winner: winner.id,
        winnerOrigin: winner.origin,
        decidedBy,
        jevRoute: jev.via,
        jevScore: jev.verdict?.score ?? null,
        jevConfidence: jev.verdict?.confidence ?? null,
        jevReceipt: jev.verdict?.receipt ?? null,
        jevModel: jev.verdict?.jevModel ?? null,
        jevCostUsd: jev.verdict?.costUsd ?? null,
        reason,
        lessons: {
          decision: lessonsDecision,
          decidedBy: lessonsDecidedBy,
          reason: lessonsReason,
          ids: lessons.map((lesson) => lesson.id),
        },
        finalSha: sha(text),
        finalChars: text.length,
        elapsedMs: finished - started,
      };
      yield* deps.writeLog(entry);
      yield* Effect.logInfo("self-prompt.decision", {
        decisionId,
        site: request.site,
        winner: winner.id,
        decidedBy,
        lessons: entry.lessons.decision,
      });
      return { text, decisionId } satisfies SelfPromptChoice;
    },
    (effect, request) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("self-prompt.failed", { site: request.site, cause }).pipe(
            Effect.as({ text: request.baseline, decisionId: null } satisfies SelfPromptChoice),
          ),
        ),
      ),
  );
  return { choose };
}

/** The server's judge: Screddy's text-generation model drafts, host JEV judges, Smart Agents advises. */
const make = Effect.gen(function* () {
  const env = yield* HostProcess.Environment;
  if (env.SCREDDY_SELF_PROMPT_JEV === "off") return passthrough;
  const home = yield* HostProcess.HomeDirectory;
  const config = yield* ServerConfig.ServerConfig;
  const settings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  // Providers run in a working directory; drafting must not read a checkout.
  const scratch = NodePath.join(config.stateDir, "self-prompt-scratch");
  const routingDir = NodePath.dirname(
    env.MODEL_ROUTING_LOG?.trim() ||
      NodePath.join(home, ".local/state/model-routing/routing.jsonl"),
  );
  const logFiles = [
    NodePath.join(config.logsDir, DECISION_LOG),
    // Beside the on-device router's routing.jsonl so prompt and route decisions sit together.
    ...(NodeFS.existsSync(routingDir) ? [NodePath.join(routingDir, "self-prompt.jsonl")] : []),
  ];
  const draft = Effect.fn("SelfPromptJudge.draft")(
    function* (request: SelfPromptRequest) {
      const current = yield* settings.getSettings;
      yield* Effect.sync(() => NodeFS.mkdirSync(scratch, { recursive: true }));
      const modelSelection = current.textGenerationModelSelection;
      // generateTranscriptionPostProcessing is the providers' free-form prompt-to-text operation.
      const reply = yield* textGeneration.generateTranscriptionPostProcessing({
        cwd: scratch,
        prompt: buildDraftPrompt(request),
        modelSelection,
      });
      return {
        text: reply.transcription,
        by: `${modelSelection.instanceId}/${modelSelection.model}`,
      };
    },
    Effect.timeout("45 seconds"),
    Effect.mapError((cause) => new SelfPromptStepError({ step: "draft", cause })),
  );
  return makeJudge({
    transports: hostTransports(home, env),
    writeLog: (entry) => Effect.sync(() => appendJsonLine(logFiles, entry)),
    draft,
  });
});

export const layer = Layer.effect(SelfPromptJudge, make);
