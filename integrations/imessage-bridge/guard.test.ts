import { describe, expect, it } from "vitest";

import {
  BURST_LIMIT,
  FIRST_PAUSE_MS,
  HOUR_LIMIT,
  MAX_PAUSE_MS,
  MIN_INTERVAL_MS,
  heldTexts,
  packParts,
  sendGuard,
} from "./guard.mjs";

const clock = () => {
  let at = 1_000_000;
  return { now: () => at, advance: (ms: number) => (at += ms) };
};

describe("sendGuard", () => {
  it("holds back the same text to the same chat for 10 minutes", () => {
    const time = clock();
    const guard = sendGuard({ now: time.now });
    const nudge = "I haven't been able to start the login page task yet.";
    expect(guard.check("chat", nudge).ok).toBe(true);
    time.advance(5 * 60 * 1000);
    expect(guard.check("chat", nudge.replace("been", " been").toUpperCase())).toMatchObject({
      ok: false,
      hold: false,
    });
    expect(guard.check("other", nudge).ok).toBe(true);
    time.advance(5 * 60 * 1000);
    expect(guard.check("chat", nudge).ok).toBe(true);
  });

  it("lets a short reply like Done. repeat after a minute", () => {
    const time = clock();
    const guard = sendGuard({ now: time.now });
    expect(guard.check("chat", "Done.").ok).toBe(true);
    time.advance(30_000);
    expect(guard.check("chat", "done.")).toMatchObject({
      ok: false,
      hold: false,
      reason: expect.stringMatching(/last minute/),
    });
    time.advance(30_000);
    expect(guard.check("chat", "Done.").ok).toBe(true);
    time.advance(2 * 60 * 1000);
    expect(guard.check("chat", "Done.").ok).toBe(true);
  });

  it("still stops a short text repeating in a loop", () => {
    const time = clock();
    const guard = sendGuard({ now: time.now });
    let sent = 0;
    // A loop sending "Still working." every 20 seconds for an hour.
    for (let tick = 0; tick < 180; tick++, time.advance(20_000)) {
      if (guard.check("chat", "Still working.").ok) sent += 1;
    }
    expect(sent).toBeLessThanOrEqual(HOUR_LIMIT);
    expect(sent).toBeLessThanOrEqual(60);
  });

  it("caps bursts and hourly volume", () => {
    const time = clock();
    const guard = sendGuard({ now: time.now });
    for (let i = 0; i < BURST_LIMIT; i++) {
      expect(guard.check("chat", `text ${i}`).ok).toBe(true);
      expect(guard.check("chat", "immediate").reason).toMatch(/20 seconds/);
      time.advance(MIN_INTERVAL_MS);
    }
    expect(guard.check("chat", "one more")).toEqual({
      ok: false,
      hold: true,
      reason: expect.stringMatching(/5 minutes/),
    });
    let sent = BURST_LIMIT;
    while (sent < HOUR_LIMIT) {
      time.advance(5 * 60 * 1000);
      for (let i = 0; i < BURST_LIMIT && sent < HOUR_LIMIT; i++, sent++) {
        expect(guard.check("chat", `later ${sent}`).ok).toBe(true);
        time.advance(MIN_INTERVAL_MS);
      }
    }
    time.advance(5 * 60 * 1000);
    expect(guard.check("chat", "over the hour")).toEqual({
      ok: false,
      hold: true,
      reason: expect.stringMatching(/an hour/),
    });
  });

  it("pauses after repeated failures, longer each time, and resets on success", () => {
    const time = clock();
    const guard = sendGuard({ now: time.now });
    guard.record(false);
    guard.record(false);
    expect(guard.pausedFor()).toBe(0);
    guard.record(false);
    expect(guard.pausedFor()).toBe(FIRST_PAUSE_MS);
    expect(guard.check("chat", "while paused")).toMatchObject({ ok: false, hold: true });
    time.advance(FIRST_PAUSE_MS);
    expect(guard.check("chat", "after pause").ok).toBe(true);
    for (let i = 0; i < 3; i++) guard.record(false);
    expect(guard.pausedFor()).toBe(FIRST_PAUSE_MS * 2);
    for (let trip = 0; trip < 10; trip++) for (let i = 0; i < 3; i++) guard.record(false);
    expect(guard.pausedFor()).toBe(MAX_PAUSE_MS);
    time.advance(MAX_PAUSE_MS);
    guard.record(true);
    for (let i = 0; i < 3; i++) guard.record(false);
    expect(guard.pausedFor()).toBe(FIRST_PAUSE_MS);
  });
});

describe("packParts", () => {
  it("packs paragraphs into as few texts as fit", () => {
    expect(packParts(["One agent is running.", "Nothing finished.", "Nothing needs you."])).toEqual(
      ["One agent is running.\n\nNothing finished.\n\nNothing needs you."],
    );
    expect(packParts(["a".repeat(30), "b".repeat(30), "c".repeat(30)], 70)).toEqual([
      `${"a".repeat(30)}\n\n${"b".repeat(30)}`,
      "c".repeat(30),
    ]);
  });
});

describe("heldTexts", () => {
  it("combines held texts into one catch-up text, skipping repeats", () => {
    const box = heldTexts();
    box.add("chat", "Login page is almost there.");
    box.add("chat", "Login page is  almost there.");
    expect(box.peek("chat")).toBe("Login page is almost there.");
    box.add("chat", "Nothing needs you.");
    expect(box.peek("chat")).toBe(
      "Catching up on 2 updates:\n\nLogin page is almost there.\n\nNothing needs you.",
    );
    box.clear("chat");
    expect(box.chats()).toEqual([]);
  });

  it("tracks which chat memories the held texts belong to until cleared", () => {
    const box = heldTexts();
    box.add("chat", "First update.", "memory-a");
    box.add("chat", "Second update.", "memory-a");
    box.add("chat", "Third update.");
    expect(box.memoryKeys("chat")).toEqual(["memory-a"]);
    box.clear("chat");
    expect(box.memoryKeys("chat")).toEqual([]);
  });

  it("drains oldest first across batches without losing text", () => {
    const box = heldTexts({ maxChars: 80 });
    for (let i = 1; i <= 5; i++) box.add("chat", `Update ${i} ${"x".repeat(10)}`);
    const batches = [];
    while (box.size("chat")) {
      const batch = box.batch("chat");
      expect(batch.text.length).toBeLessThanOrEqual(80);
      batches.push(batch.text);
      box.ack("chat", batch);
    }
    expect(batches.join(" ").match(/Update \d/g)).toEqual([
      "Update 1",
      "Update 2",
      "Update 3",
      "Update 4",
      "Update 5",
    ]);
  });
});
