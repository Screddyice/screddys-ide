import { describe, expect, it } from "vitest";

import { BURST_LIMIT, FIRST_PAUSE_MS, HOUR_LIMIT, MAX_PAUSE_MS, capParts, sendGuard } from "./guard.mjs";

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
    expect(guard.check("chat", "I haven't  been able to start x yet.").ok).toBe(false);
    expect(guard.check("other", "I haven't been able to start X yet.").ok).toBe(true);
    time.advance(10 * 60 * 1000);
    expect(guard.check("chat", "I haven't been able to start X yet.").ok).toBe(true);
  });

  it("caps bursts and hourly volume", () => {
    const time = clock();
    const guard = sendGuard({ now: time.now });
    for (let i = 0; i < BURST_LIMIT; i++) expect(guard.check("chat", `text ${i}`).ok).toBe(true);
    expect(guard.check("chat", "one more")).toEqual({ ok: false, reason: expect.stringMatching(/5 minutes/) });
    let sent = BURST_LIMIT;
    while (sent < HOUR_LIMIT) {
      time.advance(5 * 60 * 1000);
      for (let i = 0; i < BURST_LIMIT && sent < HOUR_LIMIT; i++, sent++) {
        expect(guard.check("chat", `later ${sent}`).ok).toBe(true);
      }
    }
    time.advance(5 * 60 * 1000);
    expect(guard.check("chat", "over the hour")).toEqual({ ok: false, reason: expect.stringMatching(/an hour/) });
  });

  it("pauses after repeated failures, longer each time, and resets on success", () => {
    const time = clock();
    const guard = sendGuard({ now: time.now });
    guard.record(false);
    guard.record(false);
    expect(guard.pausedFor()).toBe(0);
    guard.record(false);
    expect(guard.pausedFor()).toBe(FIRST_PAUSE_MS);
    expect(guard.check("chat", "while paused").ok).toBe(false);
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

describe("capParts", () => {
  it("folds overflow into the last text instead of dropping it", () => {
    expect(capParts(["a", "b"])).toEqual(["a", "b"]);
    expect(capParts(["a", "b", "c", "d", "e", "f"])).toEqual(["a", "b", "c", "d\n\ne\n\nf"]);
  });
});
