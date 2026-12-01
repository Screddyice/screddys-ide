import { describe, expect, it } from "vite-plus/test";

import {
  OLLAMA_EMPTY_MESSAGE,
  OLLAMA_MISSING_MESSAGE,
  OLLAMA_OFFLINE_MESSAGE,
  OLLAMA_STARTING_MESSAGE,
  type OllamaProbe,
  readOllamaCatalog,
  resolveOllamaBinary,
  startOllama,
} from "./catalog.ts";

const tags = {
  models: [
    { name: "qwen3.5:4b" },
    { name: "qwen3.5:4b-256k" },
    { name: "qwen3.8:27b-obliterated" },
    { name: "nomic-embed-text:latest" },
  ],
};

function probe(overrides: Partial<OllamaProbe> = {}): OllamaProbe {
  return {
    tags: async () => tags,
    show: async (id) =>
      id === "qwen3.5:4b"
        ? { capabilities: ["completion", "tools"], model_info: { "qwen35.context_length": 32768 } }
        : { capabilities: ["completion"] },
    binary: async () => "/opt/homebrew/bin/ollama",
    ...overrides,
  };
}

describe("Ollama catalog", () => {
  it("discovers installed chat models and hides the embedding model", async () => {
    const catalog = await readOllamaCatalog(probe());
    expect(catalog.status).toBe("online");
    expect(catalog.message).toBeNull();
    expect(catalog.models.map((model) => model.id)).toEqual([
      "qwen3.5:4b",
      "qwen3.5:4b-256k",
      "qwen3.8:27b-obliterated",
    ]);
    expect(catalog.models[0]).toMatchObject({ toolCalling: true, context: 32768 });
    expect(catalog.models[2]?.toolCalling).toBe(false);
  });

  it("says Ollama is offline and can be started when the binary is installed", async () => {
    const catalog = await readOllamaCatalog(
      probe({ tags: async () => Promise.reject(new Error("down")) }),
    );
    expect(catalog).toMatchObject({
      status: "offline",
      message: OLLAMA_OFFLINE_MESSAGE,
      canStart: true,
      models: [],
    });
  });

  it("says how to install Ollama when the binary is missing", async () => {
    const catalog = await readOllamaCatalog(
      probe({
        tags: async () => Promise.reject(new Error("down")),
        binary: async () => null,
      }),
    );
    expect(catalog.message).toBe(OLLAMA_MISSING_MESSAGE);
    expect(catalog.canStart).toBe(false);
  });

  it("reports a running server with no chat models", async () => {
    const catalog = await readOllamaCatalog(
      probe({ tags: async () => ({ models: [{ name: "nomic-embed-text:latest" }] }) }),
    );
    expect(catalog).toMatchObject({ status: "online", message: OLLAMA_EMPTY_MESSAGE, models: [] });
  });

  it("starts ollama serve and reads the catalog once the server answers", async () => {
    let running = false;
    const started: string[] = [];
    const catalog = await startOllama(
      {
        ...probe({
          tags: async () => {
            if (!running) throw new Error("down");
            return tags;
          },
        }),
        serve: async (binary) => {
          started.push(binary);
          running = true;
          return undefined;
        },
      },
      async () => {},
    );
    expect(started).toEqual(["/opt/homebrew/bin/ollama"]);
    expect(catalog.status).toBe("online");
    expect(catalog.models.map((model) => model.id)).toContain("qwen3.5:4b");
  });

  it("does not spawn ollama when it is already running", async () => {
    const started: string[] = [];
    const catalog = await startOllama(
      {
        ...probe(),
        serve: async (binary) => {
          started.push(binary);
        },
      },
      async () => {},
    );
    expect(started).toEqual([]);
    expect(catalog.status).toBe("online");
  });

  it("reports that Ollama is starting when the port stays closed", async () => {
    const catalog = await startOllama(
      {
        ...probe({ tags: async () => Promise.reject(new Error("down")) }),
        serve: async () => {},
      },
      async () => {},
    );
    expect(catalog.message).toBe(OLLAMA_STARTING_MESSAGE);
  });
});

describe("resolveOllamaBinary", () => {
  it("uses the Homebrew binary when it is executable and ignores other commands", () => {
    expect(
      resolveOllamaBinary(["/opt/homebrew/bin/ollama", "/tmp/not-ollama"], (candidate) =>
        candidate.endsWith("ollama"),
      ),
    ).toBe("/opt/homebrew/bin/ollama");
    expect(resolveOllamaBinary(["/tmp/curl"], () => true)).toBeNull();
  });
});
