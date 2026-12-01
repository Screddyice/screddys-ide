// @effect-diagnostics nodeBuiltinImport:off -- Reads the pinned Grok CLI synchronously from disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "@effect/vitest";

import {
  DEFAULT_GROK_COMMAND,
  PINNED_GROK_VERSION,
  parseGrokPin,
  resolveGrokBinaryPath,
} from "./pinnedBinary.ts";

describe("parseGrokPin", () => {
  it("reads a version and a basename", () => {
    expect(parseGrokPin(`{"version":"${PINNED_GROK_VERSION}","binary":"grok-1.0.96"}`)).toEqual({
      version: PINNED_GROK_VERSION,
      binary: "grok-1.0.96",
    });
  });

  it("rejects path-like binary names", () => {
    expect(parseGrokPin(`{"version":"1.0.96","binary":"../escape"}`)).toBeUndefined();
    expect(parseGrokPin(`{"version":"1.0.96","binary":"foo/grok"}`)).toBeUndefined();
    expect(parseGrokPin("{")).toBeUndefined();
  });
});

describe("resolveGrokBinaryPath", () => {
  it("keeps an explicit settings path", () => {
    expect(resolveGrokBinaryPath("/opt/custom/grok", { env: { T3CODE_HOME: "/unused" } })).toBe(
      "/opt/custom/grok",
    );
  });

  it("stays on grok when T3CODE_HOME is unset, even if a pin could exist in $HOME", () => {
    expect(resolveGrokBinaryPath("grok", { env: {} })).toBe(DEFAULT_GROK_COMMAND);
    expect(resolveGrokBinaryPath(undefined, { env: {} })).toBe(DEFAULT_GROK_COMMAND);
  });

  it("uses the pinned executable when settings are the default and the pin is present", () => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "grok-pin-"));
    try {
      const pinDir = NodePath.join(home, "tools", "grok-pinned");
      const binary = NodePath.join(pinDir, "grok-1.0.96");
      NodeFS.mkdirSync(pinDir, { recursive: true });
      NodeFS.writeFileSync(binary, "#!/bin/sh\n");
      NodeFS.chmodSync(binary, 0o755);
      NodeFS.writeFileSync(
        NodePath.join(pinDir, "pin.json"),
        JSON.stringify({ version: PINNED_GROK_VERSION, binary: "grok-1.0.96" }),
      );
      expect(resolveGrokBinaryPath("grok", { env: { T3CODE_HOME: home } })).toBe(binary);
      expect(resolveGrokBinaryPath(undefined, { env: { T3CODE_HOME: home } })).toBe(binary);
    } finally {
      NodeFS.rmSync(home, { recursive: true, force: true });
    }
  });

  it("falls back to grok when pin.json is missing or the binary is not executable", () => {
    expect(
      resolveGrokBinaryPath("grok", {
        env: { T3CODE_HOME: "/tmp/no-such-screddy-home" },
        exists: () => false,
        readFile: () => {
          throw new Error("ENOENT");
        },
      }),
    ).toBe(DEFAULT_GROK_COMMAND);
  });
});
