// @effect-diagnostics nodeBuiltinImport:off -- Uses a temporary native config file like the desktop router.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

import { routeItems } from "./handoff.ts";
import { dotenvValue, gatherLessons, lessonItems, srcosCredentials, srcosItems } from "./srcos.ts";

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

describe("srcosCredentials", () => {
  const withFiles = async (
    files: Record<string, { contents: string; mode?: number }>,
    run: (dir: string) => Promise<void>,
  ) => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "srcos-credentials-"));
    try {
      for (const [name, file] of Object.entries(files)) {
        await NodeFSP.writeFile(NodePath.join(dir, name), file.contents, {
          mode: file.mode ?? 0o600,
        });
      }
      await run(dir);
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  };
  const origin = "https://workspace.example.test";

  it("reads a token kept in the credential file", async () => {
    await withFiles(
      { "c.json": { contents: JSON.stringify({ origin, token: "abc" }) } },
      async (dir) => {
        expect(await srcosCredentials(NodePath.join(dir, "c.json"))).toEqual({
          origin,
          token: "abc",
        });
      },
    );
  });

  it("reads a token from an owner-only dotenv file the credential file names", async () => {
    await withFiles(
      { ".env": { contents: 'OTHER=1\nexport GATEWAY_TOKEN="from-env"\n' } },
      async (dir) => {
        const file = NodePath.join(dir, "c.json");
        await NodeFSP.writeFile(
          file,
          JSON.stringify({
            origin,
            tokenEnvFile: NodePath.join(dir, ".env"),
            tokenEnvKey: "GATEWAY_TOKEN",
          }),
          { mode: 0o600 },
        );
        expect(await srcosCredentials(file)).toEqual({ origin, token: "from-env" });
        // A key the dotenv file does not have is a missing credential, not an empty token.
        await NodeFSP.writeFile(
          file,
          JSON.stringify({
            origin,
            tokenEnvFile: NodePath.join(dir, ".env"),
            tokenEnvKey: "ABSENT",
          }),
        );
        await expect(srcosCredentials(file)).rejects.toThrow("credential or origin missing");
      },
    );
  });

  it("renews a signed-in token once for concurrent reads and saves the new refresh token", async () => {
    const oauth = {
      clientId: "srcos_mcp_test",
      tokenEndpoint: `${origin}/oauth/token`,
      resource: `${origin}/api/mcp`,
      accessToken: "old-access",
      refreshToken: "old-refresh",
      expiresAt: 10_000,
    };
    await withFiles({ "s.json": { contents: JSON.stringify({ origin, oauth }) } }, async (dir) => {
      const file = NodePath.join(dir, "s.json");
      const sent: string[] = [];
      vi.stubGlobal(
        "fetch",
        vi.fn(async (_url: string, init?: RequestInit) => {
          sent.push(new URLSearchParams(String(init?.body)).get("refresh_token") ?? "");
          return Response.json({
            access_token: "new-access",
            refresh_token: "new-refresh",
            expires_in: 3600,
          });
        }),
      );
      try {
        const now = () => 9_990;
        const reads = await Promise.all([srcosCredentials(file, now), srcosCredentials(file, now)]);
        expect(reads.map(({ token }) => token)).toEqual(["new-access", "new-access"]);
        // SRC OS revokes the sign-in if a used refresh token is sent again.
        expect(sent).toEqual(["old-refresh"]);
        const saved = JSON.parse(await NodeFSP.readFile(file, "utf8"));
        expect(saved.oauth).toMatchObject({ refreshToken: "new-refresh", expiresAt: 3_609_990 });
        expect((await NodeFSP.stat(file)).mode & 0o077).toBe(0);
        expect((await srcosCredentials(file, now)).token).toBe("new-access");
        expect(sent).toHaveLength(1);
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => new Response("{}", { status: 503 })),
        );
        await expect(srcosCredentials(file, () => 3_600_000)).rejects.toThrow("try again");
        vi.stubGlobal(
          "fetch",
          vi.fn(async () => new Response("{}", { status: 400 })),
        );
        await expect(srcosCredentials(file, () => 3_600_000)).rejects.toThrow(
          "Press Reconnect on SRC OS",
        );
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it("refuses a dotenv file that others can read", async () => {
    await withFiles({ ".env": { contents: "GATEWAY_TOKEN=x\n", mode: 0o644 } }, async (dir) => {
      const file = NodePath.join(dir, "c.json");
      await NodeFSP.writeFile(
        file,
        JSON.stringify({
          origin,
          tokenEnvFile: NodePath.join(dir, ".env"),
          tokenEnvKey: "GATEWAY_TOKEN",
        }),
        { mode: 0o600 },
      );
      await NodeFSP.chmod(NodePath.join(dir, ".env"), 0o644);
      await expect(srcosCredentials(file)).rejects.toThrow("credential file unavailable");
    });
  });
});

describe("dotenvValue", () => {
  it("reads a value the way dotenv loaders do", () => {
    // A trailing comment is not part of the token.
    expect(dotenvValue("GATEWAY_TOKEN=abc # production\n", "GATEWAY_TOKEN")).toBe("abc");
    expect(dotenvValue('GATEWAY_TOKEN="abc" # production\n', "GATEWAY_TOKEN")).toBe("abc");
    // Inside quotes a hash is part of the value.
    expect(dotenvValue('GATEWAY_TOKEN="a #b"\n', "GATEWAY_TOKEN")).toBe("a #b");
    // Without a space before it, a hash is part of an unquoted value too.
    expect(dotenvValue("GATEWAY_TOKEN=abc#123\n", "GATEWAY_TOKEN")).toBe("abc#123");
    // A rotated token set lower in the file replaces the earlier one.
    expect(dotenvValue("GATEWAY_TOKEN=old\nOTHER=1\nGATEWAY_TOKEN=new\n", "GATEWAY_TOKEN")).toBe(
      "new",
    );
    expect(dotenvValue("# GATEWAY_TOKEN=commented\nOTHER=1\n", "GATEWAY_TOKEN")).toBe("");
    // An emptied value followed by a comment is empty, not the comment.
    expect(dotenvValue("GATEWAY_TOKEN= #retired\n", "GATEWAY_TOKEN")).toBe("");
    expect(dotenvValue("GATEWAY_TOKEN=\t# retired\n", "GATEWAY_TOKEN")).toBe("");
    // So a retired last line leaves no token, even after an earlier real one.
    expect(dotenvValue("GATEWAY_TOKEN=live\nGATEWAY_TOKEN= #retired\n", "GATEWAY_TOKEN")).toBe("");
  });
});

describe("gatherLessons", () => {
  const found = (text: string) => ({ content: [{ type: "text", text }] });

  it("uses the newest-lessons tool when the server has it, and asks nothing else", async () => {
    const calls: string[] = [];
    const result = await gatherLessons(async (name) => {
      calls.push(name);
      // The newest-lessons tool's format: no relevance, just category and date.
      return found(
        "#55 [new_info 2026-12-01]\nPin the Node version before building.\n\n" +
          "#40 [mistake 2026-11-27]\nCheck the branch before deploying.",
      );
    });
    expect(calls).toEqual(["mcp.corpus.corpus_recent"]);
    expect(result.items.map((item) => [item.id, item.detail])).toEqual([
      ["lessons:55", "2026-12-01 · new info"],
      ["lessons:40", "2026-11-27 · mistake"],
    ]);
    expect(result).not.toHaveProperty("note");
  });

  it("falls back to searching by kind of work when the server has no such tool", async () => {
    const calls: string[] = [];
    const result = await gatherLessons(async (name) => {
      calls.push(name);
      if (name === "mcp.corpus.corpus_recent") throw new Error("Unknown tool");
      return found("#12 [new_info relevance 0.72 2026-08-31]\nRun the targeted tests first.");
    });
    expect(calls[0]).toBe("mcp.corpus.corpus_recent");
    expect(calls.slice(1).every((name) => name === "mcp.corpus.corpus_search")).toBe(true);
    expect(calls.length).toBeGreaterThan(1);
    expect(result.items.map((item) => item.id)).toEqual(["lessons:12"]);
    // The reader says these are the most recent among relevant lessons, not the newest overall.
    expect(result.note).toMatch(/relevant/i);
  });

  it("treats every search coming back empty as unavailable, not as an empty corpus", async () => {
    await expect(
      gatherLessons(async (name) => {
        if (name === "mcp.corpus.corpus_recent") throw new Error("Unknown tool");
        return found("No relevant lessons in the corpus for that task.");
      }),
    ).rejects.toThrow("lessons unavailable");
  });

  it("fails only when neither way works", async () => {
    await expect(
      gatherLessons(async () => {
        throw new Error("down");
      }),
    ).rejects.toThrow("lessons unavailable");
  });
});
