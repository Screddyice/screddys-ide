import { expect, it, vi } from "vite-plus/test";
import { nativeThreadVoice } from "./nativeThreadVoice";

const fixture = vi.hoisted(() => ({
  grant: true,
  releaseSession: vi.fn(async () => {}),
  stop: vi.fn(),
  release: vi.fn(),
  write: vi.fn(),
  remove: vi.fn(),
  releasePlayer: vi.fn(),
  playing: Promise.withResolvers<void>(),
  buffer: null as
    | null
    | ((frame: { data: ArrayBuffer; sampleRate: number; channels: number }) => void),
}));
vi.mock("expo-audio", () => ({
  AudioModule: {
    AudioStream: class {
      addListener(event: string, callback: typeof fixture.buffer) {
        if (event === "audioStreamBuffer") fixture.buffer = callback;
      }
      start = async () => {};
      stop = fixture.stop;
      release = fixture.release;
    },
  },
  getRecordingPermissionsAsync: async () => ({ granted: fixture.grant }),
  createAudioPlayer: () => ({
    addListener: () => {},
    play: () => fixture.playing.resolve(),
    release: fixture.releasePlayer,
  }),
}));
vi.mock("expo-file-system", () => ({
  Paths: { cache: "cache" },
  File: class {
    exists = true;
    uri = "local.wav";
    write = fixture.write;
    delete = fixture.remove;
  },
}));
vi.mock("../../lib/uuid", () => ({ uuidv4: () => "temp" }));
vi.mock("../../lib/audioSession", () => ({
  acquireAudioSession: () => ({}),
  activateAudioSession: async () => true,
  releaseAudioSession: fixture.releaseSession,
}));

it("only captures with an existing microphone grant and releases the input on stop", async () => {
  const controller = new AbortController();
  const feed = vi.fn();
  const fail = vi.fn();
  fixture.grant = false;
  await nativeThreadVoice.listen(controller.signal, feed, fail);
  expect(fail).toHaveBeenCalledTimes(1);
  expect(fixture.buffer).toBeNull();
  fixture.grant = true;
  await nativeThreadVoice.listen(controller.signal, feed, fail);
  const samples = new Int16Array([-300, 317]);
  const frame = { sampleRate: 24000, channels: 1, data: samples.buffer };
  fixture.buffer!(frame);
  expect(feed).toHaveBeenCalledExactlyOnceWith(samples);
  controller.abort();
  fixture.buffer!(frame);
  expect(feed).toHaveBeenCalledTimes(1);
  expect(fixture.release).toHaveBeenCalledTimes(1);
  expect(fixture.stop).toHaveBeenCalledTimes(1);
  expect(fixture.write).not.toHaveBeenCalled();
});

it("plays mono PCM16 at the provider rate and cleans up temporary speech when interrupted", async () => {
  const controller = new AbortController();
  const bytes = new Uint8Array([0, 1, 2, 3]);
  const playback = nativeThreadVoice.play(controller.signal, bytes);
  await fixture.playing.promise;
  const wav = fixture.write.mock.calls[0]![0] as Uint8Array;
  const header = new DataView(wav.buffer);
  expect(header.getUint32(24, true)).toBe(24000);
  expect(header.getUint16(22, true)).toBe(1);
  expect(header.getUint16(34, true)).toBe(16);
  expect(wav.slice(44)).toEqual(bytes);
  controller.abort();
  await playback;
  expect(fixture.releasePlayer).toHaveBeenCalledTimes(1);
  expect(fixture.remove).toHaveBeenCalledTimes(1);
});
