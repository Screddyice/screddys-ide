// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalFetch:off - Ollama is a host process on loopback. The catalog is probed outside Effect so tests can fake it without services.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { ollamaChatModels } from "@t3tools/shared/localModels";

export const OLLAMA_ORIGIN = "http://127.0.0.1:11434";

export const OLLAMA_OFFLINE_MESSAGE =
  "Ollama is not running. Start it to use the chat models installed on this Mac.";
export const OLLAMA_EMPTY_MESSAGE =
  "Ollama is running, and it has no chat models installed. Embedding models stay hidden.";
export const OLLAMA_STARTING_MESSAGE =
  "Ollama is starting. It will show in the model picker once it is ready.";
export const OLLAMA_MISSING_MESSAGE =
  "Ollama is not installed on this machine. Install it, then run ollama serve.";
export const OLLAMA_START_FAILED_MESSAGE =
  "Ollama did not start. Run ollama serve in a terminal on this Mac.";

export interface LocalModelCatalog {
  readonly status: "online" | "offline";
  readonly message: string | null;
  readonly canStart: boolean;
  readonly models: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly toolCalling: boolean;
    readonly context: number | null;
  }>;
}

export interface OllamaProbe {
  readonly tags: () => Promise<unknown>;
  readonly show: (id: string) => Promise<unknown>;
  readonly binary: () => Promise<string | null>;
}

const SHOW_LIMIT = 32;

function offline(message: string, canStart: boolean): LocalModelCatalog {
  return { status: "offline", message, canStart, models: [] };
}

export function ollamaBinaryCandidates(env: NodeJS.ProcessEnv = process.env): string[] {
  const fromPath = (env.PATH ?? "")
    .split(NodePath.delimiter)
    .filter((entry) => entry.length > 0)
    .map((entry) => NodePath.join(entry, "ollama"));
  return [
    env.OLLAMA_BINARY,
    "/opt/homebrew/bin/ollama",
    "/usr/local/bin/ollama",
    ...fromPath,
  ].filter((entry): entry is string => typeof entry === "string" && entry.length > 0);
}

export function resolveOllamaBinary(
  candidates: ReadonlyArray<string>,
  exists: (candidate: string) => boolean,
): string | null {
  for (const candidate of candidates) {
    const base = candidate.split(/[\\/]/).pop()?.toLowerCase();
    if (base !== "ollama" && base !== "ollama.exe") continue;
    if (exists(candidate)) return candidate;
  }
  return null;
}

function binaryExists(candidate: string): boolean {
  try {
    NodeFS.accessSync(candidate, NodeFS.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function showsFor(probe: OllamaProbe, tags: unknown): Promise<Record<string, unknown>> {
  const ids = ollamaChatModels(tags)
    .slice(0, SHOW_LIMIT)
    .map((model) => model.id);
  const shows: Record<string, unknown> = {};
  await Promise.all(
    ids.map(async (id) => {
      try {
        shows[id] = await probe.show(id);
      } catch {
        shows[id] = {};
      }
    }),
  );
  return shows;
}

export async function readOllamaCatalog(probe: OllamaProbe): Promise<LocalModelCatalog> {
  let tags: unknown;
  try {
    tags = await probe.tags();
  } catch {
    const binary = await probe.binary().catch(() => null);
    return offline(binary ? OLLAMA_OFFLINE_MESSAGE : OLLAMA_MISSING_MESSAGE, binary !== null);
  }
  const shows = await showsFor(probe, tags);
  const models = ollamaChatModels(tags, shows);
  return {
    status: "online",
    message: models.length === 0 ? OLLAMA_EMPTY_MESSAGE : null,
    canStart: false,
    models,
  };
}

export async function startOllama(
  probe: OllamaProbe & { readonly serve: (binary: string) => Promise<void> },
  wait: () => Promise<void> = () => new Promise((resolve) => setTimeout(resolve, 200)),
): Promise<LocalModelCatalog> {
  const current = await readOllamaCatalog(probe);
  if (current.status === "online" || !current.canStart) return current;
  const binary = await probe.binary();
  if (!binary) return offline(OLLAMA_MISSING_MESSAGE, false);
  try {
    await probe.serve(binary);
  } catch {
    return offline(OLLAMA_START_FAILED_MESSAGE, true);
  }
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await wait();
    const next = await readOllamaCatalog(probe);
    if (next.status === "online") return next;
  }
  return offline(OLLAMA_STARTING_MESSAGE, true);
}

async function readJson(url: string, init?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(1500) });
  if (!response.ok) throw new Error(`Ollama answered ${response.status}`);
  return response.json() as Promise<unknown>;
}

export function liveOllamaProbe(): OllamaProbe & {
  readonly serve: (binary: string) => Promise<void>;
} {
  return {
    tags: () => readJson(`${OLLAMA_ORIGIN}/api/tags`),
    show: (id) =>
      readJson(`${OLLAMA_ORIGIN}/api/show`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: id }),
      }),
    binary: async () => resolveOllamaBinary(ollamaBinaryCandidates(), binaryExists),
    serve: (binary) =>
      new Promise((resolve, reject) => {
        const child = NodeChildProcess.spawn(binary, ["serve"], {
          detached: true,
          stdio: "ignore",
        });
        child.once("error", reject);
        child.once("spawn", () => {
          child.unref();
          resolve();
        });
      }),
  };
}
