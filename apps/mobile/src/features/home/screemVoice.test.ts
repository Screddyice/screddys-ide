import { MessageId, RunId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { localAnswer, voiceReply } from "./screemVoice";
it("speaks only final assistant text from the submitted voice turn", () => {
  const run = {
    id: RunId.make("own"),
    userMessageId: MessageId.make("ask"),
    status: "completed" as const,
  };
  const reply = { runId: run.id, role: "assistant" as const, streaming: false, text: "Answer" };
  const messages = [
    reply,
    { ...reply, text: "Partial", streaming: true },
    { ...reply, text: "Unrelated", runId: RunId.make("other") },
  ];
  expect(voiceReply("ask", [run], messages)).toBe("Answer");
  expect(voiceReply("other", [run], messages)).toBeNull();
  expect(voiceReply("ask", [{ ...run, status: "running" }], messages)).toBeNull();
  expect(voiceReply("ask", [{ ...run, status: "failed" }], messages)).toContain("stopped");
});
it("keeps local reads local when the snapshot disappears", () => {
  const data = {
    mac: "mac",
    synced: 1,
    priorities: null,
    tasks: [{ source: "example", title: "Inspect a sample" }],
    health: [],
    unavailable: [],
  };
  expect(localAnswer("Read my tasks.", data)).toBe("Inspect a sample");
  expect(localAnswer("Read my health summary", null)).toContain("No recent");
  expect(localAnswer("List my priorities", data)).toContain("unavailable");
  expect(localAnswer("What changed across projects?", data)).toBeNull();
});
