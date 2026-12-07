import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  MISSION_CONTROL_COVERS,
  missionControlCoverForLaunch,
  nextMissionControlCover,
  resetMissionControlCoverForLaunch,
} from "./MissionControlCover.logic";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe("Mission Control cover", () => {
  beforeEach(resetMissionControlCoverForLaunch);

  it("moves to a different cover on every launch and comes back round", () => {
    const storage = memoryStorage();
    const seen: string[] = [];
    for (let launch = 0; launch < MISSION_CONTROL_COVERS.length + 1; launch += 1) {
      resetMissionControlCoverForLaunch();
      seen.push(missionControlCoverForLaunch(storage));
    }
    expect(seen).toEqual([...MISSION_CONTROL_COVERS, MISSION_CONTROL_COVERS[0]]);
    for (let launch = 1; launch < seen.length; launch += 1) {
      expect(seen[launch]).not.toBe(seen[launch - 1]);
    }
  });

  it("keeps the same cover for as long as the app stays open", () => {
    const storage = memoryStorage();
    expect(missionControlCoverForLaunch(storage)).toBe(missionControlCoverForLaunch(storage));
  });

  it("starts from the first cover when the saved one is unknown or storage is blocked", () => {
    expect(nextMissionControlCover("retired-cover")).toBe(MISSION_CONTROL_COVERS[0]);
    const blocked = {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
    };
    expect(missionControlCoverForLaunch(blocked)).toBe(MISSION_CONTROL_COVERS[0]);
  });
});
