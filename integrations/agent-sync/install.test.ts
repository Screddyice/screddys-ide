import { describe, expect, it } from "vitest";

import { eventFromHook } from "./agent-sync.mjs";
import { hookCommand, isInstalled, withAgentSync } from "./install.mjs";

const command = hookCommand(
  "/usr/bin/node",
  "/Users/me/.screddys-ide/agent-sync/agent-sync.mjs",
  "claude",
);

describe("withAgentSync", () => {
  it("adds one entry per event beside the user's own hooks, once, and removes only its own", () => {
    const own = { hooks: [{ type: "command", command: "say done" }] };
    const config = { model: "opus", hooks: { Stop: [own] } };
    const installed = withAgentSync(withAgentSync(config, "claude", command), "claude", command);
    expect(isInstalled(installed, "claude")).toBe(true);
    expect(installed.hooks.Stop).toEqual([own, { hooks: [{ type: "command", command }] }]);
    expect(installed.hooks.SessionStart).toHaveLength(1);
    expect(withAgentSync(installed, "claude", null)).toEqual(config);
  });

  it("writes Cursor's own hooks.json shape and leaves an empty one valid", () => {
    const installed = withAgentSync({}, "cursor", command);
    expect(installed.version).toBe(1);
    expect(installed.hooks.beforeSubmitPrompt).toEqual([{ command }]);
    expect(withAgentSync(installed, "cursor", null)).toEqual({ version: 1 });
  });
});

describe("eventFromHook", () => {
  it("records ids, folder, model and transcript but never the prompt", () => {
    const line = eventFromHook(
      "cursor",
      {
        hook_event_name: "beforeSubmitPrompt",
        conversation_id: "c-1",
        workspace_roots: ["/repo"],
        model: "gpt-5",
        transcript_path: "relative/not-kept.txt",
        prompt: "secret",
      },
      1,
    );
    expect(line).toEqual({
      v: 1,
      provider: "cursor",
      event: "promptSubmit",
      sessionId: "c-1",
      at: 1,
      cwd: "/repo",
      model: "gpt-5",
    });
  });

  it("ignores events it does not track and calls without a session", () => {
    expect(eventFromHook("claude", { hook_event_name: "PreToolUse", session_id: "s" }, 1)).toBe(
      undefined,
    );
    expect(eventFromHook("claude", { hook_event_name: "Stop" }, 1)).toBe(undefined);
    expect(eventFromHook("grok", { hook_event_name: "Stop", session_id: "s" }, 1)).toBe(undefined);
  });
});
