import { describe, expect, it } from "vite-plus/test";

import {
  findTextingAssistant,
  isTextingAssistantThread,
  jarvisAvailability,
} from "./jarvisVoice.logic";

describe("findTextingAssistant", () => {
  const chat = (id: string, title: string, archived = false) => ({
    id,
    title,
    archivedAt: archived ? "2026-11-30" : null,
    deletedAt: null,
  });

  it("picks the newest live Texting assistant chat", () => {
    const found = findTextingAssistant([
      chat("a", "Fix the build"),
      chat("b", "Texting assistant", true),
      chat("c", "Texting assistant"),
      chat("d", "Texting assistant"),
    ]);
    expect(found?.id).toBe("c");
  });

  it("finds nothing when there's no assistant chat", () => {
    expect(findTextingAssistant([chat("a", "texting assistant notes")])).toBeUndefined();
  });
});

describe("isTextingAssistantThread", () => {
  it.each([
    ["Texting assistant", true],
    [" texting Assistant ", true],
    ["texting assistant notes", false],
    ["Fix the build", false],
  ])("%s → %s", (title, expected) => {
    expect(isTextingAssistantThread({ title })).toBe(expected);
  });
});

describe("jarvisAvailability", () => {
  it("talks only when the assistant is free", () => {
    expect(jarvisAvailability("ready").canStart).toBe(true);
    expect(jarvisAvailability("settled").canStart).toBe(true);
    expect(jarvisAvailability("working").canStart).toBe(false);
    expect(jarvisAvailability("offline").canStart).toBe(false);
  });

  it("pauses when the assistant waits on you", () => {
    expect(jarvisAvailability("approval")).toMatchObject({ canStart: false, needsAttention: true });
    expect(jarvisAvailability("input").needsAttention).toBe(true);
  });

  it("says how to create the assistant when there isn't one", () => {
    expect(jarvisAvailability(null).note).toMatch(/Text Screddy once/);
  });
});
