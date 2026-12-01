import { expect, it } from "vite-plus/test";

import { shouldDefaultToBlurt } from "./BlurtVoiceDefault";

it("picks Blurt only when it is installed and nobody has chosen a voice destination", () => {
  const installed = { available: true, model: null } as const;
  const missing = {
    available: false,
    reason: "not-installed",
    message: "Install Blurt.",
  } as const;
  expect(shouldDefaultToBlurt({ hydrated: true, choice: null, status: installed })).toBe(true);
  // Voice turned off, or another destination picked, is a choice to keep.
  expect(shouldDefaultToBlurt({ hydrated: true, choice: "off", status: installed })).toBe(false);
  expect(
    shouldDefaultToBlurt({
      hydrated: true,
      choice: { id: "g", destination: { kind: "cloud" } },
      status: installed,
    }),
  ).toBe(false);
  expect(shouldDefaultToBlurt({ hydrated: true, choice: null, status: missing })).toBe(false);
  // Still checking, or settings not loaded yet: wait rather than guess.
  expect(shouldDefaultToBlurt({ hydrated: true, choice: null, status: null })).toBe(false);
  expect(shouldDefaultToBlurt({ hydrated: false, choice: null, status: installed })).toBe(false);
});
