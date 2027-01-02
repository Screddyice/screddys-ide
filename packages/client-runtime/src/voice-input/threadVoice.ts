// @effect-diagnostics globalTimers:off - deadlines belong to the browser or native socket lifetime.
import {
  THREAD_VOICE_HZ,
  THREAD_VOICE_TEXT_LIMIT,
  ThreadVoiceEvent,
  type ThreadVoiceProvider,
  type OrchestrationV2Run,
  type OrchestrationV2ConversationMessage,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

export function voiceForModel(
  driver: string | undefined,
  model: string,
): ThreadVoiceProvider | null {
  if (/^(?:xai\/)?grok(?:$|[.-])/i.test(model)) return "xai";
  if (/^(?:openai\/)?(?:codex(?:$|[.-])|gpt-[\d.]+-codex(?:$|-))/i.test(model)) return "openai";
  return driver === "grok" ? "xai" : driver === "codex" ? "openai" : null;
}

export const voiceName = (provider: ThreadVoiceProvider) =>
  provider === "xai" ? "Grok Voice" : "OpenAI Voice";
export const voiceDisclosure = (provider: ThreadVoiceProvider) =>
  voiceName(provider) +
  " receives microphone audio and this thread’s replies via the connected server. Spoken requests run in this thread with its existing permissions. Voice API charges may apply.";

export type ThreadVoicePhase = "Connecting" | "Listening" | "Transcribing" | "Working" | "Speaking";
export interface ThreadVoiceDevice {
  listen: (signal: AbortSignal, feed: (pcm: Int16Array) => void, fail: () => void) => Promise<void>;
  play: (signal: AbortSignal, pcm: Uint8Array<ArrayBuffer>) => Promise<void>;
}
type Runs = readonly Pick<OrchestrationV2Run, "id" | "userMessageId" | "status">[];
type Messages = readonly Pick<
  OrchestrationV2ConversationMessage,
  "role" | "runId" | "text" | "streaming"
>[];
export type ThreadVoiceOptions = {
  provider: ThreadVoiceProvider;
  connect: (signal: AbortSignal) => Promise<string>;
  createSocket?: (url: string) => WebSocket;
  device: ThreadVoiceDevice;
  canSend: () => boolean;
  submit: (text: string) => Promise<{ id: string } | { spoken: string }>;
  onPhase: (phase: ThreadVoicePhase, text?: string) => void;
  onEnd: (reason?: string) => void;
};

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(ThreadVoiceEvent));
const lost = "Voice disconnected. Check the thread before trying again.";
const invalid = "The voice service returned an unexpected response.";

// Only one utterance may own the mic, a pending IDE command, or the speaker at a time.
export function startThreadVoice(options: ThreadVoiceOptions) {
  const controller = new AbortController();
  let recording: AbortController | undefined;
  let phase: ThreadVoicePhase = "Connecting";
  let socket: WebSocket | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let runs: Runs = [],
    messages: Messages = [];
  let pending: string | undefined;
  let output: Uint8Array[] = [];
  let length = 0;
  let playing = false;
  const active = () => !controller.signal.aborted;
  function end(reason?: string) {
    if (!active()) return;
    controller.abort();
    clearTimeout(deadline);
    recording?.abort();
    output = [];
    socket?.close();
    options.onEnd(reason);
  }
  function change(next: ThreadVoicePhase, seconds: number, text?: string) {
    phase = next;
    clearTimeout(deadline);
    deadline = setTimeout(
      () => end(next === "Listening" ? "Voice paused after silence." : lost),
      seconds * 1000,
    );
    options.onPhase(next, text);
  }
  function send(data: string | Uint8Array<ArrayBuffer>) {
    if (!active()) return;
    if (!socket || socket.readyState !== 1 || socket.bufferedAmount > 512000) return end(lost);
    try {
      socket.send(data);
    } catch {
      end(lost);
    }
  }
  function listen() {
    if (!active()) return;
    if (!options.canSend()) return end("Voice paused. Check this thread before continuing.");
    change("Listening", 60);
    const take = new AbortController();
    recording = take;
    let samples = 0;
    let silence = 0;
    let voiced = 0;
    let leading: Int16Array<ArrayBuffer>[] = [];
    let leadSize = 0;
    const feed = (pcm: Int16Array) => {
      if (take.signal.aborted || !active() || !pcm.length) return;
      if (!options.canSend()) return end("Thread changed. Voice stopped.");
      let sum = 0;
      for (const sample of pcm) sum += sample * sample;
      const speaking = sum / pcm.length > 320 * 320;
      const frame = new Int16Array(pcm);
      if (!speaking && !voiced) {
        leading.push(frame);
        leadSize += frame.length;
        while (leadSize > THREAD_VOICE_HZ / 4) leadSize -= leading.shift()!.length;
        return;
      }
      if (!voiced) {
        for (const chunk of leading) send(new Uint8Array(chunk.buffer));
        leading = [];
        change("Listening", 80);
      }
      if (speaking) voiced += frame.length;
      silence = speaking ? 0 : silence + frame.length;
      samples += frame.length;
      if (samples > THREAD_VOICE_HZ * 75) return end("Voice paused. Try a shorter request.");
      for (let i = 0; i < frame.length; i += 12000)
        send(new Uint8Array(frame.slice(i, i + 12000).buffer));
      if (silence >= THREAD_VOICE_HZ * 0.85 && active()) {
        take.abort();
        if (voiced < THREAD_VOICE_HZ * 0.1)
          return end("No clear speech detected. Please try again.");
        change("Transcribing", 30);
        send(JSON.stringify({ type: "commit" }));
      }
    };
    const fail = () => {
      if (!take.signal.aborted) end("Microphone unavailable. Check microphone access.");
    };
    void options.device.listen(take.signal, feed, fail).catch(fail);
  }
  function speak(text: string) {
    pending = undefined;
    const words = text.trim().slice(0, THREAD_VOICE_TEXT_LIMIT);
    if (!words) return end("No spoken reply. Check the thread.");
    change("Speaking", 180, words);
    send(JSON.stringify({ type: "reply", text: words }));
  }
  function update(nextRuns: Runs, nextMessages: Messages) {
    runs = nextRuns;
    messages = nextMessages;
    if (!active() || phase !== "Working" || !pending) return;
    const run = runs.find((r) => r.userMessageId === pending);
    if (!run) return;
    if (["interrupted", "failed", "cancelled", "rolled_back"].includes(run.status))
      return end("The turn stopped. Check this thread for details.");
    if (run.status !== "completed") return;
    const reply = messages.findLast(
      (m) => m.runId === run.id && m.role === "assistant" && !m.streaming && m.text.trim(),
    );
    if (reply) speak(reply.text);
  }
  async function submit(text: string) {
    if (!options.canSend()) return end("Voice paused. Check this thread before continuing.");
    if (/^(?:stop (?:voice|session)|pause(?: voice)?)[.!?]*$/i.test(text.trim())) return end();
    change("Working", 480, text);
    try {
      const result = await options.submit(text);
      if (!active()) return;
      if ("spoken" in result) return speak(result.spoken);
      pending = result.id;
      update(runs, messages);
    } catch {
      end("Could not confirm the voice turn. Check this thread before retrying.");
    }
  }
  function receive(data: unknown) {
    if (!active()) return;
    if (data instanceof ArrayBuffer) {
      if (phase !== "Speaking" || playing || !data.byteLength || data.byteLength % 2)
        return end(invalid);
      length += data.byteLength;
      if (length > THREAD_VOICE_HZ * 2 * 180) return end(invalid);
      output.push(new Uint8Array(data));
      return;
    }
    const event = decode(data);
    switch (event.type) {
      case "error":
        return end(event.message);
      case "ready":
        if (phase === "Connecting") listen();
        return;
      case "transcript":
        if (phase === "Transcribing") void submit(event.text);
        return;
      case "spoken": {
        if (phase !== "Speaking" || playing || !length) return end(invalid);
        const pcm = new Uint8Array(length);
        let offset = 0;
        for (const chunk of output) {
          pcm.set(chunk, offset);
          offset += chunk.length;
        }
        length = 0;
        output = [];
        playing = true;
        void options.device.play(controller.signal, pcm).then(
          () => {
            playing = false;
            listen();
          },
          () => end("Voice playback failed. The reply is in this thread."),
        );
      }
    }
  }
  change("Connecting", 20);
  void options
    .connect(controller.signal)
    .then((url) => {
      if (!active()) return;
      socket = (options.createSocket ?? ((target) => new WebSocket(target)))(url);
      socket.binaryType = "arraybuffer";
      socket.addEventListener("open", () =>
        send(JSON.stringify({ type: "conversation", provider: options.provider })),
      );
      socket.addEventListener("message", (event) => {
        try {
          receive(event.data);
        } catch {
          end(invalid);
        }
      });
      socket.addEventListener("close", () => end(lost));
      socket.addEventListener("error", () => end(lost));
    })
    .catch(() => end("Could not connect to voice on this server."));
  return { end, update };
}
export type ThreadVoiceSession = ReturnType<typeof startThreadVoice>;
