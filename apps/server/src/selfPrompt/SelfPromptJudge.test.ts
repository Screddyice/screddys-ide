// @effect-diagnostics nodeBuiltinImport:off -- Writes fake host launchers for the transport test.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import { describe, expect, it } from "@effect/vitest";

import type { SelfPromptLogEntry, SelfPromptRequest } from "./SelfPromptCore.ts";
import {
  hostTransports,
  makeJudge,
  SelfPromptStepError,
  type Transports,
} from "./SelfPromptJudge.ts";

const deployRequest: SelfPromptRequest = {
  site: "swarm_part",
  goal: "Release the API",
  baseline: "Run the database migration and deploy the API to production",
  route: { instanceId: "codex", model: "gpt-5.5", source: "delegate-target" },
  threadId: "thread-1",
};

const confident = (winner: string, lessons: "yes" | "no") => {
  const p = { c1: 0.04, c2: 0.04, c3: 0.04, [winner]: 0.88, needs_review: 0 };
  const answer = { type: "choice", choice: winner, confidence: 0.88, probabilities: p };
  return {
    id: "gen-dec-test",
    model: "typesafe/jev-1.13",
    answers: {
      best_prompt: answer,
      specific: answer,
      grounded: answer,
      testable: answer,
      model_fit: answer,
      consult_lessons: {
        type: "choice",
        choice: lessons,
        confidence: 0.9,
        probabilities: { yes: lessons === "yes" ? 0.9 : 0.1, no: lessons === "yes" ? 0.1 : 0.9 },
      },
    },
    usage: { cost: 0.00002 },
  };
};

function harness(
  transports: Partial<Transports>,
  draftText = "Draft one with tests\n===\nDraft two",
) {
  const logs: SelfPromptLogEntry[] = [];
  const lessonCalls: string[] = [];
  const judge = makeJudge({
    draft: () => Effect.succeed({ text: draftText, by: "claudeAgent/claude-haiku-4-5" }),
    transports: {
      jev: transports.jev ?? (async () => ({ response: confident("c2", "no"), via: "fake" })),
      lessons:
        transports.lessons ??
        (async (task) => {
          lessonCalls.push(task);
          return "#8210 [new_info relevance 0.68]\nUse the bootstrap script for prod migrations.";
        }),
    },
    writeLog: (entry) => Effect.sync(() => void logs.push(entry)),
  });
  return { judge, logs, lessonCalls };
}

describe("self-prompt judge", () => {
  it.effect(
    "JEV picks a model draft and says yes to lessons: lessons are fetched and injected",
    () =>
      Effect.gen(function* () {
        const { judge, logs, lessonCalls } = harness({
          jev: async () => ({ response: confident("c2", "yes"), via: "jev-decide-local" }),
        });
        const choice = yield* judge.choose(deployRequest);
        expect(choice.text.startsWith("Draft one with tests")).toBe(true);
        expect(choice.text).toContain("[#8210] Use the bootstrap script");
        expect(lessonCalls).toHaveLength(1);
        const [entry] = logs;
        expect(entry).toMatchObject({
          site: "swarm_part",
          winner: "c2",
          winnerOrigin: "model_draft",
          decidedBy: "jev",
          jevRoute: "jev-decide-local",
          jevScore: 0.88,
          jevReceipt: "gen-dec-test",
          lessons: { decision: "consulted", decidedBy: "jev", ids: ["8210"] },
        });
        expect(entry!.candidates).toHaveLength(3);
        // The log keeps hashes and lengths, never prompt text.
        expect(JSON.stringify(entry)).not.toContain("Draft one");
        expect(entry!.decisionId).toBe(choice.decisionId);
      }),
  );

  it.effect("JEV says no to lessons: Smart Agents is not called", () =>
    Effect.gen(function* () {
      const { judge, logs, lessonCalls } = harness({});
      const choice = yield* judge.choose({ ...deployRequest, baseline: "Rename the helper" });
      expect(lessonCalls).toHaveLength(0);
      expect(choice.text).not.toContain("Lessons from past work");
      expect(logs[0]!.lessons).toMatchObject({ decision: "skipped", decidedBy: "jev", ids: [] });
    }),
  );

  it.effect("JEV unreachable: uses the model's top draft and the keyword gate, and logs it", () =>
    Effect.gen(function* () {
      const { judge, logs, lessonCalls } = harness({
        jev: async () => {
          throw new Error("no JEV route on this machine");
        },
      });
      const choice = yield* judge.choose(deployRequest);
      expect(choice.text.startsWith("Draft one with tests")).toBe(true);
      expect(lessonCalls).toHaveLength(1);
      expect(logs[0]).toMatchObject({
        decidedBy: "model-only",
        jevRoute: null,
        lessons: { decision: "consulted", decidedBy: "fallback" },
      });
      expect(logs[0]!.reason).toContain("JEV unavailable (no JEV route on this machine)");
    }),
  );

  it.effect("Smart Agents unreachable: no lessons, logged as unavailable", () =>
    Effect.gen(function* () {
      const { judge, logs } = harness({
        jev: async () => ({ response: confident("c3", "yes"), via: "fake" }),
        lessons: async () => {
          throw new Error("smart-agents launcher not found");
        },
      });
      const choice = yield* judge.choose(deployRequest);
      expect(choice.text).toBe("Draft two");
      expect(logs[0]!.lessons.decision).toBe("unavailable");
      expect(logs[0]!.lessons.reason).toContain("smart-agents launcher not found");
    }),
  );

  it.effect("drafting fails: JEV still gates lessons for the original prompt", () =>
    Effect.gen(function* () {
      const logs: SelfPromptLogEntry[] = [];
      const judge = makeJudge({
        draft: () =>
          Effect.fail(
            new SelfPromptStepError({ step: "draft", cause: new Error("provider unavailable") }),
          ),
        transports: {
          jev: async (payload) => {
            expect(Object.keys((payload as { questions: object }).questions)).toEqual([
              "consult_lessons",
            ]);
            return { response: confident("c1", "no"), via: "fake" };
          },
          lessons: async () => "",
        },
        writeLog: (entry) => Effect.sync(() => void logs.push(entry)),
      });
      const choice = yield* judge.choose(deployRequest);
      expect(choice.text).toBe(deployRequest.baseline);
      expect(logs[0]).toMatchObject({ decidedBy: "single-candidate", winner: "c1" });
      expect(logs[0]!.draftError).toContain("provider unavailable");
    }),
  );

  it.effect("keeps the restart safety text in whatever wins", () =>
    Effect.gen(function* () {
      const { judge } = harness(
        { jev: async () => ({ response: confident("c2", "no"), via: "fake" }) },
        "Resume the billing fix and rerun its tests",
      );
      const choice = yield* judge.choose({
        ...deployRequest,
        site: "restart_continuation",
        mustKeep: "Confirm before repeating.",
      });
      expect(choice.text).toBe(
        "Resume the billing fix and rerun its tests\n\nConfirm before repeating.",
      );
    }),
  );
});

describe("host transports", () => {
  it("talks to jev-decide-local and the Smart Agents MCP launcher over stdio", async () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "self-prompt-"));
    const jev = NodePath.join(dir, "jev-decide-local");
    NodeFS.writeFileSync(
      jev,
      `#!/usr/bin/env node\nlet s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const q=Object.keys(JSON.parse(s).questions);console.log(JSON.stringify({id:"r1",model:"m",answers:{asked:q}}))});\n`,
      { mode: 0o755 },
    );
    const sa = NodePath.join(dir, "smart-agents-mcp");
    NodeFS.writeFileSync(
      sa,
      `#!/usr/bin/env node\nconst rl=require("readline").createInterface({input:process.stdin});rl.on("line",l=>{const m=JSON.parse(l);if(m.id===1)console.log(JSON.stringify({jsonrpc:"2.0",id:1,result:{}}));if(m.id===2)console.log(JSON.stringify({jsonrpc:"2.0",id:2,result:{isError:false,content:[{type:"text",text:"#42 [x]\\n"+m.params.arguments.task}]}}))});\n`,
      { mode: 0o755 },
    );
    const transports = hostTransports(dir, {
      PATH: process.env.PATH,
      MODEL_ROUTING_JEV_LOCAL: jev,
      SCREDDY_SMART_AGENTS_COMMAND: sa,
    });
    const reply = await transports.jev({
      state: { text: "x" },
      questions: { consult_lessons: {} },
    });
    expect(reply.via).toBe("jev-decide-local");
    expect(reply.response).toMatchObject({ answers: { asked: ["consult_lessons"] } });
    expect(await transports.lessons("deploy safely")).toBe("#42 [x]\ndeploy safely");
    NodeFS.rmSync(dir, { recursive: true, force: true });
  });

  it("reports no route when neither the local launcher nor a key exists", async () => {
    const transports = hostTransports("/nonexistent-home", { PATH: process.env.PATH });
    await expect(transports.jev({})).rejects.toThrow("no JEV route on this machine");
    await expect(transports.lessons("x")).rejects.toThrow("smart-agents launcher not found");
  });
});
