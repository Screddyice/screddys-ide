// @effect-diagnostics nodeBuiltinImport:off -- Reads the pinned Grok CLI synchronously from disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

/** Directory under `$T3CODE_HOME` that holds a pinned Grok CLI and `pin.json`. */
const GROK_PIN_DIR = "tools/grok-pinned";
const GROK_PIN_FILE = "pin.json";
export const DEFAULT_GROK_COMMAND = "grok";
/** Version the install script pins today. Grok 2.x broke cached-token sign-in in the IDE. */
export const PINNED_GROK_VERSION = "1.0.96";

export type GrokPin = {
  readonly version: string;
  readonly binary: string;
};

export type ResolveGrokBinaryOptions = {
  readonly env?: NodeJS.ProcessEnv;
  readonly exists?: (path: string) => boolean;
  readonly readFile?: (path: string) => string;
};

/** Home the running app already sets as `T3CODE_HOME`. No implicit `~` fallback, so tests stay isolated. */
function screddyHomeFromEnv(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const home = env.T3CODE_HOME?.trim();
  return home || undefined;
}

function isSafeBinaryName(name: string): boolean {
  return name.length > 0 && name === NodePath.basename(name) && !name.includes("..");
}

export function parseGrokPin(raw: string): GrokPin | undefined {
  try {
    const value: unknown = JSON.parse(raw);
    if (value === null || typeof value !== "object") return undefined;
    const record = value as { version?: unknown; binary?: unknown };
    if (typeof record.version !== "string" || typeof record.binary !== "string") return undefined;
    const version = record.version.trim();
    const binary = record.binary.trim();
    if (!version || !isSafeBinaryName(binary)) return undefined;
    return { version, binary };
  } catch {
    return undefined;
  }
}

function pinnedGrokPath(t3Home: string, pin: GrokPin): string {
  return NodePath.join(t3Home, GROK_PIN_DIR, pin.binary);
}

function isDefaultGrokCommand(binaryPath: string | undefined): boolean {
  const value = binaryPath?.trim() ?? "";
  return value === "" || value === DEFAULT_GROK_COMMAND;
}

function defaultExists(path: string): boolean {
  try {
    NodeFS.accessSync(path, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Prefer an explicit Settings path. When the path is empty or the default `grok`
 * command, use `$T3CODE_HOME/tools/grok-pinned` if `pin.json` points at an executable.
 */
export function resolveGrokBinaryPath(
  binaryPath: string | undefined,
  options: ResolveGrokBinaryOptions = {},
): string {
  const configured = binaryPath?.trim();
  if (configured && !isDefaultGrokCommand(configured)) return configured;

  const t3Home = screddyHomeFromEnv(options.env ?? process.env);
  if (t3Home) {
    const readFile = options.readFile ?? ((path) => NodeFS.readFileSync(path, "utf8"));
    let pin: GrokPin | undefined;
    try {
      pin = parseGrokPin(readFile(NodePath.join(t3Home, GROK_PIN_DIR, GROK_PIN_FILE)));
    } catch {
      pin = undefined;
    }
    if (pin) {
      const pinned = pinnedGrokPath(t3Home, pin);
      const exists = options.exists ?? defaultExists;
      if (exists(pinned)) return pinned;
    }
  }

  return configured || DEFAULT_GROK_COMMAND;
}
