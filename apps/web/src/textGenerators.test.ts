import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  GROK_PROXY_TEXT_GENERATOR,
  TEXT_GENERATOR_PRESETS,
  defaultTextGeneratorModel,
  nextTextGeneratorId,
  textGeneratorBrand,
} from "./textGenerators";

describe("nextTextGeneratorId", () => {
  it("skips ids that would make a selection name another target", () => {
    const settings = {
      providerInstances: {
        [ProviderInstanceId.make("openai")]: { driver: ProviderDriverKind.make("codex") },
      },
      textGenerators: {
        [ProviderInstanceId.make("openai-2")]: {
          kind: "openaiCompatible" as const,
          baseUrl: "https://api.openai.com/v1",
          apiKey: "",
          enabled: true,
        },
      },
    };
    const providers = [{ instanceId: ProviderInstanceId.make("openai-3") }];

    expect(nextTextGeneratorId("openai", settings, providers)).toBe("openai-4");
    // A driver's default instance id is taken even before it has a snapshot or config.
    expect(nextTextGeneratorId("cursor", settings, [])).toBe("cursor-2");
    expect(nextTextGeneratorId("openrouter", settings, providers)).toBe("openrouter");
  });
});

describe("textGeneratorBrand", () => {
  it.each([
    ["anthropic", "https://proxy.example/v1", "anthropic"],
    ["openaiCompatible", "https://openrouter.ai/api/v1", "openrouter"],
    ["openaiCompatible", "https://api.openai.com/v1", "openai"],
    ["openaiCompatible", "http://localhost:11434/v1", "ollama"],
    ["openaiCompatible", "http://localhost:1234/v1", "openaiCompatible"],
    ["openaiCompatible", "http://127.0.0.1:18656/v1", "openaiCompatible"],
  ] as const)("%s at %s shows the %s icon", (kind, baseUrl, brand) => {
    expect(textGeneratorBrand({ kind, baseUrl })).toBe(brand);
  });
});

describe("grok proxy preset", () => {
  const preset = TEXT_GENERATOR_PRESETS.find((item) => item.id === "grok-proxy");

  it("points at the local proxy, allows an empty key, and defaults to the fast model", () => {
    expect(preset).toMatchObject({
      kind: "openaiCompatible",
      label: "Grok proxy",
      baseUrl: GROK_PROXY_TEXT_GENERATOR.baseUrl,
      defaultModel: GROK_PROXY_TEXT_GENERATOR.model,
      apiKeyOptional: true,
      editableBaseUrl: true,
    });
    expect(GROK_PROXY_TEXT_GENERATOR).toEqual({
      baseUrl: "http://127.0.0.1:18656/v1",
      model: "grok-4.20-0309-non-reasoning",
    });
  });

  it("selects the default model only when the proxy lists it", () => {
    expect(preset).toBeDefined();
    expect(
      defaultTextGeneratorModel(preset!, [
        { id: "grok-4.20-0309-reasoning" },
        { id: "grok-4.20-0309-non-reasoning" },
      ]),
    ).toBe("grok-4.20-0309-non-reasoning");
    expect(defaultTextGeneratorModel(preset!, [{ id: "grok-4.7" }])).toBeNull();
    expect(
      defaultTextGeneratorModel(TEXT_GENERATOR_PRESETS[0]!, [{ id: "gpt-5.4-mini" }]),
    ).toBeNull();
  });
});
