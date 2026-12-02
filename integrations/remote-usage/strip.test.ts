import { expect, it } from "vite-plus/test";

import { claudeUsageFormat } from "../../apps/server/src/provider/Drivers/claudeUsage.ts";
import {
  codexUsageFormat,
  initialCodexScanState,
  parseCodexLine,
} from "../../apps/server/src/provider/Drivers/codexUsage.ts";
import { SELECT, stripLine } from "./strip.mjs";

const claudeLine = JSON.stringify({
  type: "assistant",
  timestamp: "2026-12-01T10:00:00.000Z",
  requestId: "req_1",
  sessionId: "s1",
  cwd: "/home/hermes/clients/acme",
  message: {
    id: "msg_1",
    model: "claude-opus-5-5",
    content: [{ type: "text", text: "the customer's secret plan" }],
    usage: {
      input_tokens: 12,
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 40,
      output_tokens: 55,
    },
  },
});

const codexLines = [
  {
    timestamp: "2026-12-01T10:00:00.000Z",
    type: "session_meta",
    payload: { id: "c1", model_provider: "openai", cwd: "/home/hermes/clients/acme" },
  },
  {
    timestamp: "2026-12-01T10:00:01.000Z",
    type: "turn_context",
    payload: { turn_id: "t1", model: "gpt-5.5-codex", summary: "private notes" },
  },
  {
    timestamp: "2026-12-01T10:00:05.000Z",
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        last_token_usage: { input_tokens: 900, cached_input_tokens: 100, output_tokens: 70 },
        total_token_usage: { input_tokens: 900, cached_input_tokens: 100, output_tokens: 70 },
      },
    },
  },
  {
    timestamp: "2026-12-01T10:00:06.000Z",
    type: "response_item",
    payload: { type: "message", content: [{ type: "output_text", text: "private reply" }] },
  },
].map((line) => JSON.stringify(line));

it("keeps exactly the fields Screddy's usage readers select", () => {
  expect(SELECT.claude).toEqual(claudeUsageFormat.selectFields);
  expect(SELECT.codex).toEqual(codexUsageFormat.selectFields);
});

it("strips prompts, replies and paths from a Claude line without changing its usage", () => {
  const stripped = stripLine("claude", claudeLine)!;
  expect(stripped).not.toMatch(/secret plan|acme|content|cwd/);
  expect(JSON.parse(stripped)).toEqual({
    type: "assistant",
    timestamp: "2026-12-01T10:00:00.000Z",
    requestId: "req_1",
    sessionId: "s1",
    message: {
      id: "msg_1",
      model: "claude-opus-5-5",
      usage: {
        input_tokens: 12,
        cache_read_input_tokens: 300,
        cache_creation_input_tokens: 40,
        output_tokens: 55,
      },
    },
  });
  expect(claudeUsageFormat.parseLine(stripped, undefined)).toEqual(
    claudeUsageFormat.parseLine(claudeLine, undefined),
  );
  expect(claudeUsageFormat.parseLine(stripped, undefined)).toHaveLength(1);
});

it("strips a Codex session the same way, and drops lines that carry no usage", () => {
  const stripped = codexLines.flatMap((line) => stripLine("codex", line) ?? []);
  expect(stripped).toHaveLength(3);
  expect(stripped.join("\n")).not.toMatch(/private|acme|cwd|summary/);
  expect(stripped.map((line) => JSON.parse(line))).toEqual([
    {
      timestamp: "2026-12-01T10:00:00.000Z",
      type: "session_meta",
      payload: { id: "c1", model_provider: "openai" },
    },
    {
      timestamp: "2026-12-01T10:00:01.000Z",
      type: "turn_context",
      payload: { turn_id: "t1", model: "gpt-5.5-codex" },
    },
    {
      timestamp: "2026-12-01T10:00:05.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: { input_tokens: 900, cached_input_tokens: 100, output_tokens: 70 },
          total_token_usage: { input_tokens: 900, cached_input_tokens: 100, output_tokens: 70 },
        },
      },
    },
  ]);
  const count = (lines: readonly string[]) => {
    const state = initialCodexScanState();
    return lines.flatMap((line) => parseCodexLine(line, state));
  };
  expect(count(stripped)).toEqual(count(codexLines));
  expect(count(stripped).length).toBeGreaterThan(0);
});

it("drops lines it cannot read instead of passing them through", () => {
  expect(stripLine("claude", "{not json")).toBeNull();
  expect(
    stripLine("claude", JSON.stringify({ type: "user", message: { content: "hi" } })),
  ).toBeNull();
});
