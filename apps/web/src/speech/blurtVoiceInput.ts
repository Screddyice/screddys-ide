import {
  VoiceTranscriptionError,
  type PreparedVoiceTranscription,
  type VoiceRecorder,
} from "@t3tools/client-runtime/voice-input";

import type { BlurtDictationStatus } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { randomUUID } from "../lib/utils";

const bridges = new WeakMap<object, ReturnType<typeof readBridge>>();

function readBridge(bridge: NonNullable<Window["desktopBridge"]>) {
  const {
    openBlurtVoice,
    turnBlurtVoice,
    stopBlurtVoice,
    closeBlurtVoice,
    getBlurtDictationStatus,
  } = bridge;
  return openBlurtVoice && turnBlurtVoice && closeBlurtVoice && getBlurtDictationStatus
    ? {
        open: openBlurtVoice,
        turn: turnBlurtVoice,
        stop: stopBlurtVoice,
        close: closeBlurtVoice,
        status: getBlurtDictationStatus,
      }
    : null;
}

/** The desktop app's Blurt client on macOS; stable per bridge so effects can depend on it. */
export function blurtDictationBridge() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  if (!bridge || !/mac/i.test(window.navigator.platform)) return null;
  if (!bridges.has(bridge)) bridges.set(bridge, readBridge(bridge));
  return bridges.get(bridge) ?? null;
}
const UNSUPPORTED: BlurtDictationStatus = {
  available: false,
  reason: "unsupported-platform",
  message: "Blurt transcription needs the IDE desktop app on macOS.",
};

/** Whether Blurt can take dictation here; null while the desktop app checks. */
export function useBlurtDictationStatus(): BlurtDictationStatus | null {
  const bridge = blurtDictationBridge();
  const [status, setStatus] = useState<BlurtDictationStatus | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the desktop main process about the installed Blurt app
  useEffect(() => {
    if (!bridge) return;
    let live = true;
    void bridge.status().then(
      (next) => live && setStatus(next),
      () =>
        live &&
        setStatus({
          available: false,
          reason: "not-installed",
          message: "Couldn’t check the Blurt Mac app.",
        }),
    );
    return () => {
      live = false;
    };
  }, [bridge]);
  return bridge ? status : UNSUPPORTED;
}

export type BlurtDictationBridge = NonNullable<ReturnType<typeof blurtDictationBridge>>;

/**
 * One dictation take through the Blurt Mac app. Blurt owns the microphone, ends the take on its
 * own, and transcribes it with whatever dictation model it is set to use.
 */
export function createBlurtVoiceInputPlatform(input: {
  readonly bridge: BlurtDictationBridge;
  readonly hasAudioConsent: () => boolean;
  /** Blurt ended the take itself, so the recording should finish. */
  readonly onTakeEnded: () => void;
}) {
  let connection: string | null = null;
  let take: Promise<string> | null = null;

  const release = () => {
    const id = connection;
    connection = null;
    take = null;
    if (id) void input.bridge.close(id).catch(() => undefined);
  };

  const recorder: VoiceRecorder = {
    uri: null,
    prepareToRecordAsync: async (signal) => signal?.throwIfAborted(),
    record: () => {
      const id = connection;
      if (!id) return;
      // With stop available the take runs through pauses until you press stop.
      const request = input.bridge.stop
        ? ({ action: "listen", until: "stop" } as const)
        : ({ action: "listen" } as const);
      take = input.bridge.turn({ id, request }).then((result) => {
        if ("error" in result)
          throw new VoiceTranscriptionError({
            code: "transcription-failed",
            message: result.error,
          });
        return "text" in result ? result.text.trim() : "";
      });
      take.then(
        () => connection === id && input.onTakeEnded(),
        () => connection === id && input.onTakeEnded(),
      );
    },
    // Stopping asks Blurt to end the take; the transcript arrives through the pending turn.
    stop: async () => {
      const id = connection;
      if (id && take && input.bridge.stop) await input.bridge.stop(id).catch(() => undefined);
    },
  };

  const prepare = async ({
    signal,
  }: {
    readonly signal: AbortSignal;
  }): Promise<PreparedVoiceTranscription> => {
    release();
    const id = randomUUID();
    connection = id;
    const opened = await input.bridge
      .open(id)
      .catch(() => ({ error: "Could not connect to Blurt." }));
    if (signal.aborted || connection !== id || "error" in opened) {
      if (connection === id) release();
      signal.throwIfAborted();
      throw new VoiceTranscriptionError({
        code: "unavailable",
        message: "error" in opened ? opened.error : "Could not connect to Blurt.",
      });
    }
    // Cancelling aborts this signal; finishing closes the connection after the transcript arrives.
    signal.addEventListener("abort", () => connection === id && release(), { once: true });
    return {
      locale: "auto",
      transcribe: () =>
        Promise.reject(
          new VoiceTranscriptionError({
            code: "transcription-failed",
            message: "Blurt did not record this take.",
          }),
        ),
      streaming: {
        finish: async ({ signal: finishSignal }) => {
          const pending = take;
          if (!pending) {
            release();
            throw new VoiceTranscriptionError({
              code: "transcription-failed",
              message: "Blurt did not record this take.",
            });
          }
          const onAbort = () => release();
          finishSignal.addEventListener("abort", onAbort, { once: true });
          try {
            const text = await pending;
            finishSignal.throwIfAborted();
            if (!input.hasAudioConsent())
              throw new VoiceTranscriptionError({
                code: "cancelled",
                message: "The transcription destination changed.",
              });
            return text;
          } finally {
            finishSignal.removeEventListener("abort", onAbort);
            release();
          }
        },
      },
    };
  };

  return {
    recorder,
    // The controller releases the audio session before it asks for the transcript, so a take in
    // progress outlives this; only a connection that never started a take closes here.
    cancelRecording: () => {
      if (!take) release();
    },
    deleteRecording: (_uri: string) => undefined,
    transcriber: { prepare },
  };
}
