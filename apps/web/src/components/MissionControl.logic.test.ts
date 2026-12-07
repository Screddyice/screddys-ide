import { describe, expect, it } from "vite-plus/test";

import {
  addTokenSample,
  clearRetainedThroughputSamples,
  noteThroughputSample,
  resolveThroughput,
  retainThroughputSample,
  retainedThroughputSamples,
  throughputFromSamples,
  missionControlThreadView,
  outsideAgentRows,
  summarizeRunningAgents,
  tokensPerMinute,
  googleTasksBelow,
} from "./MissionControl.logic";

describe("summarizeRunningAgents", () => {
  it("counts only running rows and pairs each family with today's tokens", () => {
    const rows = [
      { provider: "claude", status: "running" },
      { provider: "claude", status: "running" },
      { provider: "claude", status: "recent" },
      { provider: "openai", status: "completed" },
      { provider: "nebos", status: "running" },
    ] as const;
    const today = [
      { provider: "claude", totalTokens: 1_200_000 },
      { provider: "codex", totalTokens: 50_000 },
    ] as const;
    expect(summarizeRunningAgents(rows, today)).toEqual([
      { provider: "claude", running: 2, todayTokens: 1_200_000 },
      { provider: "openai", running: 0, todayTokens: 50_000 },
      { provider: "nebos", running: 1, todayTokens: null },
    ]);
  });

  it("leaves tokens unknown when no usage report has arrived", () => {
    expect(summarizeRunningAgents([{ provider: "cursor", status: "running" }], null)).toEqual([
      { provider: "cursor", running: 1, todayTokens: null },
    ]);
  });
});

describe("missionControlThreadView", () => {
  it.each([
    ["working", "running"],
    ["preparing", "running"],
    ["ready", "attention"],
    ["approval", "attention"],
    ["failed", "attention"],
    ["settled", null],
    ["waiting", null],
    ["offline", null],
  ] as const)("puts a %s thread under %s", (status, view) => {
    expect(missionControlThreadView(status)).toBe(view);
  });
});

describe("tokensPerMinute", () => {
  const at = (minutes: number) => Date.parse("2026-11-24T05:00:00Z") + minutes * 60_000;

  it("averages the tokens added between two usage reads", () => {
    expect(tokensPerMinute({ tokens: 1_000, atMs: at(0) }, { tokens: 7_000, atMs: at(2) })).toBe(
      3_000,
    );
    expect(tokensPerMinute({ tokens: 1_000, atMs: at(0) }, { tokens: 1_000, atMs: at(5) })).toBe(0);
  });

  it("has no rate without an earlier read, or across midnight when today's total resets", () => {
    expect(tokensPerMinute(null, { tokens: 7_000, atMs: at(2) })).toBeNull();
    expect(
      tokensPerMinute({ tokens: 9_000, atMs: at(0) }, { tokens: 100, atMs: at(2) }),
    ).toBeNull();
    expect(
      tokensPerMinute({ tokens: 1_000, atMs: at(2) }, { tokens: 2_000, atMs: at(2) }),
    ).toBeNull();
  });
});

describe("throughputFromSamples", () => {
  const at = (seconds: number) => Date.parse("2026-11-24T05:00:00Z") + seconds * 1000;
  const reads = (...pairs: [number, number][]) =>
    pairs.reduce<ReturnType<typeof addTokenSample>>(
      (samples, [seconds, tokens]) => addTokenSample(samples, { tokens, atMs: at(seconds) }),
      [],
    );

  it("measures across at least 45 seconds, so reads seconds apart don't read as 0/min", () => {
    // Three readers share the usage report, so reads can land seconds apart.
    expect(throughputFromSamples(reads([0, 1_000], [5, 1_000]))).toBeNull();
    expect(throughputFromSamples(reads([0, 1_000], [55, 4_000], [60, 4_000]))).toBe(3_000);
  });

  it("starts over at midnight and drops reads older than five minutes", () => {
    expect(throughputFromSamples(reads([0, 9_000], [60, 100]))).toBeNull();
    expect(reads([0, 1], [200, 2], [400, 3]).map(({ tokens }) => tokens)).toEqual([2, 3]);
  });
});

describe("outsideAgentRows", () => {
  it("takes Claude, Codex and Cursor from Agent Sync and keeps only uncovered desktop feeds", () => {
    const desktop = (id: string, source: string) => ({
      id,
      provider: "grok" as const,
      source,
      title: id,
      detail: "",
      status: "running" as const,
      updatedAt: null,
      url: null,
    });
    const session = (sessionId: string, extra: object = {}) => ({
      provider: "codex" as const,
      sessionId,
      cwd: "/repo/app",
      model: "gpt-5",
      state: "working" as const,
      startedAt: "2026-11-30T10:00:00.000Z",
      lastEventAt: "2026-11-30T11:00:00.000Z",
      turns: 2,
      ...extra,
    });
    const rows = outsideAgentRows(
      [
        desktop("codex-local:a", "Codex on this Mac"),
        desktop("claude:personal:b", "Claude Code · personal"),
        desktop("grok-local:c", "Grok Build on this Mac"),
        desktop("nebos:d", "NEBOS workstreams"),
      ],
      [
        {
          label: "Mac",
          summary: {
            readAt: "2026-11-30T11:00:00.000Z",
            agentSessions: [session("mine"), session("screddy", { screddyThread: true })],
          },
        },
      ],
    );
    expect(rows.map(({ id, provider, status, title }) => [id, provider, status, title])).toEqual([
      ["grok-local:c", "grok", "running", "grok-local:c"],
      ["nebos:d", "grok", "running", "nebos:d"],
      ["agent-sync:Mac\0codex\0mine", "openai", "running", "app"],
    ]);
  });

  it("lists a Grok Build hook session once, not also as its local history row", () => {
    const desktop = (id: string) => ({
      id,
      provider: "grok" as const,
      source: "Grok Build on this Mac",
      title: id,
      detail: "",
      status: "running" as const,
      updatedAt: null,
      url: null,
    });
    const rows = outsideAgentRows(
      [desktop("grok-local:c"), desktop("grok-local:other")],
      [
        {
          label: "Mac",
          summary: {
            readAt: "2026-11-30T11:00:00.000Z",
            agentSessions: [
              {
                provider: "grok",
                sessionId: "c",
                cwd: "/repo/app",
                model: "grok-4.5",
                state: "working",
                startedAt: "2026-11-30T10:00:00.000Z",
                lastEventAt: "2026-11-30T11:00:00.000Z",
                turns: 4,
              },
            ],
          },
        },
      ],
    );
    expect(rows.map(({ id, provider, source }) => [id, provider, source])).toEqual([
      ["grok-local:other", "grok", "Grok Build on this Mac"],
      ["agent-sync:Mac\0grok\0c", "grok", "Grok Build · Mac"],
    ]);
  });
});

describe("noteThroughputSample", () => {
  const at = (seconds: number) => Date.parse("2026-11-24T05:00:00Z") + seconds * 1000;

  it("keeps a measured rate when a refreshing or older read is lower", () => {
    const settled = [
      { tokens: 1_000, atMs: at(0) },
      { tokens: 4_000, atMs: at(60) },
    ];
    expect(throughputFromSamples(settled)).toBe(3_000);
    // A source still refreshing can publish a smaller today total, and a dropped
    // environment can move the newest readAt backward. Neither may erase the series.
    expect(
      throughputFromSamples(
        noteThroughputSample(settled, { tokens: 100, atMs: at(62) }, { refreshing: true }),
      ),
    ).toBe(3_000);
    expect(
      throughputFromSamples(noteThroughputSample(settled, { tokens: 100, atMs: at(20) })),
    ).toBe(3_000);
  });

  it("measures the settled minute when the in-flight read is the lower one", () => {
    let samples = noteThroughputSample([], { tokens: 1_000, atMs: at(0) });
    samples = noteThroughputSample(samples, { tokens: 200, atMs: at(60) }, { refreshing: true });
    samples = noteThroughputSample(samples, { tokens: 4_000, atMs: at(63) });
    expect(throughputFromSamples(samples)).toBe(Math.round(3_000 / (63 / 60)));
  });

  it("does not record the same total again until 45 seconds have passed", () => {
    const samples = noteThroughputSample(noteThroughputSample([], { tokens: 1_000, atMs: at(0) }), {
      tokens: 1_000,
      atMs: at(5),
    });
    expect(samples).toEqual([{ tokens: 1_000, atMs: at(0) }]);
  });
});

describe("resolveThroughput", () => {
  const at = (seconds: number) => Date.parse("2026-11-24T05:00:00Z") + seconds * 1000;

  it("is zero while idle and unmeasured while work is running until a minute of reads exist", () => {
    const one = [{ tokens: 1_000, atMs: at(0) }];
    expect(resolveThroughput(one, "idle")).toBe(0);
    expect(resolveThroughput(one, "working")).toBeNull();
    expect(resolveThroughput(one, "unknown")).toBeNull();
    expect(
      resolveThroughput(
        [
          { tokens: 1_000, atMs: at(0) },
          { tokens: 1_000, atMs: at(50) },
        ],
        "working",
      ),
    ).toBe(0);
  });
});

describe("retained throughput samples", () => {
  const at = (seconds: number) => Date.parse("2026-11-24T05:00:00Z") + seconds * 1000;

  it("keeps samples after the reader that recorded them is gone", () => {
    clearRetainedThroughputSamples();
    retainThroughputSample({ tokens: 1_000, atMs: at(0) });
    retainThroughputSample({ tokens: 4_000, atMs: at(60) });
    expect(resolveThroughput(retainedThroughputSamples(), "working")).toBe(3_000);
    clearRetainedThroughputSamples();
  });
});

it("lists Google Tasks under the priority list when the ranked rows above leave them out", () => {
  const item = (id: string, source: string) => ({ id, source });
  const all = [
    item("l1", "linear"),
    item("g1", "tasks"),
    item("l2", "linear"),
    item("g2", "tasks"),
    item("m1", "email"),
    ...Array.from({ length: 12 }, (_, index) => item(`g${index + 3}`, "tasks")),
  ];
  // The ranked list shows the first three; g1 is already on screen and is not repeated.
  const below = googleTasksBelow(all, all.slice(0, 3));
  expect(below.map((entry) => entry.id)).toEqual([
    "g2",
    "g3",
    "g4",
    "g5",
    "g6",
    "g7",
    "g8",
    "g9",
    "g10",
    "g11",
  ]);
  // Nothing to add when every task is already shown, or there are none.
  expect(googleTasksBelow(all.slice(0, 2), all.slice(0, 2))).toEqual([]);
  // A list that is only tasks pages through them itself.
  const onlyTasks = all.filter((entry) => entry.source === "tasks");
  expect(googleTasksBelow(onlyTasks, onlyTasks.slice(0, 5))).toEqual([]);
});
