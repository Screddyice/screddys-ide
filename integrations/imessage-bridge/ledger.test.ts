import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { hasContradictoryAgentCount, hasInternalIds, ideStateFromThreads } from "./core.mjs";
import {
  FIRST_REMINDER_MS,
  REMINDER_EVERY_MS,
  RESUME_MESSAGE,
  addTasks,
  applySync,
  dueReminders,
  emptyLedger,
  formatConfirmation,
  formatIdleNudge,
  formatWaiting,
  idleDecisions,
  ledgerPath,
  ledgerStatusTexts,
  ledgerTick,
  markDone,
  needFromThread,
  markStepFinished,
  openLedger,
  parseLedger,
  progressFromThread,
  recordReminders,
  recordIdleNudges,
  recordResume,
  sampleTrackerText,
  shouldIntake,
  splitTasks,
  STALE_WAITING_MS,
  statusFromThread,
  titlesMatch,
} from "./ledger.mjs";

const noon = Date.parse("2026-11-30T21:00:00Z"); // 1:00 PM in Los Angeles
const quiet = Date.parse("2026-12-01T08:30:00Z"); // 12:30 AM in Los Angeles

const thread = (overrides = {}) => ({
  threadId: "mcp:work-1",
  title: "Weekly harness check",
  status: "running",
  updatedAt: new Date(noon).toISOString(),
  pendingRequestCount: 0,
  settled: false,
  goal: "Keep the harness repos up to date",
  ...overrides,
});

const assertPlain = (...texts: string[]) => {
  for (const text of texts) {
    expect(hasInternalIds(text), text).toBe(false);
    expect(text).not.toMatch(/\bt_/);
    expect(text).not.toMatch(/mcp:/);
    expect(text).not.toMatch(/\/Users\//);
    expect(text).not.toMatch(/SCR-\d+/);
  }
};

describe("shouldIntake and splitTasks", () => {
  it("does not track status, help, forget, short answers or model switches", () => {
    for (const text of [
      "status",
      "what are you working on",
      "what's in motion right now?",
      "help",
      "?",
      "forget",
      "yes",
      "ok",
      "thanks",
      "use claude",
      "models",
      "switch to grok",
      "yes 2",
      "no 1",
      sampleTrackerText(),
      "I'll keep track of the weekly harness check and text you as it moves, or right away if it needs you.",
      "I'll keep track of the weekly harness check and text you when it is done, or right away if it needs you.",
      "Four things are waiting on you. I need you to check on it; the last run failed for the weekly harness check.",
      "Just a reminder: the weekly harness check work is stuck. I need you to check on it for the weekly harness check.",
      "Weekly harness check needs you: approve Calendar access.",
      "Weekly harness check failed its last run.",
      "Two things need you. Weekly harness check needs you. Task tracking needs you.",
    ]) {
      expect(shouldIntake(text), text).toBe(false);
      expect(splitTasks(text), text).toEqual([]);
    }
  });

  it("keeps a single ask as one task", () => {
    const tasks = splitTasks(
      "when I give it multiple tasks, it keeps track of them just like Grokbot does",
    );
    expect(tasks).toHaveLength(1);
    expect(tasks[0].title.toLowerCase()).toContain("multiple tasks");
  });

  it("splits numbered and bulleted lists", () => {
    const numbered = splitTasks(
      "1. Set up the weekly harness check\n2. Add task tracking to the texting chat",
    );
    expect(numbered.map((task) => task.title)).toEqual([
      "Set up the weekly harness check",
      "Add task tracking to the texting chat",
    ]);
    const bullets = splitTasks("- Fix the login page\n- Rebuild the sidebar");
    expect(bullets).toHaveLength(2);
    const inline = splitTasks("1. First job 2. Second job");
    expect(inline).toHaveLength(2);
  });

  it("splits on also / another thing, and on request-like paragraphs", () => {
    const also = splitTasks(
      "Set up a weekly harness check that runs on the Mac. Also, add task tracking to the texting chat.",
    );
    expect(also).toHaveLength(2);
    expect(also[0].title.toLowerCase()).toContain("weekly harness");
    expect(also[1].title.toLowerCase()).toContain("task tracking");
    const paragraphs = splitTasks(
      "Please set up the weekly harness check.\n\nPlease also add task tracking for the texting chat.",
    );
    expect(paragraphs.length).toBeGreaterThanOrEqual(2);
  });

  it("takes the body of a new: command", () => {
    const tasks = splitTasks("new: 1. Update the harness 2. Restart the bridge");
    expect(tasks).toHaveLength(2);
  });
});

describe("ledger persistence", () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const dir of dirs) NodeFS.rmSync(dir, { recursive: true, force: true });
    dirs.length = 0;
  });

  it("survives a restart from the file it wrote", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ledger-"));
    dirs.push(dir);
    const path = ledgerPath(dir);
    const ids = ["t_one", "t_two"];
    let n = 0;
    const first = openLedger(path, { id: () => ids[n++] ?? "t_more", now: () => noon });
    const _added = addTasks(first.read(), splitTasks("1. Weekly check 2. Task tracking"), {
      now: noon,
      id: () => ids[n++ - 2] ?? "t_x",
    });
    // re-add with explicit ids
    const withIds = addTasks(emptyLedger(), splitTasks("1. Weekly check 2. Task tracking"), {
      now: noon,
      id: (() => {
        let i = 0;
        return () => ids[i++] ?? "t_x";
      })(),
    });
    first.write(withIds.ledger);
    const reopened = openLedger(path);
    expect(reopened.read().tasks).toHaveLength(2);
    expect(reopened.read().tasks.map((task) => task.title)).toEqual([
      "Weekly check",
      "Task tracking",
    ]);
    expect(reopened.read().tasks[0].status).toBe("queued");
    expect(parseLedger(JSON.parse(NodeFS.readFileSync(path, "utf8"))).tasks).toHaveLength(2);
  });

  it("recovers from a corrupt file instead of crashing", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ledger-"));
    dirs.push(dir);
    const path = ledgerPath(dir);
    NodeFS.writeFileSync(path, "{not json");
    expect(openLedger(path).read().tasks).toEqual([]);
  });
});

describe("sync with live sessions", () => {
  it("maps running, waiting, failed and settled-completed threads onto ledger statuses", () => {
    expect(statusFromThread(thread({ status: "running" }), "queued")).toBe("working");
    expect(statusFromThread(thread({ status: "waiting", pendingRequestCount: 1 }), "working")).toBe(
      "waiting_on_shawn",
    );
    expect(statusFromThread(thread({ status: "failed" }), "working")).toBe("blocked");
    expect(statusFromThread(thread({ status: "completed", settled: true }), "working")).toBe(
      "done",
    );
    expect(statusFromThread(thread({ status: "completed", settled: false }), "working")).toBe(
      "working",
    );
  });

  it("keeps a thread waiting on you when it needs you, even if it was marked settled", () => {
    expect(statusFromThread(thread({ status: "completed", needsYou: true }), "working")).toBe(
      "waiting_on_shawn",
    );
    expect(
      statusFromThread(thread({ status: "completed", settled: true, needsYou: true }), "working"),
    ).toBe("waiting_on_shawn");
    expect(needFromThread(thread({ status: "completed", needsYou: true }))).toMatch(
      /waiting for you/,
    );
  });

  it("attaches a queued task to a matching live thread and records a started event", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const { ledger, events } = applySync(added.ledger, [thread()], { now: noon + 1_000 });
    const task = ledger.tasks[0];
    expect(task.status).toBe("working");
    expect(task.threadId).toBe("mcp:work-1");
    expect(task.progressNote).toBe("just getting started");
    expect(events.some((event) => event.type === "started")).toBe(true);
  });

  it("texts a exact need when a session starts waiting, and blocks on a failed run", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const waiting = applySync(
      added.ledger,
      [thread({ status: "waiting", pendingRequestCount: 1 })],
      {
        now: noon + 1_000,
      },
    );
    expect(waiting.ledger.tasks[0].status).toBe("waiting_on_shawn");
    expect(waiting.ledger.tasks[0].blockerNote).toMatch(/answer|approv/i);
    expect(waiting.events.some((event) => event.type === "waiting")).toBe(true);
    const blocked = applySync(added.ledger, [thread({ status: "failed" })], { now: noon + 1_000 });
    expect(blocked.ledger.tasks[0].status).toBe("blocked");
    expect(blocked.events.some((event) => event.type === "blocked")).toBe(true);
  });

  it("ingests a running IDE thread that was not started from a text", () => {
    const { ledger, events } = applySync(emptyLedger(), [thread({ title: "Browsing fallback" })], {
      now: noon,
    });
    expect(ledger.tasks).toHaveLength(1);
    expect(ledger.tasks[0].title).toBe("Browsing fallback");
    expect(ledger.tasks[0].status).toBe("working");
    expect(events.some((event) => event.type === "ingested")).toBe(true);
  });

  it("never ingests an already-finished thread, so repeated ticks do not grow the ledger", () => {
    const finished = thread({ title: "Browsing fallback", status: "completed", settled: true });
    let ledger = emptyLedger();
    for (let tick = 0; tick < 3; tick += 1) {
      ledger = applySync(ledger, [finished], { now: noon + tick * 20_000 }).ledger;
    }
    expect(ledger.tasks).toHaveLength(0);

    let tracked = applySync(emptyLedger(), [{ ...finished, status: "running", settled: false }], {
      now: noon,
    }).ledger;
    tracked = markDone(tracked, finished.threadId, { now: noon + 1_000 }).ledger;
    for (let tick = 1; tick <= 3; tick += 1) {
      const synced = applySync(tracked, [finished], { now: noon + tick * 20_000 });
      expect(synced.events).toHaveLength(0);
      tracked = synced.ledger;
    }
    expect(tracked.tasks).toHaveLength(1);
  });

  it("skips the texting assistant and automated chats", () => {
    const { ledger } = applySync(
      emptyLedger(),
      [
        thread({ threadId: "mcp:op", title: "Texting assistant", status: "running" }),
        thread({
          threadId: "mcp:test",
          title: "Grok session check (auto test)",
          status: "running",
        }),
        thread({ threadId: "mcp:ok", title: "Real work", status: "running" }),
      ],
      { now: noon, assistantIds: ["mcp:op"] },
    );
    expect(ledger.tasks.map((task) => task.title)).toEqual(["Real work"]);
  });

  it("raises progress from real activity, not from a timer alone", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    let state = applySync(
      added.ledger,
      [thread({ status: "starting", updatedAt: new Date(noon).toISOString() })],
      {
        now: noon,
      },
    );
    expect(state.ledger.tasks[0].progressNote).toBe("just getting started");
    // A later activity pulse on a running session moves it to underway.
    state = applySync(
      state.ledger,
      [thread({ status: "running", updatedAt: new Date(noon + 60_000).toISOString() })],
      {
        now: noon + 60_000,
      },
    );
    state = applySync(
      state.ledger,
      [thread({ status: "running", updatedAt: new Date(noon + 120_000).toISOString() })],
      {
        now: noon + 120_000,
      },
    );
    expect(state.ledger.tasks[0].progressNote).toBe("underway, about halfway");
    const almost = markStepFinished(state.ledger, "Weekly harness check", { now: noon + 180_000 });
    expect(almost.ledger.tasks[0].progressNote).toBe("almost there");
    expect(almost.events.some((event) => event.type === "milestone")).toBe(true);
  });

  it("does not page or start a reminder clock when first seeing a long-idle failed chat", () => {
    const staleAt = new Date(noon - STALE_WAITING_MS - 60_000).toISOString();
    const { ledger, events } = applySync(
      emptyLedger(),
      [thread({ title: "Old failed chat", status: "failed", updatedAt: staleAt })],
      { now: noon },
    );
    expect(ledger.tasks).toHaveLength(1);
    expect(ledger.tasks[0].status).toBe("blocked");
    expect(ledger.tasks[0].waitingSince).toBeFalsy();
    expect(events.some((event) => event.type === "blocked" || event.type === "waiting")).toBe(
      false,
    );
    expect(dueReminders(ledger.tasks, noon + FIRST_REMINDER_MS * 2)).toEqual([]);
  });

  it("still texts right away when a recently failed chat is first ingested", () => {
    const { events, ledger } = applySync(
      emptyLedger(),
      [
        thread({
          title: "Just failed",
          status: "failed",
          updatedAt: new Date(noon - 60_000).toISOString(),
        }),
      ],
      { now: noon },
    );
    expect(events.some((event) => event.type === "blocked")).toBe(true);
    expect(ledger.tasks[0].waitingSince).toBeTruthy();
  });

  it("does not call a settled-incomplete finished run 'done' without a signal", () => {
    const prog = progressFromThread(thread({ status: "completed", settled: false }), {
      status: "working",
      activityPulses: 2,
    });
    expect(prog.note).not.toBe("finished");
  });
});

describe("reminders, quiet hours and idle nudges", () => {
  it("reminds after 30 minutes, then every two hours, and holds during quiet hours", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const waiting = applySync(
      added.ledger,
      [thread({ status: "waiting", pendingRequestCount: 1 })],
      {
        now: noon,
      },
    ).ledger;
    expect(dueReminders(waiting.tasks, noon + FIRST_REMINDER_MS - 1_000)).toEqual([]);
    expect(dueReminders(waiting.tasks, noon + FIRST_REMINDER_MS).map((task) => task.title)).toEqual(
      ["Set up a weekly harness check"],
    );
    const reminded = recordReminders(waiting, waiting.tasks, { now: noon + FIRST_REMINDER_MS });
    expect(
      dueReminders(reminded.tasks, noon + FIRST_REMINDER_MS + REMINDER_EVERY_MS - 1_000),
    ).toEqual([]);
    expect(dueReminders(reminded.tasks, noon + FIRST_REMINDER_MS + REMINDER_EVERY_MS)).toHaveLength(
      1,
    );
    expect(dueReminders(waiting.tasks, quiet)).toEqual([]);
  });

  it("does not remind about blocked work that has no waiting episode", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const blocked = applySync(added.ledger, [thread({ status: "failed" })], { now: noon }).ledger;
    blocked.tasks[0].waitingSince = null;
    expect(dueReminders(blocked.tasks, noon + FIRST_REMINDER_MS * 4)).toEqual([]);
  });

  it("rolls several waiting items into one plain reminder", () => {
    const added = addTasks(emptyLedger(), splitTasks("1. Weekly check 2. Task tracking"), {
      now: noon,
      id: (() => {
        let i = 0;
        return () => `t_${i++}`;
      })(),
    });
    const first = applySync(added.ledger, [thread({ status: "waiting", pendingRequestCount: 1 })], {
      now: noon,
    });
    const second = applySync(
      first.ledger,
      [
        thread({ status: "waiting", pendingRequestCount: 1 }),
        thread({
          threadId: "mcp:work-2",
          title: "Task tracking",
          status: "waiting",
          pendingRequestCount: 1,
          updatedAt: new Date(noon).toISOString(),
        }),
      ],
      { now: noon },
    );
    const text = formatWaiting(second.ledger.tasks, { reminder: true });
    expect(text.startsWith("Just a reminder:")).toBe(true);
    expect(text).toMatch(/two things need you/i);
    assertPlain(text);
  });

  it("resumes a safe idle chat once, and texts when a running chat is stuck or a resume did not help", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const working = applySync(
      added.ledger,
      [thread({ status: "running", updatedAt: new Date(noon).toISOString() })],
      {
        now: noon,
      },
    ).ledger;
    const stuck = idleDecisions(
      working.tasks,
      [thread({ status: "running", updatedAt: new Date(noon).toISOString() })],
      noon + 16 * 60 * 1000,
    );
    expect(stuck).toEqual([expect.objectContaining({ action: "text", reason: "stuck" })]);
    const idle = idleDecisions(
      working.tasks,
      [thread({ status: "idle", updatedAt: new Date(noon).toISOString() })],
      noon + 16 * 60 * 1000,
    );
    expect(idle).toEqual([expect.objectContaining({ action: "resume", reason: "idle" })]);
    const resumed = recordResume(working, working.tasks[0].id, { now: noon + 16 * 60 * 1000 });
    const still = idleDecisions(
      resumed.tasks,
      [thread({ status: "idle", updatedAt: new Date(noon).toISOString() })],
      noon + 32 * 60 * 1000,
    );
    expect(still).toEqual([expect.objectContaining({ action: "text", reason: "still-idle" })]);
    const queued = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const unstarted = idleDecisions(queued.ledger.tasks, [], noon + 16 * 60 * 1000);
    expect(unstarted).toEqual([expect.objectContaining({ action: "text", reason: "unstarted" })]);
  });
});

describe("idle nudges", () => {
  it("texts once per quiet stretch instead of on every autopilot tick", () => {
    const queued = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const first = idleDecisions(queued.ledger.tasks, [], noon + 16 * 60 * 1000);
    expect(first).toEqual([expect.objectContaining({ action: "text", reason: "unstarted" })]);
    const nudged = recordIdleNudges(queued.ledger, first, { now: noon + 16 * 60 * 1000 });
    expect(nudged.tasks[0].lastActivityAt).toBe(queued.ledger.tasks[0].lastActivityAt);
    // The next 20 s tick, and hours later, stay quiet.
    expect(idleDecisions(nudged.tasks, [], noon + 16 * 60 * 1000 + 20_000)).toEqual([]);
    expect(idleDecisions(nudged.tasks, [], noon + 6 * 60 * 60 * 1000)).toEqual([]);
    // Survives a bridge restart.
    const reloaded = parseLedger(JSON.parse(JSON.stringify(nudged)));
    expect(idleDecisions(reloaded.tasks, [], noon + 6 * 60 * 60 * 1000)).toEqual([]);
    // New activity starts a new stretch, which may earn one more text.
    const active = {
      ...nudged,
      tasks: [
        { ...nudged.tasks[0], lastActivityAt: new Date(noon + 7 * 60 * 60 * 1000).toISOString() },
      ],
    };
    expect(idleDecisions(active.tasks, [], noon + 8 * 60 * 60 * 1000)).toEqual([
      expect.objectContaining({ action: "text", reason: "unstarted" }),
    ]);
  });

  it("does not repeat a stuck text for a running chat", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const running = [thread({ status: "running", updatedAt: new Date(noon).toISOString() })];
    const working = applySync(added.ledger, running, { now: noon }).ledger;
    const stuck = idleDecisions(working.tasks, running, noon + 16 * 60 * 1000);
    expect(stuck).toEqual([expect.objectContaining({ reason: "stuck" })]);
    const nudged = recordIdleNudges(working, stuck, { now: noon + 16 * 60 * 1000 });
    expect(idleDecisions(nudged.tasks, running, noon + 40 * 60 * 1000)).toEqual([]);
  });
});

describe("plain-language texts", () => {
  it("confirms one task or a list, with no ids, paths or ticket keys", () => {
    const one = formatConfirmation([{ title: "Weekly harness check" }]);
    expect(one).toContain("Weekly harness check");
    expect(one).toMatch(/keep track/i);
    const many = formatConfirmation([
      { title: "Weekly harness check" },
      { title: "Task tracking" },
      { title: "Browsing fallback" },
    ]);
    expect(many).toContain("three things");
    expect(many).toContain("Weekly harness check");
    assertPlain(one, many);
  });

  it("describes waiting items and idle nudges in plain words", () => {
    const waiting = formatWaiting([
      {
        title: "Weekly harness check",
        status: "waiting_on_shawn",
        blockerNote: "approve Calendar access",
      },
    ]);
    expect(waiting).toBe("Weekly harness check needs you: approve Calendar access.");
    const vague = formatWaiting([
      { title: "Weekly harness check", status: "waiting_on_shawn", blockerNote: "step in" },
    ]);
    expect(vague).toBe("Weekly harness check needs you.");
    const failed = formatWaiting([
      {
        title: "Weekly harness check",
        status: "blocked",
        blockerNote: "check on it; the last run failed",
      },
    ]);
    expect(failed).toBe("Weekly harness check failed its last run.");
    const question = formatWaiting([
      { title: "Task tracking", status: "waiting_on_shawn", blockerNote: "Which list first?" },
    ]);
    expect(question).toBe("Task tracking needs you: Which list first?");
    const idle = formatIdleNudge({
      reason: "stuck",
      task: { title: "Weekly harness check" },
    });
    expect(idle).toMatch(/gone quiet/i);
    assertPlain(waiting, idle, RESUME_MESSAGE);
  });

  it("answers a status ask with four plain parts, a live agent count, progress and leftovers", () => {
    const added = addTasks(
      emptyLedger(),
      splitTasks("1. Weekly harness check 2. Skill mining dry run"),
      {
        now: noon,
        id: (() => {
          let i = 0;
          return () => `t_${i++}`;
        })(),
      },
    );
    const synced = applySync(
      added.ledger,
      [
        thread({
          title: "Weekly harness check",
          status: "running",
          updatedAt: new Date(noon + 120_000).toISOString(),
        }),
      ],
      { now: noon + 120_000 },
    );
    // two pulses so the running work is "underway"
    const pulsed = applySync(
      synced.ledger,
      [
        thread({
          title: "Weekly harness check",
          status: "running",
          updatedAt: new Date(noon + 180_000).toISOString(),
        }),
      ],
      { now: noon + 180_000 },
    );
    const ideState = ideStateFromThreads(
      [thread({ title: "Weekly harness check", status: "running" })],
      {
        assistantThreadIds: [],
      },
    );
    const texts = ledgerStatusTexts(pulsed.ledger, ideState, { now: noon + 180_000 });
    expect(texts).toHaveLength(4);
    expect(texts[0]).toMatch(/one agent is running/i);
    expect(texts[0]).toMatch(/weekly harness check/i);
    expect(texts[2]).toMatch(/hasn't been started yet/i);
    expect(texts[2]).toMatch(/skill mining/i);
    expect(texts[3]).toMatch(/nothing needs you/i);
    for (const text of texts) assertPlain(text);
    expect(hasContradictoryAgentCount(texts)).toBe(false);
  });

  it("keeps the agent count as the live running sessions, even when more work is queued", () => {
    const added = addTasks(
      emptyLedger(),
      splitTasks("1. Weekly check 2. Task tracking 3. Browsing fallback"),
      {
        now: noon,
        id: (() => {
          let i = 0;
          return () => `t_${i++}`;
        })(),
      },
    );
    const ideState = ideStateFromThreads(
      [thread({ title: "Weekly check", status: "running" })],
      {},
    );
    const texts = ledgerStatusTexts(added.ledger, { ...ideState, agentCount: 1 }, { now: noon });
    expect(texts[0]).toMatch(/one agent is running/i);
    expect(hasContradictoryAgentCount(texts)).toBe(false);
  });

  it("marks a sample text clearly as a sample", () => {
    const text = sampleTrackerText();
    expect(text.toLowerCase()).toContain("sample");
    expect(text.toLowerCase()).not.toContain("real update: i need you");
    assertPlain(text);
  });
});

describe("titlesMatch and markDone", () => {
  it("matches human titles without depending on ids", () => {
    expect(titlesMatch("Weekly harness check", "the weekly harness check")).toBe(true);
    expect(titlesMatch("Task tracking", "Browsing fallback")).toBe(false);
  });

  it("marks a task done from an explicit signal", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const done = markDone(added.ledger, "Weekly harness check", { now: noon + 1_000 });
    expect(done.ledger.tasks[0].status).toBe("done");
    expect(done.ledger.tasks[0].progress).toBe(100);
  });
});

describe("ledgerTick", () => {
  it("texts a hold-up immediately, never texts progress, and rolls up reminders", () => {
    const added = addTasks(emptyLedger(), splitTasks("Set up a weekly harness check"), {
      now: noon,
      id: () => "t_a",
    });
    const started = ledgerTick({
      ledger: added.ledger,
      threads: [thread({ status: "running" })],
      now: noon + 1_000,
    });
    expect(started.events.some((event) => event.type === "started")).toBe(true);
    expect(started).not.toHaveProperty("milestones");

    const waiting = ledgerTick({
      ledger: started.ledger,
      threads: [
        thread({
          status: "waiting",
          pendingRequestCount: 2,
          pendingPrompt: "approve Calendar access",
        }),
      ],
      now: noon + 2_000,
    });
    expect(waiting.waiting).toHaveLength(1);
    expect(waiting.waiting[0].blockerNote).toBeTruthy();

    const duringQuiet = ledgerTick({
      ledger: started.ledger,
      threads: [thread({ status: "running", updatedAt: new Date(quiet).toISOString() })],
      now: quiet,
    });
    expect(duringQuiet.reminders).toEqual([]);
  });
});
