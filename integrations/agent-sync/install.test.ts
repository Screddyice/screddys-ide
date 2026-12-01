import { describe, expect, it } from "vitest";

import { eventFromHook, parseHookPayload } from "./agent-sync.mjs";
import { hookCommand, isInstalled, stableNodePath, withAgentSync } from "./install.mjs";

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

describe("stableNodePath", () => {
  const exists = (path: string) => path === "/opt/homebrew/opt/node/bin/node";

  it("swaps a versioned Homebrew Cellar node for the link that survives upgrades", () => {
    expect(stableNodePath("/opt/homebrew/Cellar/node/26.13.1_2/bin/node", exists)).toBe(
      "/opt/homebrew/opt/node/bin/node",
    );
  });

  it("keeps the running node when there is no stable link or it is not a Cellar path", () => {
    expect(stableNodePath("/opt/homebrew/Cellar/node@24/24.1.0/bin/node", exists)).toBe(
      "/opt/homebrew/Cellar/node@24/24.1.0/bin/node",
    );
    expect(stableNodePath("/usr/local/bin/node", exists)).toBe("/usr/local/bin/node");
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

  it("leaves Cursor's calls to Claude Code hooks to Cursor's own hook", () => {
    const cursorCall = {
      hook_event_name: "sessionStart",
      session_id: "c-2",
      conversation_id: "c-2",
      cursor_version: "2026.11.22",
      model: "composer-2.5",
    };
    expect(eventFromHook("claude", cursorCall, 1)).toBe(undefined);
    expect(eventFromHook("codex", cursorCall, 1)).toBe(undefined);
    expect(eventFromHook("cursor", cursorCall, 1)).toMatchObject({ provider: "cursor" });
  });

  it("records a Codex Stop, including one whose assistant message exceeds the read cap", () => {
    expect(
      eventFromHook(
        "codex",
        {
          hook_event_name: "Stop",
          session_id: "thread-1",
          cwd: "/repo",
          model: "gpt-5.4",
          transcript_path: "/Users/me/.codex/sessions/2026/12/01/rollout.jsonl",
          last_assistant_message: "done",
        },
        5,
      ),
    ).toMatchObject({
      provider: "codex",
      event: "stop",
      sessionId: "thread-1",
      cwd: "/repo",
      model: "gpt-5.4",
      transcriptPath: "/Users/me/.codex/sessions/2026/12/01/rollout.jsonl",
    });

    const huge = JSON.stringify({
      hook_event_name: "Stop",
      session_id: "thread-2",
      cwd: "/repo",
      model: "gpt-5.4",
      last_assistant_message: "x".repeat(2_000_000),
    });
    expect(eventFromHook("codex", parseHookPayload(huge), 6)).toMatchObject({
      event: "stop",
      sessionId: "thread-2",
      cwd: "/repo",
      model: "gpt-5.4",
    });
    expect(JSON.stringify(parseHookPayload(huge))).not.toContain("xxxx");
  });

  it("ignores events it does not track and calls without a session", () => {
    expect(eventFromHook("claude", { hook_event_name: "PreToolUse", session_id: "s" }, 1)).toBe(
      undefined,
    );
    expect(eventFromHook("claude", { hook_event_name: "Stop" }, 1)).toBe(undefined);
    expect(eventFromHook("grok", { hook_event_name: "Stop", session_id: "s" }, 1)).toBe(undefined);
  });
});
