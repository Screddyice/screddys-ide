import { describe, expect, it } from "vite-plus/test";

import { isLocalEmbeddingModel, ollamaChatModels } from "./localModels.ts";

const installed = {
  models: [
    { name: "qwen3.5:4b", details: { family: "qwen35", families: ["qwen35"] } },
    { name: "qwen3.5:4b-256k", details: { family: "qwen35", families: ["qwen35"] } },
    {
      name: "qwen3.8:27b-obliterated",
      details: { family: "qwen3", families: ["qwen3"] },
    },
    {
      name: "nomic-embed-text:latest",
      details: { family: "nomic-bert", families: ["nomic-bert"] },
    },
  ],
};

describe("ollama chat model discovery", () => {
  it("lists installed chat models and hides embedding models", () => {
    const shows = {
      "qwen3.5:4b": {
        capabilities: ["completion", "tools"],
        model_info: { "qwen35.context_length": 32768 },
      },
      "qwen3.5:4b-256k": {
        capabilities: ["completion", "tools", "thinking"],
        model_info: { "qwen35.context_length": 262144 },
      },
      "qwen3.8:27b-obliterated": {
        capabilities: ["completion"],
      },
      "nomic-embed-text:latest": {
        capabilities: ["embedding"],
      },
    };

    expect(ollamaChatModels(installed, shows)).toEqual([
      { id: "qwen3.5:4b", name: "qwen3.5:4b", toolCalling: true, context: 32768 },
      {
        id: "qwen3.5:4b-256k",
        name: "qwen3.5:4b-256k",
        toolCalling: true,
        context: 262144,
      },
      {
        id: "qwen3.8:27b-obliterated",
        name: "qwen3.8:27b-obliterated",
        toolCalling: false,
        context: null,
      },
    ]);
  });

  it("hides an embedding model by capability or family even when the name does not say embed", () => {
    expect(isLocalEmbeddingModel({ name: "library-text", capabilities: ["embedding"] })).toBe(true);
    expect(
      isLocalEmbeddingModel({ name: "library-text", family: "nomic-bert", capabilities: [] }),
    ).toBe(true);
    expect(
      ollamaChatModels({
        models: [{ name: "library-text", details: { family: "nomic-bert" } }],
      }),
    ).toEqual([]);
  });

  it("keeps a chat model when its capabilities are not known yet", () => {
    expect(ollamaChatModels({ models: [{ name: "qwen3.5:4b" }] })).toEqual([
      { id: "qwen3.5:4b", name: "qwen3.5:4b", toolCalling: false, context: null },
    ]);
  });

  it("returns nothing for an empty or unreadable catalog", () => {
    expect(ollamaChatModels(null)).toEqual([]);
    expect(ollamaChatModels({ models: "nope" })).toEqual([]);
  });
});
