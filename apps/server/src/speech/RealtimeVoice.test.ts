import { expect, it } from "vite-plus/test";
import { createVoiceBridge } from "./RealtimeVoice.ts";

it.each(["xai", "openai"] as const)(
  "keeps %s speech attached to one IDE reply per utterance",
  (provider) => {
    const requests: unknown[] = [];
    const replies: unknown[] = [];
    const bridge = createVoiceBridge(
      provider,
      (msg) => requests.push(msg),
      (msg) => replies.push(msg),
    );
    bridge.open();
    expect(requests[0]).toMatchObject({
      type: "session.update",
      session:
        provider === "xai"
          ? { voice: "eve", turn_detection: null }
          : {
              type: "realtime",
              audio: { input: { turn_detection: null }, output: { voice: "marin" } },
            },
    });
    bridge.receive({ type: "session.updated" });
    bridge.write(new Uint8Array(9600));
    bridge.write({ type: "commit" });
    const transcript = {
      type: "conversation.item.input_audio_transcription.completed",
      item_id: "input",
      transcript: "  fix the tests  ",
    };
    bridge.receive(transcript);
    bridge.receive(transcript);
    expect(replies).toEqual([{ type: "ready" }, { type: "transcript", text: "fix the tests" }]);
    expect(requests).toHaveLength(3);
    bridge.write({ type: "reply", text: "All tests pass." });
    expect(requests.at(-1)).toEqual({ type: "response.create" });
    bridge.receive({ type: "response.output_audio.delta", delta: "AAE=" });
    bridge.receive({ type: "response.done", response: { status: "completed" } });
    expect(replies.slice(-2)).toEqual([new Uint8Array([0, 1]), { type: "spoken" }]);
    bridge.receive(transcript);
    expect(replies).toHaveLength(4);
    bridge.write(new Uint8Array(9600));
    bridge.write({ type: "commit" });
    bridge.receive(transcript);
    expect(replies).toHaveLength(4);
  },
);

it("rejects out-of-order synthesis and hides upstream error contents", () => {
  const replies: unknown[] = [];
  const bridge = createVoiceBridge(
    "openai",
    () => {},
    (e) => replies.push(e),
  );
  expect(() => bridge.write({ type: "reply", text: "Free speech" })).toThrow();
  bridge.receive({ type: "error", error: { message: "sensitive" } });
  expect(JSON.stringify(replies)).not.toContain("sensitive");
  expect(replies[0]).toMatchObject({ type: "error" });
});
