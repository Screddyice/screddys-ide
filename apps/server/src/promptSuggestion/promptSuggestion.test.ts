import { describe, expect, it } from "vite-plus/test";

import {
  assembleSuggestionPrompt,
  isTinyLocalModel,
  readSuggestionReply,
  selectSuggestionModel,
  selectSuggestionModelFromProviders,
  SUGGESTION_LAST_ASSISTANT_CHAR_LIMIT,
  type SuggestionModelCandidate,
  type SuggestionProviderSnapshot,
} from "./promptSuggestion.ts";

const candidate = (
  driver: string,
  model: string,
  available = true,
  instanceId = driver,
): SuggestionModelCandidate => ({ instanceId, driver, model, available });

const provider = (
  driver: string,
  models: readonly string[],
  available = true,
  fallbackModel = models[0] ?? "default",
): SuggestionProviderSnapshot => ({
  instanceId: driver,
  driver,
  available,
  models,
  fallbackModel,
});

describe("selectSuggestionModel", () => {
  it("prefers Claude, then Cursor, then Codex", () => {
    const selected = selectSuggestionModel([
      candidate("codex", "gpt-6-luna"),
      candidate("cursor", "composer-2"),
      candidate("claudeAgent", "claude-haiku-5-5"),
    ]);
    expect(selected).toMatchObject({ driver: "claudeAgent", model: "claude-haiku-5-5" });

    expect(
      selectSuggestionModel([
        candidate("codex", "gpt-6-luna"),
        candidate("cursor", "composer-2"),
        candidate("claudeAgent", "claude-haiku-5-5", false),
      ]),
    ).toMatchObject({ driver: "cursor", model: "composer-2" });

    expect(
      selectSuggestionModel([
        candidate("codex", "gpt-6-luna"),
        candidate("cursor", "composer-2", false),
      ]),
    ).toMatchObject({ driver: "codex", model: "gpt-6-luna" });
  });

  it("never selects a removed Grok default, even when it is the only provider", () => {
    expect(selectSuggestionModel([candidate("grok", "grok-build")])).toBeNull();
    expect(
      selectSuggestionModel([
        candidate("grok", "grok-4.7", true, "grok"),
        candidate("claudeAgent", "claude-opus-5-5", false),
      ]),
    ).toBeNull();
  });

  it("keeps a Cursor model that is named Grok", () => {
    expect(selectSuggestionModel([candidate("cursor", "grok-4.7")])).toMatchObject({
      driver: "cursor",
      model: "grok-4.7",
    });
  });

  it("uses a tiny local model only when nothing capable is available", () => {
    expect(isTinyLocalModel("ollama/qwen3.5:4b")).toBe(true);
    expect(isTinyLocalModel("qwen3.5:4b-256k")).toBe(true);
    expect(isTinyLocalModel("nomic-embed-text")).toBe(false);
    expect(isTinyLocalModel("ollama/qwen3.8:27b-obliterated")).toBe(false);
    expect(isTinyLocalModel("opencode/big-pickle")).toBe(false);

    expect(
      selectSuggestionModel([
        candidate("opencode", "ollama/qwen3.5:4b"),
        candidate("codex", "gpt-6-luna"),
      ]),
    ).toMatchObject({ driver: "codex" });

    expect(selectSuggestionModel([candidate("opencode", "ollama/qwen3.5:4b")])).toMatchObject({
      driver: "opencode",
      model: "ollama/qwen3.5:4b",
    });
    expect(selectSuggestionModel([candidate("opencode", "nomic-embed-text")])).toBeNull();

    expect(
      selectSuggestionModel([
        candidate("opencode", "ollama/qwen3.5:4b"),
        candidate("opencode", "ollama/qwen3.8:27b-obliterated", true, "opencode-large"),
      ]),
    ).toMatchObject({ instanceId: "opencode-large", model: "ollama/qwen3.8:27b-obliterated" });
  });

  it("picks a capable catalog model and falls back to a tiny one only for that provider", () => {
    expect(
      selectSuggestionModelFromProviders([
        provider(
          "opencode",
          ["ollama/qwen3.5:4b", "nomic-embed-text"],
          true,
          "opencode/big-pickle",
        ),
        provider("claudeAgent", ["claude-opus-5-5", "claude-haiku-5-5"], true, "claude-haiku-5-5"),
        provider("grok", ["grok-build"], true, "grok-build"),
      ]),
    ).toMatchObject({ driver: "claudeAgent", model: "claude-haiku-5-5" });

    expect(
      selectSuggestionModelFromProviders([
        provider(
          "opencode",
          ["nomic-embed-text", "ollama/qwen3.5:4b"],
          true,
          "opencode/big-pickle",
        ),
      ]),
    ).toMatchObject({ model: "ollama/qwen3.5:4b" });
  });
});

describe("assembleSuggestionPrompt", () => {
  it("includes the repo, the goal, the recent conversation, and the full last assistant turn", () => {
    const lastAssistant = `The Keychain helper is in apps/server/src/secrets/keychain.ts. ${"detail ".repeat(200)}`;
    expect(lastAssistant.length).toBeGreaterThan(800);
    expect(lastAssistant.length).toBeLessThan(SUGGESTION_LAST_ASSISTANT_CHAR_LIMIT);

    const prompt = assembleSuggestionPrompt({
      repo: "Screddyice/screddys-ide",
      branch: "main",
      goal: "Unlock Bitwarden from the Keychain",
      title: "Bitwarden setup",
      messages: [
        { role: "user", text: "Wire the Keychain unlock." },
        { role: "assistant", text: lastAssistant },
      ],
      lastAssistant,
    });

    expect(prompt).toContain("Repo: Screddyice/screddys-ide");
    expect(prompt).toContain("Branch: main");
    expect(prompt).toContain("Goal: Unlock Bitwarden from the Keychain");
    expect(prompt).toContain("User: Wire the Keychain unlock.");
    expect(prompt).toContain(lastAssistant.trim());
    expect(prompt).not.toContain("Trimmed transcript");
    expect(prompt).toContain("Last assistant turn:");
  });

  it("keeps the latest messages and does not clip the last assistant turn to 800 characters", () => {
    const messages = Array.from({ length: 20 }, (_, index) => ({
      role: index % 2 === 0 ? ("user" as const) : ("assistant" as const),
      text: `message ${index} ${"x".repeat(index === 19 ? 1_500 : 3_000)}`,
    }));
    const lastAssistant = messages[19]!.text;
    const prompt = assembleSuggestionPrompt({ messages, lastAssistant });

    expect(prompt).not.toContain("message 0 ");
    expect(prompt).toContain("message 8 ");
    expect(prompt).toContain(lastAssistant);
    expect(prompt).not.toContain("x".repeat(2_100));
  });
});

describe("readSuggestionReply", () => {
  it("returns the message and treats an empty or unusable reply as a failed draft", () => {
    expect(readSuggestionReply("Store the API key in the Keychain.")).toBe(
      "Store the API key in the Keychain.",
    );
    expect(readSuggestionReply('{"transcription":"Run the Keychain tests."}')).toBe(
      "Run the Keychain tests.",
    );
    expect(readSuggestionReply("")).toBeNull();
    expect(readSuggestionReply("   ")).toBeNull();
    expect(readSuggestionReply("nope")).toBeNull();
  });
});
