// @effect-diagnostics nodeBuiltinImport:off -- Uses a temporary native config file like the desktop router.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "vite-plus/test";

import { routeItems } from "./handoff.ts";
import { lessonItems, srcosItems } from "./srcos.ts";

const task = {
  id: "task-1",
  tenantId: "personal",
  title: "Personal follow-up",
  description: "Private text",
  clientId: null,
  clientVisible: false,
  status: "blocked",
  priority: "normal",
  dueDate: "2026-11-19T12:00:00Z",
};

describe("SRCOS Mission Control boundaries", () => {
  it("only maps open internal work in the configured personal tenant", () => {
    const items = srcosItems(
      [
        task,
        { ...task, id: "closed", status: "done" },
        { ...task, id: "client", clientId: "client-id" },
        { ...task, id: "visible", clientVisible: true },
      ],
      "personal",
      "https://workspace.example.test",
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      source: "srcos",
      id: "srcos:task-1",
      url: "https://workspace.example.test/tasks",
      due: "2026-11-19",
      urgency: "high",
    });
    expect(JSON.stringify(items)).not.toContain(task.description);
    expect(() =>
      srcosItems([{ ...task, tenantId: "team" }], "personal", "https://workspace.example.test"),
    ).toThrow(/tenant/);
  });

  it("offers the Grok launcher without routing personal work to a team bot", async () => {
    await expect(
      routeItems("/unconfigured", "/unconfigured", [
        {
          source: "srcos",
          title: "HyperScale campaign operations",
        },
      ]),
    ).resolves.toEqual([{ kind: "grok", url: null }]);
  });

  it("opens the configured main assistant across tasks and ignores legacy ticket routes", async () => {
    const directory = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "screddy-srcos-route-"));
    const url = "grokbot://app/v1/agent?id=fixture-assistant";
    const botName = "Test Assistant";
    try {
      await NodeFSP.writeFile(
        NodePath.join(directory, "mission-control.json"),
        JSON.stringify({
          grokBot: { url, botName },
          restrictedTerms: ["example client"],
          srcosGrokHandoffs: {
            "EX-31": { url: "grokbot://app/v1/agent?id=old-specialist", botName: "Old bot" },
          },
        }),
      );
      await expect(
        routeItems("/unconfigured", directory, [
          { source: "srcos", title: "[EX-31] Follow up on the presentation" },
          { source: "srcos", title: "[EX-310] Follow up on the presentation" },
          { source: "tasks", title: "[EX-31] Follow up on the presentation" },
          { source: "srcos", title: "Status?" },
          { source: "tasks", title: "Fix a build failure for Example Client" },
          { source: "srcos", title: "[EX-31] Follow up", taskContext: { restricted: true } },
        ]),
      ).resolves.toEqual([
        { kind: "grok", url, botName },
        { kind: "grok", url, botName },
        { kind: "grok", url, botName },
        { kind: "claude" },
        { kind: "needs_review" },
        { kind: "needs_review" },
      ]);
    } finally {
      await NodeFSP.rm(directory, { recursive: true, force: true });
    }
  });
});

describe("lessonItems", () => {
  const found = (text: string) => ({ content: [{ type: "text", text }] });

  it("turns corpus lessons into dated items, newest first, without repeats", () => {
    const items = lessonItems(
      [
        found(
          "#12 [new_info relevance 0.72 2026-08-31]\nRun the targeted tests first, then the full suite.\n\n" +
            "#40 [inefficiency relevance 0.76 2026-11-27]\nCheck the branch before deploying.",
        ),
        // The same lesson returned by a second search, and a newer one.
        found(
          "#40 [inefficiency relevance 0.61 2026-11-27]\nCheck the branch before deploying.\n\n" +
            "#55 [new_info relevance 0.70 2026-12-01]\nPin the Node version\nbefore building.",
        ),
        found("No relevant lessons in the corpus for that task."),
      ],
      2,
    );
    expect(items).toEqual([
      {
        id: "lessons:55",
        source: "lessons",
        account: "Personal",
        title: "Pin the Node version before building.",
        // The date leads the detail line, so it shows wherever the lesson does.
        detail: "2026-12-01 · new info",
        url: null,
        activity: "2026-12-01T00:00:00.000Z",
        due: null,
        urgency: "normal",
      },
      expect.objectContaining({ id: "lessons:40", detail: "2026-11-27 · inefficiency" }),
    ]);
  });

  it("ignores anything that is not a dated lesson", () => {
    expect(lessonItems([found("#x [bad]\nnope"), { content: "wrong" }, null], 5)).toEqual([]);
  });
});
