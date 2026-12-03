import type { BlurtDictationStatus } from "@t3tools/contracts";
import { useEffect } from "react";

import { useClientSettingsHydrated } from "../hooks/useSettings";
import { useBlurtDictationStatus } from "./blurtVoiceInput";
import { chooseAudioDestination, useAudioChoice } from "./voiceConsent";

const choseBlurt = (choice: unknown) =>
  typeof choice === "object" &&
  choice !== null &&
  "destination" in choice &&
  typeof choice.destination === "object" &&
  choice.destination !== null &&
  "kind" in choice.destination &&
  choice.destination.kind === "blurt";

/**
 * With Blurt installed, the mic dictates with Blurt (Shawn, 2026-12-02). Only turning voice off
 * is kept; any other destination is replaced by Blurt.
 */
export function shouldDefaultToBlurt(input: {
  readonly hydrated: boolean;
  readonly choice: unknown;
  readonly status: BlurtDictationStatus | null;
}): boolean {
  return (
    input.hydrated &&
    input.choice !== "off" &&
    !choseBlurt(input.choice) &&
    input.status?.available === true
  );
}

/**
 * Picks the Blurt Mac app for voice whenever the desktop app finds it installed, so the mic
 * dictates with Blurt. Without Blurt, the first press of the mic offers the usual provider setup.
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
