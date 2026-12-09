import { describe, expect, it } from "vite-plus/test";

import { freedBytesFromOutput } from "./packageCaches.ts";

describe("freedBytesFromOutput", () => {
  it("reads the total each cache tool prints, and null when it prints none", () => {
    expect(freedBytesFromOutput("Pruning cache at: /c\nRemoved 1204 files (2.5GiB)")).toBe(
      Math.round(2.5 * 1024 ** 3),
    );
    expect(freedBytesFromOutput("Content garbage-collected: 12 (34567 bytes)")).toBe(34567);
    expect(freedBytesFromOutput("Removed 31 packages")).toBeNull();
    expect(freedBytesFromOutput("No unused entries found")).toBeNull();
  });
});
