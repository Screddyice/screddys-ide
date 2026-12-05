// @effect-diagnostics nodeBuiltinImport:off -- Runs the user's own local health reader for the desktop feed.
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import type { MissionControlItem } from "@t3tools/contracts";

import { obj, str } from "./sources.ts";

const dayLimit = 7;
const number = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
// The readings worth a line on the map, in the order they are shown.
const shown: ReadonlyArray<
  readonly [metric: string, label: (value: number, unit: string) => string]
> = [
  ["step_count", (value) => `${number.format(value)} steps`],
  ["distance_walking_running", (value, unit) => `${number.format(value)} ${unit || "km"} walked`],
  ["flights_climbed", (value) => `${number.format(value)} flights`],
];

/**
 * Physical readings as one dated item per day, newest first. Journal entries in the same answer
 * are a more private domain and are deliberately not read.
 */
export function healthItems(result: unknown, limit = dayLimit): MissionControlItem[] {
  const points = obj(obj(result).physical_health).points;
  const days = new Map<string, Map<string, { value: number; unit: string }>>();
  for (const entry of Array.isArray(points) ? points : []) {
    const point = obj(entry);
    const date = str(point.date);
    const metric = str(point.metric);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || typeof point.value !== "number") continue;
    const day = days.get(date) ?? new Map<string, { value: number; unit: string }>();
    day.set(metric, { value: point.value, unit: str(point.unit) });
    days.set(date, day);
  }
  return [...days]
    .toSorted(([a], [b]) => b.localeCompare(a))
    .flatMap(([date, readings]): MissionControlItem[] => {
      const parts = shown.flatMap(([metric, label]) => {
        const reading = readings.get(metric);
        return reading ? [label(reading.value, reading.unit)] : [];
      });
      return parts.length === 0
        ? []
        : [
            {
              id: `health:${date}`,
              source: "health",
              account: "Personal",
              title: parts.join(" · "),
              detail: date,
              url: null,
              activity: `${date}T00:00:00.000Z`,
              due: null,
              urgency: "normal",
            },
          ];
    })
    .slice(0, limit);
}

/** Health readings stay on this machine's screen: connected apps never receive them. */
export function withoutPrivateSources<Answer>(answer: Answer): Answer {
  const fields = obj(answer);
  const keep = (entry: unknown) => obj(entry).source !== "health";
  return {
    ...fields,
    ...(Array.isArray(fields.items) && { items: fields.items.filter(keep) }),
    ...(Array.isArray(fields.sources) && { sources: fields.sources.filter(keep) }),
  } as Answer;
}

/**
 * Asks the user's local health reader (an MCP server on stdio) for recent readings. The command
 * is a path from the Mission Control config; it runs with no arguments and no shell.
 */
export async function readHealth(command: string, subject: string) {
  // The signal stops the reader and fails the read if it has not answered in time.
  const child = NodeChildProcess.spawn(command, [], {
    stdio: ["pipe", "pipe", "ignore"],
    signal: AbortSignal.timeout(45_000),
  });
  const lines = NodeReadline.createInterface({ input: child.stdout });
  const send = (message: object) => child.stdin.write(JSON.stringify(message) + "\n");
  try {
    const answer = await new Promise<unknown>((resolve, reject) => {
      child.once("error", reject);
      child.once("exit", () => reject(new Error("Health reader stopped")));
      lines.on("line", (line) => {
        let message: Record<string, unknown>;
        try {
          message = obj(JSON.parse(line));
        } catch {
          return;
        }
        if (message.id === 1) {
          send({ jsonrpc: "2.0", method: "notifications/initialized" });
          send({
            jsonrpc: "2.0",
            id: 2,
            method: "tools/call",
            params: { name: "health_window", arguments: { subject, days: 90 } },
          });
        } else if (message.id === 2) {
          resolve(message);
        }
      });
      send({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "screddy-mission-control", version: "1" },
        },
      });
    });
    const result = obj(obj(answer).result);
    const content = Array.isArray(result.content) ? str(obj(result.content[0]).text) : "";
    if (obj(answer).error || result.isError || !content)
      throw new Error("Health reader unavailable");
    return { items: healthItems(JSON.parse(content)) };
  } finally {
    lines.close();
    child.kill();
  }
}
