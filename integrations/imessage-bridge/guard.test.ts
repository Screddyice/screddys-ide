import { describe, expect, it } from "vitest";

import {
  BURST_LIMIT,
  FIRST_PAUSE_MS,
  HOUR_LIMIT,
  MAX_PAUSE_MS,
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
    expect(guard.check("chat", "I haven't been able to start X yet.").ok).toBe(true);
    time.advance(20_000);
    expect(guard.check("chat", "I haven't  been able to start x yet.")).toMatchObject({ ok: false, hold: false });
    expect(guard.check("other", "I haven't been able to start X yet.").ok).toBe(true);
    time.advance(10 * 60 * 1000);
    expect(guard.check("chat", "I haven't been able to start X yet.").ok).toBe(true);
  });

  it("caps bursts and hourly volume", () => {
    const time = clock();
    const guard = sendGuard({ now: time.now });
    for (let i = 0; i < BURST_LIMIT; i++) expect(guard.check("chat", `text ${i}`).ok).toBe(true);
    expect(guard.check("chat", "one more")).toEqual({ ok: false, hold: true, reason: expect.stringMatching(/5 minutes/) });
    let sent = BURST_LIMIT;
    while (sent < HOUR_LIMIT) {
      time.advance(5 * 60 * 1000);
      for (let i = 0; i < BURST_LIMIT && sent < HOUR_LIMIT; i++, sent++) {
        expect(guard.check("chat", `later ${sent}`).ok).toBe(true);
      }
    }
    time.advance(5 * 60 * 1000);
    expect(guard.check("chat", "over the hour")).toEqual({ ok: false, hold: true, reason: expect.stringMatching(/an hour/) });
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
    expect(packParts(["One agent is running.", "Nothing finished.", "Nothing needs you."])).toEqual([
      "One agent is running.\n\nNothing finished.\n\nNothing needs you.",
    ]);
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
    expect(box.peek("chat")).toBe("Catching up on 2 updates:\n\nLogin page is almost there.\n\nNothing needs you.");
    box.clear("chat");
    expect(box.chats()).toEqual([]);
  });

  it("keeps the newest updates when they do not all fit", () => {
    const box = heldTexts({ maxChars: 80 });
    for (let i = 1; i <= 5; i++) box.add("chat", `Update ${i} ${"x".repeat(10)}`);
    const text = box.peek("chat");
    expect(text.length).toBeLessThanOrEqual(80 + 40);
    expect(text).toMatch(/older ones left out/);
    expect(text).toContain("Update 5");
    expect(text).not.toContain("Update 1 ");
  });
});
