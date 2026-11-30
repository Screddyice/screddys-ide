import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vitest";

import { notifyHandler } from "./notify.mjs";
import { replyBook } from "./replies.mjs";

const noon = () => new Date("2026-11-30T20:00:00Z");

function book(clock = { t: noon().getTime() }) {
  const path = NodePath.join(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "replies-")),
    "replies.json",
  );
  return { path, clock, replies: replyBook(path, { now: () => clock.t }) };
}

describe("reply routing", () => {
  it("routes an exact numbered answer to the app that asked, once", () => {
    const { replies } = book();
    replies.expect("app", { ref: "1", choices: ["yes", "no"] });
    replies.expect("app", { ref: "2", choices: ["yes", "no"] });
    expect(replies.match("No 2.")).toEqual({
      kind: "answered",
      source: "app",
      ref: "2",
      answer: "no",
    });
    expect(replies.match("yes #1")).toEqual({
      kind: "answered",
      source: "app",
      ref: "1",
      answer: "yes",
    });
    expect(replies.take("other")).toEqual([]);
    expect(replies.take("app").map((a) => [a.ref, a.answer])).toEqual([
      ["2", "no"],
      ["1", "yes"],
    ]);
    expect(replies.take("app")).toEqual([]);
    expect(replies.match("yes 1")).toEqual({ kind: "none" });
  });

  it("never takes a bare yes or a longer message meant for the assistant", () => {
    const { replies } = book();
    replies.expect("app", { ref: "1", choices: ["yes", "no"] });
    expect(replies.match("yes")).toEqual({ kind: "none" });
    expect(replies.match("yes 1 and also deploy it")).toEqual({ kind: "none" });
    expect(replies.match("maybe 1")).toEqual({ kind: "none" });
    expect(replies.open()).toHaveLength(1);
  });

  it("asks again for a number that is not open, and refuses a clash between apps", () => {
    const { replies } = book();
    replies.expect("app", { ref: "1", choices: ["yes", "no"] });
    expect(replies.match("yes 3")).toMatchObject({ kind: "ask" });
    replies.expect("other", { ref: "1", choices: ["yes", "no"] });
    expect(replies.match("yes 1")).toMatchObject({ kind: "ask" });
    expect(replies.open()).toHaveLength(2);
  });

  it("expires questions and survives a restart", () => {
    const { replies, path, clock } = book();
    replies.expect("app", { ref: "1", choices: ["yes", "no"], ttlHours: 2 });
    replies.expect("app", { ref: "2", choices: ["yes", "no"], ttlHours: 48 });
    const again = replyBook(path, { now: () => clock.t });
    expect(again.open()).toHaveLength(2);
    clock.t += 3 * 3_600_000;
    expect(again.match("yes 1")).toMatchObject({ kind: "ask" });
    expect(again.match("yes 2")).toMatchObject({ kind: "answered" });
    expect((NodeFS.statSync(path).mode & 0o777).toString(8)).toBe("600");
  });

  it("rejects malformed questions", () => {
    const { replies } = book();
    expect(replies.expect("app", { ref: "one", choices: ["yes"] })).toBe(false);
    expect(replies.expect("app", { ref: "1", choices: [] })).toBe(false);
    expect(replies.expect("app", { ref: "1", choices: ["yes please"] })).toBe(false);
  });

  it("notify opens the question only after the text was sent", async () => {
    const opened: unknown[] = [];
    const notify = notifyHandler({
      send: async () => {},
      replyTo: "+15555550100",
      now: noon,
      onExpect: (s: string, e: unknown) => opened.push([s, e]),
    });
    await notify(
      "127.0.0.1",
      JSON.stringify({
        text: "Idea 1. Reply yes 1 or no 1.",
        source: "app",
        expect: { ref: "1", choices: ["yes", "no"] },
      }),
    );
    expect(opened).toEqual([["app", { ref: "1", choices: ["yes", "no"] }]]);
    const quiet = notifyHandler({
      send: async () => {},
      replyTo: "+15555550100",
      now: () => new Date("2026-12-01T08:30:00Z"),
      onExpect: (s: string, e: unknown) => opened.push([s, e]),
    });
    expect(
      (
        await quiet(
          "127.0.0.1",
          JSON.stringify({ text: "x", source: "app", expect: { ref: "2", choices: ["yes"] } }),
        )
      ).status,
    ).toBe(202);
    expect(opened).toHaveLength(1);
  });
});
