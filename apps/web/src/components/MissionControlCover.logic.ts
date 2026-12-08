/** The unbranded Team Nebula covers Mission Control sits on, in the order launches cycle through. */
export const MISSION_CONTROL_COVERS = [
  "starlight",
  "still-lake",
  "spiral-galaxy",
  "double-horizon",
] as const;
export type MissionControlCover = (typeof MISSION_CONTROL_COVERS)[number];

const STORAGE_KEY = "screddy:mission-control-cover";

/** The cover after the one the last launch showed; the first cover when there was none. */
export function nextMissionControlCover(previous: string | null): MissionControlCover {
  const index = MISSION_CONTROL_COVERS.indexOf(previous as MissionControlCover);
  return MISSION_CONTROL_COVERS[(index + 1) % MISSION_CONTROL_COVERS.length]!;
}

let launchCover: MissionControlCover | undefined;

/**
 * This launch's cover: chosen once per app start, so it stays put while the app is open and
 * the next launch moves on to a different one.
 */
export function missionControlCoverForLaunch(
  storage: Pick<Storage, "getItem" | "setItem"> | undefined = globalThis.localStorage,
): MissionControlCover {
  if (launchCover) return launchCover;
  let previous: string | null = null;
  try {
    previous = storage?.getItem(STORAGE_KEY) ?? null;
  } catch {
    // Storage can be blocked; the launch then starts from the first cover.
  }
  launchCover = nextMissionControlCover(previous);
  try {
    storage?.setItem(STORAGE_KEY, launchCover);
  } catch {
    // Nothing to remember it with; the cover still shows.
  }
  return launchCover;
}

/** Forgets this launch's choice, as a restart does. For tests. */
export function resetMissionControlCoverForLaunch() {
  launchCover = undefined;
}
