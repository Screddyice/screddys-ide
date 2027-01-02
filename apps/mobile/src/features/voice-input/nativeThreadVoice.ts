import { AudioModule, createAudioPlayer, getRecordingPermissionsAsync } from "expo-audio";
import { File, Paths } from "expo-file-system";
import { THREAD_VOICE_HZ } from "@t3tools/contracts";
import type { ThreadVoiceDevice } from "@t3tools/client-runtime/voice-input";
import {
  acquireAudioSession,
  activateAudioSession,
  releaseAudioSession,
} from "../../lib/audioSession";
import { uuidv4 } from "../../lib/uuid";

/** Expo's player expects a self-describing source. Only the spoken reply gets a temporary file. */
function voiceWav(pcm: Uint8Array) {
  const wav = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(wav.buffer);
  wav.set([82, 73, 70, 70]); // RIFF
  view.setUint32(4, 36 + pcm.byteLength, true);
  wav.set([87, 65, 86, 69, 102, 109, 116, 32], 8); // WAVEfmt
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, THREAD_VOICE_HZ, true);
  view.setUint32(28, THREAD_VOICE_HZ * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  wav.set([100, 97, 116, 97], 36); // data
  view.setUint32(40, pcm.byteLength, true);
  wav.set(pcm, 44);
  return wav;
}

export const nativeThreadVoice: ThreadVoiceDevice = {
  async listen(signal, feed, fail) {
    if (!(await getRecordingPermissionsAsync()).granted) return fail();
    if (signal.aborted) return;
    const token = acquireAudioSession("recording", fail);
    let stream: InstanceType<typeof AudioModule.AudioStream> | undefined;
    const stop = () => {
      try {
        stream?.stop();
      } finally {
        stream?.release();
        void releaseAudioSession(token).catch(() => {});
      }
    };
    signal.addEventListener("abort", stop, { once: true });
    if (!(await activateAudioSession(token))) return fail();
    if (signal.aborted) return;
    stream = new AudioModule.AudioStream({
      sampleRate: THREAD_VOICE_HZ,
      channels: 1,
      encoding: "int16",
    });
    stream.addListener("audioStreamBuffer", ({ data, sampleRate, channels }) => {
      if (signal.aborted) return;
      if (sampleRate !== THREAD_VOICE_HZ || channels !== 1 || data.byteLength % 2) return fail();
      feed(new Int16Array(data));
    });
    stream.addListener("audioStreamStatus", ({ isStreaming }) => {
      if (!isStreaming && !signal.aborted) fail();
    });
    await stream.start();
  },
  async play(signal, pcm) {
    if (signal.aborted) return;
    const file = new File(Paths.cache, "thread-voice-" + uuidv4() + ".wav");
    let player: ReturnType<typeof createAudioPlayer> | undefined;
    let interrupted: (() => void) | undefined;
    let cancel: (() => void) | undefined;
    const token = acquireAudioSession("playback", () => interrupted?.());
    try {
      if (!(await activateAudioSession(token))) throw new Error("Audio session unavailable");
      if (signal.aborted) return;
      file.write(voiceWav(pcm));
      const audio = createAudioPlayer(file.uri);
      player = audio;
      await new Promise<void>((resolve, reject) => {
        interrupted = () => reject(new Error("Playback interrupted"));
        cancel = () => resolve();
        signal.addEventListener("abort", cancel, { once: true });
        audio.addListener("playbackStatusUpdate", (status) => {
          if (status.didJustFinish) resolve();
          if (status.playbackState === "failed" || status.playbackState === "error")
            reject(new Error("Playback failed"));
        });
        audio.play();
      });
    } finally {
      if (cancel) signal.removeEventListener("abort", cancel);
      try {
        player?.release();
      } finally {
        void releaseAudioSession(token).catch(() => {});
        if (file.exists) file.delete();
      }
    }
  },
};
