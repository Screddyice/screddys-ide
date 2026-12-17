import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import Constants from "expo-constants";
import type { Preferences } from "../persistence/mobile-preferences";

const isHostPair = Schema.is(Schema.Struct({ mac: EnvironmentId, src: EnvironmentId }));

export function selectedHandoffPair(preferences: Preferences) {
  // A partial or empty pair is an explicit opt-out. Never refill a cleared role.
  if (preferences.handoffPair !== undefined) return preferences.handoffPair;
  const defaults: unknown = Constants.expoConfig?.extra?.screddyHandoff;
  return isHostPair(defaults) && defaults.mac !== defaults.src ? defaults : undefined;
}

const fingerprint: unknown = Constants.expoConfig?.extra?.screddyAccountHash;
export const personalAccountHash =
  typeof fingerprint === "string" && /^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : undefined;
