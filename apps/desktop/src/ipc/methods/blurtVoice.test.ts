// @effect-diagnostics nodeBuiltinImport:off -- Builds a fake Blurt support folder on disk.
import * as NodeFS from "node:fs";
import * as NodeNet from "node:net";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it, vi } from "vite-plus/test";

vi.mock("electron", () => ({ webContents: { fromId: () => null } }));

import {
  blurtListening,
  describeBlurtDictationModel,
  readBlurtDictationStatus,
} from "./blurtVoice.ts";

function blurtHome(files: Record<string, unknown>) {
  const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "blurt-home-"));
  const support = NodePath.join(home, "Library", "Application Support", "blurt");
  NodeFS.mkdirSync(support, { recursive: true });
  for (const [name, value] of Object.entries(files))
    NodeFS.writeFileSync(NodePath.join(support, name), JSON.stringify(value), { mode: 0o600 });
  return {
    home,
    [Symbol.dispose]: () => NodeFS.rmSync(home, { recursive: true, force: true }),
  };
}

it.each([
  [
    {
      provider: "local",
      localDictationEngine: "whisper",
      localWhisperModel: "large-v3-turbo-q5_0",
    },
    "Whisper large-v3-turbo-q5_0 on this Mac",
  ],
  [{ provider: "local", localDictationEngine: "parakeet" }, "parakeet on this Mac"],
  [{ provider: "groq", model: "whisper-large-v3" }, "whisper-large-v3 via groq"],
  [{ provider: "groq", model: "sk-$(rm -rf ~)\n" }, null],
])("names Blurt's dictation model from %j", (settings, expected) => {
  expect(describeBlurtDictationModel(settings)).toBe(expected);
});

it("reports whether Blurt is missing, too old, or ready, with its model", () => {
  {
    using fake = blurtHome({});
    expect(readBlurtDictationStatus(fake.home, [])).toMatchObject({ reason: "not-installed" });
  }
  {
    using fake = blurtHome({ "agent-bridge.json": { version: 1, socketPath: "/tmp/x" } });
    expect(readBlurtDictationStatus(fake.home, [])).toMatchObject({
      reason: "outdated",
      message: "Update Blurt to a version that supports IDE voice mode.",
    });
  }
  {
    using fake = blurtHome({
      "agent-bridge.json": { version: 1, socketPath: "/tmp/x", ideVoiceToken: "t".repeat(43) },
      "config.json": {
        settings: {
          provider: "local",
          localDictationEngine: "whisper",
          localWhisperModel: "large-v3-turbo-q5_0",
          apiKey: "never-read",
        },
      },
    });
    expect(readBlurtDictationStatus(fake.home, [])).toEqual({
      available: true,
      model: "Whisper large-v3-turbo-q5_0 on this Mac",
    });
  }
});

it("tells a running Blurt from a socket file a quit Blurt left behind", async () => {
  using fake = blurtHome({});
  const path = NodePath.join(fake.home, "bridge.sock");
  expect(await blurtListening(path)).toBe(false);
  const server = NodeNet.createServer((socket) => socket.destroy());
  await new Promise<void>((resolve) => server.listen(path, resolve));
  try {
    expect(await blurtListening(path)).toBe(true);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  // Closed, as after a quit: the IDE must start Blurt, not trust the old file.
  NodeFS.writeFileSync(path, "");
  expect(await blurtListening(path)).toBe(false);
});
