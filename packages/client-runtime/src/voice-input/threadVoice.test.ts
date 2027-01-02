import { expect, it, vi } from "vite-plus/test";
import { MessageId, RunId } from "@t3tools/contracts";
import { voiceForModel, startThreadVoice } from "./threadVoice.ts";

it("routes the selected model while leaving unrelated voice and dictation alone", () => {
  expect(voiceForModel("grok", "grok-4")).toBe("xai");
  expect(voiceForModel("cursor", "xai/grok-4.1")).toBe("xai");
  expect(voiceForModel("codex", "gpt-6")).toBe("openai");
  expect(voiceForModel("cursor", "gpt-5.3-codex")).toBe("openai");
  expect(voiceForModel("cursor", "auto")).toBeNull();
  expect(voiceForModel("claudeAgent", "claude-sonnet")).toBeNull();
  expect(voiceForModel("cursor", "not-grok")).toBeNull();
});

const id = MessageId.make("voice-1");
const run = { id: RunId.make("voice-run"), userMessageId: id, status: "completed" } as const;
const reply = {
  runId: run.id,
  role: "assistant",
  text: "The build passed.",
  streaming: false,
} as const;
function setup() {
  const socket = Object.assign(new EventTarget(), {
    readyState: 1,
    bufferedAmount: 0,
    send: vi.fn<(frame: unknown) => void>(),
    close: vi.fn(),
  });
  const dispatch = (data: unknown) =>
    socket.dispatchEvent(
      new MessageEvent("message", {
        data: data instanceof ArrayBuffer ? data : JSON.stringify(data),
      }),
    );
  const submit = vi.fn(async (_text: string) => ({ id }));
  const onEnd = vi.fn();
  const canSend = vi.fn(() => true);
  const play = vi.fn(async () => {});
  const listen = vi.fn(async (_signal: AbortSignal, _feed: (pcm: Int16Array) => void) => {});
  const session = startThreadVoice({
    provider: "xai",
    connect: async () => "ws://local.invalid",
    createSocket: () => socket as unknown as WebSocket,
    canSend,
    submit,
    device: { listen, play },
    onPhase: vi.fn(),
    onEnd,
  });
  const open = async () => {
    await Promise.resolve();
    socket.dispatchEvent(new Event("open"));
  };
  const record = () => {
    dispatch({ type: "ready" });
    const [signal, feed] = listen.mock.calls.at(-1)!;
    feed(new Int16Array(6000).fill(3000));
    feed(new Int16Array(24000));
    expect(signal.aborted).toBe(true);
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "commit" }));
  };
  return { open, record, dispatch, session, submit, canSend, listen, play, socket, onEnd };
}

it("sends a single turn even when its transcript is repeated and the projection beats the acknowledgement", async () => {
  const test = setup();
  await test.open();
  expect(test.socket.send).toHaveBeenCalledWith(
    JSON.stringify({ type: "conversation", provider: "xai" }),
  );
  test.record();
  const event = { type: "transcript", text: "Check my tests." };
  test.dispatch(event);
  test.dispatch(event);
  test.session.update([run], [reply]);
  await Promise.resolve();
  test.session.update([run], [reply]);
  expect(test.submit).toHaveBeenCalledExactlyOnceWith(event.text);
  const sent = test.socket.send.mock.calls.map(([frame]) => frame);
  expect(
    sent.filter((frame) => frame === JSON.stringify({ type: "reply", text: reply.text })),
  ).toHaveLength(1);
  test.dispatch(new Int16Array([13, -13]).buffer);
  test.dispatch({ type: "spoken" });
  expect(test.play).toHaveBeenCalledTimes(1);
  expect(test.listen).toHaveBeenCalledTimes(1);
  await Promise.resolve();
  expect(test.listen).toHaveBeenCalledTimes(2);
  test.dispatch(event);
  expect(test.submit).toHaveBeenCalledTimes(1);
  test.session.end();
  expect(test.listen.mock.calls[1]![0].aborted).toBe(true);
});
it("ignores unrelated, incomplete and streaming replies and ends on failure", async () => {
  const t = setup();
  await t.open();
  t.record();
  t.dispatch({ type: "transcript", text: "check" });
  await Promise.resolve();
  t.session.update([{ ...run, userMessageId: MessageId.make("other") }], [reply]);
  t.session.update([{ ...run, status: "running" }], [reply]);
  t.session.update(
    [run],
    [
      { ...reply, streaming: true },
      { ...reply, runId: null },
    ],
  );
  expect(t.socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: "commit" }));
  t.session.update([{ ...run, status: "failed" }], [reply]);
  expect(t.onEnd).toHaveBeenCalledOnce();
  expect(t.play).not.toHaveBeenCalled();
});
it("does not enable the microphone when access is missing", async () => {
  const t = setup();
  await t.open();
  t.dispatch({ type: "error", message: "Voice needs API access." });
  t.dispatch({ type: "ready" });
  expect(t.onEnd).toHaveBeenCalledExactlyOnceWith("Voice needs API access.");
  expect(t.listen).not.toHaveBeenCalled();
});
it("discards a late transcript after a change of thread or permissions", async () => {
  const t = setup();
  await t.open();
  t.record();
  t.canSend.mockReturnValue(false);
  t.dispatch({ type: "transcript", text: "Check the tests" });
  expect(t.submit).not.toHaveBeenCalled();
  expect(t.socket.close).toHaveBeenCalledTimes(1);
});
it("stops on silence, cancellation or a spoken stop command without submitting", async () => {
  const t = setup();
  await t.open();
  t.dispatch({ type: "ready" });
  t.listen.mock.calls[0]![1](new Int16Array(24000));
  expect(t.socket.send).toHaveBeenCalledTimes(1);
  t.record();
  t.dispatch({ type: "transcript", text: "Stop session." });
  expect(t.onEnd).toHaveBeenCalledExactlyOnceWith(undefined);
  expect(t.submit).not.toHaveBeenCalled();
});
it("never replays an unconfirmed turn after a dropped connection", async () => {
  const t = setup();
  await t.open();
  t.record();
  t.submit.mockRejectedValueOnce(new Error("lost ack"));
  t.dispatch({ type: "transcript", text: "test" });
  await Promise.resolve();
  t.socket.dispatchEvent(new Event("close"));
  t.dispatch({ type: "transcript", text: "test" });
  t.session.update([run], [reply]);
  expect(t.submit).toHaveBeenCalledTimes(1);
  expect(t.play).not.toHaveBeenCalled();
  expect(t.onEnd).toHaveBeenCalledOnce();
});
