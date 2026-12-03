import { expect, it } from "vite-plus/test";

import { shouldDefaultToBlurt } from "./BlurtVoiceDefault";

it("dictates with Blurt whenever it is installed, unless voice is turned off", () => {
  const installed = { available: true, model: null } as const;
  const missing = {
    available: false,
    reason: "not-installed",
    message: "Install Blurt.",
  } as const;
  expect(shouldDefaultToBlurt({ hydrated: true, choice: null, status: installed })).toBe(true);
  // Voice turned off is kept; another destination is replaced; Blurt already chosen stays.
  expect(shouldDefaultToBlurt({ hydrated: true, choice: "off", status: installed })).toBe(false);
  expect(
    shouldDefaultToBlurt({
      hydrated: true,
      choice: { id: "g", destination: { kind: "cloud" } },
      status: installed,
    }),
  ).toBe(true);
  expect(
    shouldDefaultToBlurt({
      hydrated: true,
      choice: { id: "b", destination: { kind: "blurt" } },
      status: installed,
    }),
  ).toBe(false);
  expect(shouldDefaultToBlurt({ hydrated: true, choice: null, status: missing })).toBe(false);
  // Still checking, or settings not loaded yet: wait rather than guess.
  expect(shouldDefaultToBlurt({ hydrated: true, choice: null, status: null })).toBe(false);
  expect(shouldDefaultToBlurt({ hydrated: false, choice: null, status: installed })).toBe(false);
});
