// @effect-diagnostics nodeBuiltinImport:off -- Runs Cua Driver and pgrep on this Mac.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";

import type { GrokBotPromptResult } from "@t3tools/contracts";
import { isGrokBotPromptLink } from "@t3tools/shared/grokBotPrompt";

const CUA_DRIVER = "/Applications/CuaDriver.app/Contents/MacOS/cua-driver";
/** Grok Bot asks before filling the box until "Don't show again" is ticked, so allow time to confirm. */
const WAIT_FOR_TASK_MS = 60_000;
/** The foreground retry only runs after the background run already saw the task in the box. */
const FOREGROUND_WAIT_MS = 10_000;

/**
 * "background" presses Send through accessibility only, leaving the pointer, keyboard and focus
 * alone. "foreground" brings Grok Bot's window forward to press Send, for when the background
 * press is refused.
 */
export type GrokBotSendMode = "background" | "foreground";

export interface GrokBotSendDeps {
  readonly open: (link: string) => Promise<boolean>;
  /**
   * True while Grok Bot's computer-use helper process runs. Grok Bot starts it whenever it opens
   * and keeps it idle for minutes, so Screddy still presses Send in the background then; it only
   * skips the foreground retry.
   */
  readonly helperBusy: () => Promise<boolean>;
  /** Runs a Cua Driver script and returns its JSON output, or null when Cua Driver is absent. */
  readonly runScript: ((script: string, timeoutMs: number) => Promise<unknown>) | null;
}

/** How the script presses Send: a background accessibility press, or a press in the front window. */
function pressSend(mode: GrokBotSendMode): string {
  return mode === "background"
    ? `try {
      await app.click(send.element_token);
    } catch {
      // Grok Bot's buttons live in web content, which can refuse a background press.
      return "refused";
    }`
    : `await cua.call("click", {
      target: { kind: "window", pid: state.pid, window_id: state.window_id },
      element_token: send.element_token,
      delivery_mode: "foreground",
    });`;
}

/**
 * A Cua Driver script that waits for Grok Bot's message box to hold exactly `text`, then
 * presses "Send message". It never sends anything else, such as a draft already in the box.
 */
export function grokBotSendScript(text: string, mode: GrokBotSendMode = "background"): string {
  return `
const want = ${JSON.stringify(text.replace(/\s+/g, " ").trim())};
const norm = (value) => String(value ?? "").replace(/\\s+/g, " ").trim();
const app = await cua.getApp("com.anysphere.sand");
const read = async () => {
  const state = await app.getState({
    tree_format: "elements",
    include_screenshot: false,
    max_elements: 4000,
    timeout_ms: 4000,
  });
  const elements = state.elements ?? [];
  return {
    state,
    box: elements.find((e) => e.element_token && norm(e.value) === want),
    send: elements.find(
      (e) => e.element_token && /button/i.test(e.role ?? "") && norm(e.label) === "Send message",
    ),
  };
};
const deadline = Date.now() + ${mode === "background" ? WAIT_FOR_TASK_MS : FOREGROUND_WAIT_MS};
while (Date.now() < deadline) {
  const { state, box, send } = await read();
  if (box && send && send.enabled !== false) {
    ${pressSend(mode)}
    for (let i = 0; i < 10; i++) {
      await cua.sleep(300);
      if (!(await read()).box) return "sent";
    }
    return "not-confirmed";
  }
  await cua.sleep(700);
}
return "not-shown";
`;
}

function scriptValue(output: unknown): unknown {
  return typeof output === "object" && output !== null && "ok" in output && output.ok === true
    ? (output as { value?: unknown }).value
    : undefined;
}

function scriptOutcome(output: unknown): GrokBotPromptResult {
  const value = scriptValue(output);
  if (value === "sent") return { outcome: "sent" };
  if (value === "not-shown" || value === "not-confirmed")
    return { outcome: "typed", reason: value };
  return { outcome: "typed", reason: "driver-unavailable" };
}

/**
 * Opens a Grok Bot prompt link, then presses Send once the bot's box holds exactly that task.
 * The press happens in the background; Screddy brings Grok Bot forward only when that press is
 * refused and Grok Bot's computer-use helper is not running at that moment.
 */
export async function sendGrokBotPrompt(
  link: string,
  deps: GrokBotSendDeps,
): Promise<GrokBotPromptResult> {
  if (!isGrokBotPromptLink(link)) return { outcome: "failed", reason: "open-failed" };
  const text = new URL(link).searchParams.get("text") ?? "";
  if (!(await deps.open(link))) return { outcome: "failed", reason: "open-failed" };
  const runScript = deps.runScript;
  if (!runScript) return { outcome: "typed", reason: "driver-unavailable" };
  const run = (mode: GrokBotSendMode) =>
    runScript(
      grokBotSendScript(text, mode),
      (mode === "background" ? WAIT_FOR_TASK_MS : FOREGROUND_WAIT_MS) + 20_000,
    );
  try {
    const background = await run("background");
    if (scriptValue(background) !== "refused") return scriptOutcome(background);
    if (await deps.helperBusy()) return { outcome: "typed", reason: "helper-busy" };
    return scriptOutcome(await run("foreground"));
  } catch {
    return { outcome: "typed", reason: "driver-unavailable" };
  }
}

/** The real Mac wiring: pgrep for Grok Bot's helper and the Cua Driver command line. */
export function macGrokBotSendDeps(open: GrokBotSendDeps["open"]): GrokBotSendDeps {
  return {
    open,
    // pgrep exits 1 when nothing matches; any other failure keeps Screddy out to be safe.
    helperBusy: () =>
      new Promise((resolve) =>
        NodeChildProcess.execFile(
          "/usr/bin/pgrep",
          ["-x", "CUGrokBotService"],
          { timeout: 5_000 },
          (error) => resolve(error?.code !== 1),
        ),
      ),
    runScript: NodeFS.existsSync(CUA_DRIVER)
      ? (script, timeoutMs) =>
          new Promise((resolve, reject) =>
            NodeChildProcess.execFile(
              CUA_DRIVER,
              [
                "call",
                "run_script",
                JSON.stringify({ script, timeout_ms: timeoutMs, max_calls: 500 }),
              ],
              { timeout: timeoutMs + 10_000, maxBuffer: 4 * 1024 * 1024 },
              (error, stdout) => {
                if (error) return reject(error);
                try {
                  resolve(JSON.parse(stdout));
                } catch (cause) {
                  reject(cause);
                }
              },
            ),
          )
      : null,
  };
}
