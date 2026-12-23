import { describe, expect, it } from "vitest";

import { notifyHandler } from "./notify.mjs";

const noon = () => new Date("2026-11-30T20:00:00Z"); // noon in Los Angeles
const midnight = () => new Date("2026-12-01T08:30:00Z"); // 12:30 AM in Los Angeles

function setup(overrides = {}) {
  const sent: string[] = [];
  const notify = notifyHandler({
    send: async (text: string) => {
      sent.push(text);
    },
    replyTo: "+15555550100",
    now: noon,
    ...overrides,
  });
  return { notify, sent };
}

describe("notify route", () => {
  it("sends plain text from a loopback caller", async () => {
    const { notify, sent } = setup();
    const result = await notify(
      "127.0.0.1",
      JSON.stringify({ text: "**Needs you:** Billing page is waiting", source: "shawns-corpus" }),
    );
    expect(result.status).toBe(200);
    expect(sent).toEqual(["Needs you: Billing page is waiting"]);
  });

  it("refuses callers that are not on this Mac", async () => {
    const { notify, sent } = setup();
    expect((await notify("10.0.0.5", JSON.stringify({ text: "hi" }))).status).toBe(403);
    expect(sent).toEqual([]);
  });

  it("holds non-urgent texts in quiet hours", async () => {
    const { notify, sent } = setup({ now: midnight });
    expect((await notify("::1", JSON.stringify({ text: "Heads up: tomorrow" }))).status).toBe(202);
    expect(sent).toEqual([]);
  });

  it("caps texts per hour and rejects bad bodies", async () => {
    const { notify } = setup({ perHour: 1 });
    expect((await notify("127.0.0.1", "not json")).status).toBe(400);
    expect((await notify("127.0.0.1", JSON.stringify({ text: "x".repeat(481) }))).status).toBe(413);
    expect((await notify("127.0.0.1", JSON.stringify({ text: "one" }))).status).toBe(200);
    expect((await notify("127.0.0.1", JSON.stringify({ text: "two" }))).status).toBe(429);
  });

  it("needs a replyTo handle", async () => {
    const { notify } = setup({ replyTo: "" });
    expect((await notify("127.0.0.1", JSON.stringify({ text: "hi" }))).status).toBe(503);
  });
});

it("keeps all the paragraphs of a local notification together", async () => {
  const { notify, sent } = setup();
  const text = "One\n\nTwo\n\nThree\n\nThe conclusion.";
  await notify("127.0.0.1", JSON.stringify({ text }));
  expect(sent).toEqual([text]);
});
