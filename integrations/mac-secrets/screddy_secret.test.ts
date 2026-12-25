import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vitest";

const dir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));

describe("screddy-secret unit tests", () => {
  it("python tests pass without touching Keychain or the network", () => {
    const result = NodeChildProcess.spawnSync(
      process.env.PYTHON ?? "python3",
      ["-m", "unittest", "screddy_secret_test.py"],
      {
        cwd: dir,
        encoding: "utf-8",
      },
    );
    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
  });
});
