// @effect-diagnostics nodeBuiltinImport:off -- Writes pulled usage files into a temp folder.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "vite-plus/test";

import { accountsFor, loadConfig, writeFrames } from "./pull.mjs";

function tempDir() {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "remote-usage-"));
  return { dir, [Symbol.dispose]: () => NodeFS.rmSync(dir, { recursive: true, force: true }) };
}

const frame = (f: string, l: string | null) => JSON.stringify({ f, l });

it("writes each pulled file whole, replacing what an earlier pull left", async () => {
  using temp = tempDir();
  const first = [
    frame("a/s1.jsonl", null),
    frame("a/s1.jsonl", '{"n":1}'),
    frame("s2.jsonl", null),
  ];
  expect(await writeFrames(temp.dir, first)).toEqual({ files: 2, lines: 1, skipped: 0 });
  expect(NodeFS.readFileSync(NodePath.join(temp.dir, "a/s1.jsonl"), "utf8")).toBe('{"n":1}\n');
  expect(NodeFS.readFileSync(NodePath.join(temp.dir, "s2.jsonl"), "utf8")).toBe("");

  const second = [
    frame("a/s1.jsonl", null),
    frame("a/s1.jsonl", '{"n":1}'),
    frame("a/s1.jsonl", '{"n":2}'),
  ];
  await writeFrames(temp.dir, second);
  expect(NodeFS.readFileSync(NodePath.join(temp.dir, "a/s1.jsonl"), "utf8")).toBe(
    '{"n":1}\n{"n":2}\n',
  );
  expect(NodeFS.readdirSync(NodePath.join(temp.dir, "a"))).toEqual(["s1.jsonl"]);
});

it("refuses a file name that would land outside its folder, and lines it cannot read", async () => {
  using temp = tempDir();
  const inside = NodePath.join(temp.dir, "inside");
  const result = await writeFrames(inside, [
    frame("../escape.jsonl", null),
    frame("../escape.jsonl", "{}"),
    frame("/etc/escape.jsonl", null),
    frame("notes.txt", null),
    "not json",
    frame("ok.jsonl", null),
    frame("ok.jsonl", '{"n":1}'),
  ]);
  expect(result).toEqual({ files: 1, lines: 1, skipped: 5 });
  expect(NodeFS.readdirSync(temp.dir)).toEqual(["inside"]);
  expect(NodeFS.readdirSync(inside)).toEqual(["ok.jsonl"]);
});

it("reads its config strictly and names the usage accounts to add", () => {
  const config = loadConfig({
    remotes: [
      {
        id: "src-hermes",
        label: "src box (hermes)",
        ssh: "src",
        sources: [
          { provider: "claude", path: "/home/hermes/.claude/projects" },
          { provider: "codex", path: "/home/hermes/.codex/sessions" },
        ],
      },
    ],
  });
  expect(accountsFor(config, "/base")).toEqual({
    "remote-src-hermes-claude": {
      provider: "claude",
      label: "src box (hermes) · Claude",
      homePath: "/base/remote-usage/src-hermes/claude",
      enabled: true,
    },
    "remote-src-hermes-codex": {
      provider: "codex",
      label: "src box (hermes) · Codex",
      homePath: "/base/remote-usage/src-hermes/codex",
      enabled: true,
    },
  });
  for (const bad of [
    { remotes: [{ id: "../x", label: "x", ssh: "src", sources: [] }] },
    { remotes: [{ id: "x", label: "x", ssh: "-oProxyCommand=evil", sources: [] }] },
    { remotes: [{ id: "x", label: "x", ssh: "src", sources: [{ provider: "grok", path: "/a" }] }] },
    {
      remotes: [
        { id: "x", label: "x", ssh: "src", sources: [{ provider: "claude", path: "relative" }] },
      ],
    },
  ]) {
    expect(() => loadConfig(bad)).toThrow();
  }
});
