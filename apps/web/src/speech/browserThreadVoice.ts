import type { ThreadVoiceDevice } from "@t3tools/client-runtime/voice-input";
import { THREAD_VOICE_HZ } from "@t3tools/contracts";
import workletUrl from "./pcmWorklet.ts?worker&url";

export function browserThreadVoice(microphone: string): ThreadVoiceDevice {
  return {
    async listen(signal, feed, fail) {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          ...(microphone ? { deviceId: { exact: microphone } } : {}),
        },
      });
      let context: AudioContext | undefined;
      let node: AudioWorkletNode | undefined;
      const stop = () => {
        node?.port.close();
        node?.disconnect();
        stream.getTracks().forEach((track) => track.stop());
        void context?.close();
      };
      if (signal.aborted) return stop();
      signal.addEventListener("abort", stop, { once: true });
      for (const track of stream.getTracks()) track.addEventListener("ended", fail, { once: true });
      context = new AudioContext({ sampleRate: THREAD_VOICE_HZ });
      await context.audioWorklet.addModule(workletUrl);
      signal.throwIfAborted();
      node = new AudioWorkletNode(context, "t3-pcm-capture", {
        channelCount: 1,
        processorOptions: { realtime: true },
      });
      node.port.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (data instanceof Float32Array)
          feed(
            Int16Array.from(data, (sample) => Math.max(-32768, Math.min(32767, sample * 32768))),
          );
        else if (data === "limit") fail();
      };
      node.onprocessorerror = fail;
      context.createMediaStreamSource(stream).connect(node);
      node.connect(context.destination);
      await context.resume();
      signal.throwIfAborted();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- AudioWorklet uses a MessagePort
      node.port.postMessage("start");
    },
    async play(signal, pcm) {
      const context = new AudioContext();
      const stop = () => {
        void context.close();
      };
      signal.addEventListener("abort", stop, { once: true });
      try {
        const data = new Int16Array(pcm.buffer);
        const buffer = context.createBuffer(1, data.length, THREAD_VOICE_HZ);
        buffer.copyToChannel(
          Float32Array.from(data, (sample) => sample / 32768),
          0,
        );
        const source = context.createBufferSource();
        source.buffer = buffer;
        source.connect(context.destination);
        await context.resume();
        signal.throwIfAborted();
        await new Promise<void>((resolve) => {
          const done = () => {
            signal.removeEventListener("abort", done);
            resolve();
          };
          source.onended = done;
          signal.addEventListener("abort", done, { once: true });
          source.start();
        });
      } finally {
        signal.removeEventListener("abort", stop);
        if (!signal.aborted) stop();
      }
    },
  };
}
