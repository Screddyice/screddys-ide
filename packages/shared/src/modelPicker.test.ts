import { describe, expect, it } from "vite-plus/test";

import {
  isRetiredModelPickerDriver,
  replaceRetiredModelSelection,
  retiredModelReplacement,
} from "./modelPicker.ts";

const provider = (
  driver: string,
  models: ReadonlyArray<{ slug: string; isDefault?: boolean }>,
  status = "ready",
) => ({
  driver,
  instanceId: driver,
  enabled: true,
  installed: true,
  status,
  models,
});

describe("retired model picker providers", () => {
  it("retires the Grok provider and leaves Cursor models in place", () => {
    expect(isRetiredModelPickerDriver("grok")).toBe(true);
    expect(isRetiredModelPickerDriver("cursor")).toBe(false);
    const cursor = provider("cursor", [
      { slug: "auto", isDefault: true },
      { slug: "grok-4.7" },
      { slug: "composer-2" },
    ]);
    expect(retiredModelReplacement([provider("grok", [{ slug: "grok-4.7" }]), cursor])).toEqual({
      instanceId: "cursor",
      model: "auto",
    });
    expect(cursor.models.map((model) => model.slug)).toEqual(["auto", "grok-4.7", "composer-2"]);
  });

  it("switches a stored Grok selection to Cursor Auto", () => {
    const providers = [
      provider("codex", [{ slug: "gpt-6-astra", isDefault: true }]),
      provider("cursor", [{ slug: "auto", isDefault: true }, { slug: "composer-2" }]),
      provider("grok", [{ slug: "grok-4.7", isDefault: true }]),
    ];
    expect(
      replaceRetiredModelSelection({ instanceId: "grok", model: "grok-4.7" }, providers),
    ).toEqual({ instanceId: "cursor", model: "auto" });
    // When Cursor offers the same model, the chat keeps it rather than dropping to Auto.
    const withGrok = providers.map((entry) =>
      entry.driver === "cursor"
        ? provider("cursor", [{ slug: "auto", isDefault: true }, { slug: "grok-4.7" }])
        : entry,
    );
    expect(
      replaceRetiredModelSelection({ instanceId: "grok", model: "grok-4.7" }, withGrok),
    ).toEqual({ instanceId: "cursor", model: "grok-4.7" });
  });

  it("skips a Cursor account that is out of usage", () => {
    const exhausted = { ...provider("cursor", [{ slug: "grok-4.7" }]), outOfUsage: true };
    const secondary = {
      ...provider("cursor", [{ slug: "grok-4.7" }]),
      instanceId: "cursor_review_secondary",
    };
    expect(
      replaceRetiredModelSelection({ instanceId: "grok", model: "grok-4.7" }, [
        provider("grok", [{ slug: "grok-4.7" }]),
        exhausted,
        secondary,
      ]),
    ).toEqual({ instanceId: "cursor_review_secondary", model: "grok-4.7" });
  });

  it("keeps a Cursor selection, including a Grok model billed to Cursor", () => {
    const selection = {
      instanceId: "cursor",
      model: "grok-4.7",
      options: [{ id: "fast", value: true }],
    };
    expect(
      replaceRetiredModelSelection(selection, [
        provider("cursor", [{ slug: "auto" }, { slug: "grok-4.7" }]),
      ]),
    ).toBe(selection);
  });

  it("keeps the Grok selection when no other provider is ready", () => {
    const selection = { instanceId: "grok", model: "grok-build" };
    expect(replaceRetiredModelSelection(selection, [provider("cursor", [], "error")])).toBe(
      selection,
    );
  });

  it("uses Cursor Auto even when the Cursor catalog has not listed it", () => {
    expect(retiredModelReplacement([provider("cursor", [])])).toEqual({
      instanceId: "cursor",
      model: "auto",
    });
  });
});
