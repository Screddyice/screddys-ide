import { it, expect } from "vite-plus/test";
import { keepSnapshot, readSnapshot } from "./desktopSnapshot";
const data = {
  mac: "owner",
  synced: 1000,
  priorities: [],
  tasks: null,
  health: [{ source: "2026-12-01", title: "100 steps" }],
  unavailable: ["email"],
};
it("keeps empty and unavailable sources distinct", () => {
  expect(readSnapshot(JSON.stringify(data), "owner", 1000)).toEqual(data);
});
it("rejects a different host, partial transfer, expired or future snapshots", () => {
  const raw = JSON.stringify(data);
  expect(readSnapshot(raw, "other", 1000)).toBeNull();
  expect(readSnapshot(raw.slice(0, -1), "owner", 1000)).toBeNull();
  expect(readSnapshot(raw, "owner", 1801000)).toBeNull();
  expect(readSnapshot(raw, "owner", -90000)).toBeNull();
});

it("retains fresh paired context through interrupted reads until replacement or expiry", () => {
  const next = { ...data, synced: 2000 };
  expect(keepSnapshot(data, null, "owner", 2000)).toBe(data);
  expect(keepSnapshot(data, next, "owner", 2000)).toBe(next);
  expect(keepSnapshot(next, data, "owner", 2000)).toBe(next);
  expect(keepSnapshot(data, null, "other", 2000)).toBeNull();
  expect(keepSnapshot(data, null, "owner", 1801000)).toBeNull();
});
