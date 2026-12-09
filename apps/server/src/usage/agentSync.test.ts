import { describe, expect, it } from "@effect/vitest";

import {
  agentSessions,
  parseAgentSyncLines,
  transcriptRoot,
  type AgentSyncEvent,
} from "./agentSync.ts";

const MINUTE = 60_000;
const NOW = Date.parse("2026-11-29T12:00:00Z");

const event = (
  sessionId: string,
  kind: AgentSyncEvent["event"],
  minutesAgo: number,
  extra: Partial<AgentSyncEvent> = {},
): AgentSyncEvent => ({
  v: 1,
  provider: "claude",
  event: kind,
  sessionId,
  at: NOW - minutesAgo * MINUTE,
  ...extra,
});

describe("parseAgentSyncLines", () => {
  it("keeps well-formed lines and skips torn, foreign and newer-version ones", () => {
    const good = JSON.stringify(event("a", "stop", 1));
    const text = [
      good,
      '{"v":1,"provider":"claude","event":"stop"',
      JSON.stringify({ ...event("b", "stop", 1), v: 2 }),
      JSON.stringify({ ...event("c", "stop", 1), provider: "grok" }),
      // Devin runs Claude Code's hooks with its own word-pair session names; its feed counts it.
      JSON.stringify(event("oval-safflower", "promptSubmit", 1)),
      JSON.stringify({ ...event("midi-bike", "stop", 1), provider: "codex" }),
      "",
    ].join("\n");
    expect(parseAgentSyncLines(text).map(({ sessionId }) => sessionId)).toEqual(["a", "midi-bike"]);
  });
});

describe("transcriptRoot", () => {
  it.each([
    ["/u/.claude-work/projects/proj/s.jsonl", "projects", "/u/.claude-work/projects"],
    ["/u/.codex/sessions/2026/11/29/rollout.jsonl", "sessions", "/u/.codex/sessions"],
    ["/u/projects/a/projects/p/s.jsonl", "projects", "/u/projects/a/projects"],
    ["/u/.claude/projects", "projects", undefined],
    ["/u/other/s.jsonl", "projects", undefined],
  ])("%s under %s is %s", (path, folder, root) => {
    expect(transcriptRoot(path, folder, "/")).toBe(root);
  });
});

describe("agentSessions", () => {
  it("derives state, turns, latest model and cwd, and drops ended and stale sessions", () => {
    const sessions = agentSessions(
      [
        event("working", "sessionStart", 200, { model: "opus", cwd: "/repo/a" }),
        event("working", "promptSubmit", 190),
        event("working", "stop", 150),
        event("working", "promptSubmit", 120, { model: "sonnet" }),
        event("idle", "promptSubmit", 30, { provider: "cursor", cwd: "/repo/b" }),
        event("idle", "stop", 20, { provider: "cursor" }),
        event("ended", "promptSubmit", 5),
        event("ended", "sessionEnd", 4),
        event("stale-idle", "stop", 61),
        event("stale-working", "promptSubmit", 361),
      ],
      NOW,
    );
    expect(sessions).toEqual([
      {
        provider: "cursor",
        sessionId: "idle",
        cwd: "/repo/b",
        model: null,
        state: "idle",
        startedAt: "2026-11-29T11:30:00.000Z",
        lastEventAt: "2026-11-29T11:40:00.000Z",
        turns: 1,
      },
      {
        provider: "claude",
        sessionId: "working",
        cwd: "/repo/a",
        model: "sonnet",
        state: "working",
        startedAt: "2026-11-29T08:40:00.000Z",
        lastEventAt: "2026-11-29T10:00:00.000Z",
        turns: 2,
      },
    ]);
  });

  it("hides peer reviews and marks sessions that run Screddy's own threads", () => {
    const sessions = agentSessions(
      [
        event("review", "promptSubmit", 1, { cwd: "/var/folders/T/agent-peer-si9b5aya" }),
        event("mine", "promptSubmit", 2, { cwd: "/repo/a" }),
        event("screddy", "promptSubmit", 3, { provider: "codex", cwd: "/repo/b" }),
        event("agent-peer-like", "stop", 4, { cwd: "/repo/agent-peer-notes/src" }),
      ],
      NOW,
      new Set(["screddy"]),
    );
    expect(sessions.map(({ sessionId, screddyThread }) => [sessionId, screddyThread])).toEqual([
      ["mine", undefined],
      ["screddy", true],
      ["agent-peer-like", undefined],
    ]);
  });

  it("names Grok Build sessions that arrive through Claude's hooks", () => {
    const sessions = agentSessions(
      [
        event("g", "promptSubmit", 2, {
          transcriptPath: "/Users/me/.grok/sessions/repo/g/updates.jsonl",
          cwd: "/repo",
        }),
        event("plain", "promptSubmit", 3, {
          transcriptPath: "/Users/me/.claude/projects/p/c.jsonl",
        }),
        event("windows", "stop", 4, {
          transcriptPath: "C:\\Users\\me\\.grok\\sessions\\s\\updates.jsonl",
        }),
      ],
      NOW,
    );
    expect(sessions.map(({ sessionId, provider }) => [sessionId, provider])).toEqual([
      ["g", "grok"],
      ["plain", "claude"],
      ["windows", "grok"],
    ]);
  });

  it("keeps a Claude and a Cursor session with the same id apart", () => {
    const sessions = agentSessions(
      [event("same", "stop", 1), event("same", "stop", 2, { provider: "cursor" })],
      NOW,
    );
    expect(sessions.map(({ provider }) => provider)).toEqual(["claude", "cursor"]);
  });
});
