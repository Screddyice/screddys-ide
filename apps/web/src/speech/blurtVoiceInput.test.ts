import { VoiceInputController, type VoiceDraftSnapshot } from "@t3tools/client-runtime/voice-input";
import { expect, it, vi } from "vite-plus/test";

import { createBlurtVoiceInputPlatform, type BlurtDictationBridge } from "./blurtVoiceInput";

function dictate(bridge: Partial<BlurtDictationBridge>) {
  let draft: VoiceDraftSnapshot = {
    ownerKey: "thread",
    text: "Note: ",
    selection: { start: 6, end: 6 },
    revision: 1,
  };
  const close = vi.fn(async () => undefined);
  let controller: VoiceInputController;
  const platform = createBlurtVoiceInputPlatform({
    bridge: {
      open: async () => ({ ok: true }),
      turn: async () => ({ text: "" }),
      status: async () => ({ available: true, model: null }),
      close,
      stop: async () => undefined,
      ...bridge,
    },
    hasAudioConsent: () => true,
    onTakeEnded: () => void controller.stop(),
  });
  controller = new VoiceInputController({
    recorder: platform.recorder,
    getTranscriber: () => platform.transcriber,
    requestPermission: async () => ({ granted: true, canAskAgain: true }),
    configureRecording: async () => undefined,
    releaseRecording: async () => platform.cancelRecording(),
    deleteRecording: platform.deleteRecording,
    readDraft: () => draft,
    commitDraft: (text, selection) => {
      draft = { ...draft, text, selection, revision: draft.revision + 1 };
    },
    onStateChange: () => undefined,
  });
  return { controller, close, draft: () => draft };
}

it("inserts the transcript Blurt returns and closes its connection", async () => {
  let finishTake!: (text: string) => void;
  const turn = vi.fn(
    () =>
      new Promise<{ text: string }>((resolve) => {
        finishTake = (text) => resolve({ text });
      }),
  );
  const { controller, close, draft } = dictate({ turn });
  await controller.start();
  expect(controller.currentState.phase).toBe("recording");
  expect(turn).toHaveBeenCalledWith(
    expect.objectContaining({ request: { action: "listen", until: "stop" } }),
  );

  finishTake("  ship the Blurt option ");
  await vi.waitFor(() => expect(controller.currentState.phase).toBe("idle"));
  expect(draft().text).toBe("Note: ship the Blurt option");
  expect(close).toHaveBeenCalled();
});

it("keeps recording through pauses until you press stop, then inserts everything", async () => {
  let finishTake!: (text: string) => void;
  const turn = vi.fn(
    () =>
      new Promise<{ text: string }>((resolve) => {
        finishTake = (text) => resolve({ text });
      }),
  );
  const stop = vi.fn(async (_id: string) => finishTake("first part. second part."));
  const { controller, draft } = dictate({ turn, stop });
  await controller.start();
  expect(stop).not.toHaveBeenCalled();

  await controller.stop();
  expect(stop).toHaveBeenCalledTimes(1);
  await vi.waitFor(() => expect(draft().text).toBe("Note: first part. second part."));
});

it("reports why Blurt can't take dictation", async () => {
  const { controller, draft } = dictate({
    open: async () => ({ error: "Update Blurt to a version that supports IDE voice mode." }),
  });
  await controller.start();
  expect(controller.currentState).toMatchObject({
    phase: "error",
    error: "Update Blurt to a version that supports IDE voice mode.",
  });
  expect(draft().text).toBe("Note: ");
});
