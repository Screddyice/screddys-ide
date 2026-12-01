import type { BlurtDictationStatus } from "@t3tools/contracts";
import { useEffect } from "react";

import { useClientSettingsHydrated } from "../hooks/useSettings";
import { useBlurtDictationStatus } from "./blurtVoiceInput";
import { chooseAudioDestination, useAudioChoice } from "./voiceConsent";

/**
 * Blurt becomes the voice destination only when nobody has chosen one yet. Turning voice off,
 * or picking any other destination, is a choice and is never replaced.
 */
export function shouldDefaultToBlurt(input: {
  readonly hydrated: boolean;
  readonly choice: unknown;
  readonly status: BlurtDictationStatus | null;
}): boolean {
  return input.hydrated && input.choice === null && input.status?.available === true;
}

/**
 * Picks the Blurt Mac app for voice the first time the desktop app finds it installed, so dictation
 * and Blurt mode work without setup. Without Blurt, the first press of the mic offers the usual
 * provider setup.
 */
export function BlurtVoiceDefault() {
  const hydrated = useClientSettingsHydrated();
  const choice = useAudioChoice();
  const status = useBlurtDictationStatus();
  const pick = shouldDefaultToBlurt({ hydrated, choice, status });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records Blurt as the voice destination in local storage once the desktop app reports it installed
  useEffect(() => {
    if (pick) chooseAudioDestination({ kind: "blurt" });
  }, [pick]);
  return null;
}
