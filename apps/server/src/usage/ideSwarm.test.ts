// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Builds real SQLite fixtures in a temp folder.
import { describe, expect, it } from "@effect/vitest";
import * as NodeFS from "node:fs";
import * as NodeSqlite from "node:sqlite";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import type { SwarmAgent } from "@t3tools/contracts";

import {
  levelTokenRates,
  mergeIdeSwarmAgents,
  readIdeSwarmTurns,
  rememberIdeLevel,
  type IdeSwarmTurn,
} from "./ideSwarm.ts";

const NOW = Date.parse("2026-11-30T17:30:00.000Z");
const isoAt = (ms: number) => new Date(ms).toISOString();

function turn(overrides: Partial<IdeSwarmTurn> = {}): IdeSwarmTurn {
  return {
    providerThreadId: "provider-thread:claude:1",
    nativeId: "native-1",
    driver: "claudeAgent",
    model: "claude-opus-5-5",
    usedTokens: 1_000,
    outputTokens: 10,
    updatedAtMs: NOW - 60_000,
    ...overrides,
  };
}

function agent(overrides: Partial<SwarmAgent> = {}): SwarmAgent {
  return {
    key: "grok:native-g",
    kind: "session",
    state: "running",
    provider: "grok",
    sessionId: "native-g",
    parentSessionId: null,
    model: "grok-4.7",
    cwd: "/work",
    startedAt: isoAt(NOW - 120_000),
    lastActivityAt: isoAt(NOW - 5_000),
    outputTokensPerSecond: 12,
    burnTokensPerSecond: 40,
    sessionTokens: 200_000,
    ...overrides,
  };
}

describe("levelTokenRates", () => {
  it("reports the latest level and no rate from a single sample", () => {
    expect(
      levelTokenRates([{ timestampMs: NOW, usedTokens: 309_687, outputTokens: 8 }], NOW),
    ).toEqual({
      outputTokensPerSecond: null,
      burnTokensPerSecond: null,
      sessionTokens: 309_687,
      latestModel: null,
    });
  });

  it("uses the growth across the window and does not sum the levels", () => {
    const reading = levelTokenRates(
      [
        { timestampMs: NOW - 70_000, usedTokens: 1_000, outputTokens: 10 },
        { timestampMs: NOW - 30_000, usedTokens: 5_000, outputTokens: 40 },
        { timestampMs: NOW, usedTokens: 5_300, outputTokens: 70 },
      ],
      NOW,
    );
    expect(reading?.sessionTokens).toBe(5_300);
    expect(reading?.burnTokensPerSecond).toBeCloseTo(300 / 30);
    expect(reading?.outputTokensPerSecond).toBeCloseTo(30 / 30);
  });

  it("follows context growth when output is not reported separately", () => {
    const reading = levelTokenRates(
      [
        { timestampMs: NOW - 10_000, usedTokens: 1_000, outputTokens: null },
        { timestampMs: NOW, usedTokens: 1_600, outputTokens: null },
      ],
      NOW,
    );
    expect(reading?.outputTokensPerSecond).toBeCloseTo(60);
    expect(reading?.burnTokensPerSecond).toBeCloseTo(60);
  });

  it("counts a context shrink as a measured zero rate", () => {
    const reading = levelTokenRates(
      [
        { timestampMs: NOW - 10_000, usedTokens: 8_000, outputTokens: 100 },
        { timestampMs: NOW, usedTokens: 2_000, outputTokens: 100 },
      ],
      NOW,
    );
    expect(reading?.sessionTokens).toBe(2_000);
    expect(reading?.burnTokensPerSecond).toBe(0);
    expect(reading?.outputTokensPerSecond).toBe(0);
  });
});

describe("mergeIdeSwarmAgents", () => {
  it("moves an Agent Sync session onto the provider thread and does not keep both", () => {
    const merged = mergeIdeSwarmAgents(
      [agent()],
      [
        turn({
          providerThreadId: "provider-thread:grok:1",
          nativeId: "native-g",
          driver: "grok",
          model: null,
          usedTokens: null,
          outputTokens: null,
        }),
      ],
      new Map(),
      NOW,
      isoAt,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      sessionId: "provider-thread:grok:1",
      provider: "grok",
      outputTokensPerSecond: 12,
      burnTokensPerSecond: 40,
      sessionTokens: 200_000,
      cwd: "/work",
    });
  });

  it("synthesizes a Claude thread Agent Sync never recorded", () => {
    const history = new Map([
      [
        "provider-thread:claude:1",
        rememberIdeLevel(
          rememberIdeLevel([], turn(), NOW - 2_000),
          turn({ usedTokens: 1_040, outputTokens: 18 }),
          NOW,
        ),
      ],
    ]);
    const merged = mergeIdeSwarmAgents([agent()], [turn()], history, NOW, isoAt);
    const claude = merged.find((entry) => entry.provider === "claude");
    expect(claude).toMatchObject({
      sessionId: "provider-thread:claude:1",
      model: "claude-opus-5-5",
      sessionTokens: 1_040,
    });
    expect(claude?.outputTokensPerSecond).toBeCloseTo(8 / 2);
    expect(merged.some((entry) => entry.sessionId === "native-g")).toBe(true);
  });

  it("leaves a turn with no tokens and no Agent Sync row out", () => {
    expect(
      mergeIdeSwarmAgents(
        [],
        [turn({ usedTokens: null, outputTokens: null, nativeId: null })],
        new Map(),
        NOW,
        isoAt,
      ),
    ).toEqual([]);
  });
});

describe("readIdeSwarmTurns", () => {
  it("reads the running turn's tokens and falls back to thread context usage", () => {
    const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ide-swarm-"));
    const dbPath = NodePath.join(directory, "state.sqlite");
    const database = new NodeSqlite.DatabaseSync(dbPath);
    database.exec(`
      CREATE TABLE orchestration_v2_projection_threads (
        active_provider_thread_id TEXT,
        deleted_at TEXT,
        archived_at TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_threads (
        provider_thread_id TEXT,
        driver TEXT,
        payload_json TEXT
      );
      CREATE TABLE orchestration_v2_projection_provider_turns (
        provider_turn_id TEXT,
        provider_thread_id TEXT,
        ordinal INTEGER,
        status TEXT,
        payload_json TEXT
      );
    `);
    const insertThread = database.prepare(
      `INSERT INTO orchestration_v2_projection_threads
        (active_provider_thread_id, deleted_at, archived_at) VALUES (?, NULL, NULL)`,
    );
    const insertProvider = database.prepare(
      `INSERT INTO orchestration_v2_projection_provider_threads
        (provider_thread_id, driver, payload_json) VALUES (?, ?, ?)`,
    );
    const insertTurn = database.prepare(
      `INSERT INTO orchestration_v2_projection_provider_turns
        (provider_turn_id, provider_thread_id, ordinal, status, payload_json) VALUES (?, ?, ?, ?, ?)`,
    );
    insertThread.run("pt-claude");
    insertProvider.run(
      "pt-claude",
      "claudeAgent",
      JSON.stringify({ nativeThreadRef: { nativeId: "claude-native" } }),
    );
    insertTurn.run(
      "turn-claude",
      "pt-claude",
      2,
      "running",
      JSON.stringify({
        model: "claude-opus-5-5",
        tokenUsage: { usedTokens: 309687, outputTokens: 8, updatedAt: "2026-12-01T01:29:59.000Z" },
      }),
    );
    insertThread.run("pt-grok");
    insertProvider.run(
      "pt-grok",
      "grok",
      JSON.stringify({
        nativeThreadRef: { nativeId: "grok-native" },
        contextUsage: { usedTokens: 199928 },
      }),
    );
    insertTurn.run("turn-grok", "pt-grok", 1, "running", JSON.stringify({ model: "grok-4.7" }));
    insertThread.run("pt-idle");
    insertProvider.run(
      "pt-idle",
      "cursor",
      JSON.stringify({ nativeThreadRef: { nativeId: "idle" } }),
    );
    insertTurn.run(
      "turn-idle",
      "pt-idle",
      1,
      "idle",
      JSON.stringify({ tokenUsage: { usedTokens: 10 } }),
    );
    database.close();

    try {
      const turns = readIdeSwarmTurns(dbPath);
      expect(turns).toEqual([
        {
          providerThreadId: "pt-claude",
          nativeId: "claude-native",
          driver: "claudeAgent",
          model: "claude-opus-5-5",
          usedTokens: 309687,
          outputTokens: 8,
          updatedAtMs: Date.parse("2026-12-01T01:29:59.000Z"),
        },
        {
          providerThreadId: "pt-grok",
          nativeId: "grok-native",
          driver: "grok",
          model: "grok-4.7",
          usedTokens: 199928,
          outputTokens: null,
          updatedAtMs: 0,
        },
      ]);
    } finally {
      NodeFS.rmSync(directory, { recursive: true, force: true });
    }
  });

  it("returns no turns when the database cannot be opened", () => {
    expect(readIdeSwarmTurns("/tmp/does-not-exist-ide-swarm.sqlite")).toEqual([]);
  });
});
