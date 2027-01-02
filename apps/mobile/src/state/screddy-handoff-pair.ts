import type { PersonalRouting } from "@t3tools/client-runtime/state/device-routing";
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

const mapOfIds = Schema.Record(Schema.NonEmptyString, Schema.NonEmptyString);
const isMappedPair = Schema.is(
  Schema.Struct({
    mac: EnvironmentId,
    src: EnvironmentId,
    projects: mapOfIds,
    providers: mapOfIds,
  }),
);

// The build never overrides a role the user cleared or reassigned.
export function personalRouting(mac?: string, cloud?: string): PersonalRouting | undefined {
  const routing: unknown = Constants.expoConfig?.extra?.screddyRouting;
  return mac &&
    cloud &&
    mac !== cloud &&
    isMappedPair(routing) &&
    routing.mac === mac &&
    routing.src === cloud
    ? routing
    : undefined;
}

export function pairedMachines(preferences: Preferences): Preferences["machineSwitch"] {
  if (preferences.machineSwitch !== undefined) return preferences.machineSwitch;
  const pair = selectedHandoffPair(preferences);
  return pair?.mac && pair.src && personalRouting(pair.mac, pair.src)
    ? { mac: pair.mac, cloud: pair.src }
    : undefined;
}

const fingerprint: unknown = Constants.expoConfig?.extra?.screddyAccountHash;
export const personalAccountHash =
  typeof fingerprint === "string" && /^[0-9a-f]{64}$/.test(fingerprint) ? fingerprint : undefined;
