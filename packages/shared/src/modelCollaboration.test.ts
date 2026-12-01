import { describe, expect, it } from "@effect/vitest";

import {
  QUEUED_HANDOFF_ACTION_TOOLTIPS,
  checkOrderRoleLabel,
  collaborationHandoffPresentation,
  collaborationModelName,
  collaborationPartyName,
  firstMeaningfulLine,
  labeledCheckParticipant,
  nextCheckRole,
} from "./modelCollaboration.ts";

describe("collaborationModelName", () => {
  it("maps slugs to short family names", () => {
    expect(collaborationModelName("anthropic/claude-opus-4-5")).toBe("Opus");
    expect(collaborationModelName("claude-sonnet-4")).toBe("Sonnet");
    expect(collaborationModelName("openai/gpt-5")).toBe("Codex");
    expect(collaborationModelName("gpt-5.1-codex")).toBe("Codex");
    expect(collaborationModelName("grok-4")).toBe("Grok");
    expect(collaborationModelName("gemini-3-pro")).toBe("Gemini");
    expect(collaborationModelName(null)).toBeUndefined();
  });
});

describe("collaborationPartyName", () => {
  it("uses a thread title when it adds meaning", () => {
    expect(collaborationPartyName({ modelSlug: "claude-opus-4", threadTitle: "Supervisor" })).toBe(
      "Supervisor (Opus)",
    );
  });

  it("does not repeat a generic or matching title", () => {
    expect(collaborationPartyName({ modelSlug: "gpt-5-codex", threadTitle: "Agent" })).toBe(
      "Codex",
    );
    expect(collaborationPartyName({ modelSlug: "codex", threadTitle: "Codex" })).toBe("Codex");
  });
});

describe("labeledCheckParticipant", () => {
  it("stars the primary model and names later checks", () => {
    expect(labeledCheckParticipant("primary", "Claude")).toBe("★ Claude (Primary)");
    expect(labeledCheckParticipant("secondary", "Codex")).toBe("Codex (Secondary)");
    expect(labeledCheckParticipant("third", "Grok")).toBe("Grok (Third)");
    expect(checkOrderRoleLabel("secondary")).toBe("Secondary");
  });
});

describe("collaborationHandoffPresentation", () => {
  it("replaces the bare Agent label with a model-to-model route", () => {
    const queued = collaborationHandoffPresentation({
      kind: "queued",
      preview: "Important: your shell may start in ~/projects,\nthen move.",
      sender: { modelSlug: "gpt-5-codex", threadTitle: "Agent" },
      receiver: { modelSlug: "claude-opus-4" },
    });
    expect(queued.badge).toBe("Model handoff");
    expect(queued.label).toBe("Codex to Opus");
    expect(queued.summary).toBe("Important: your shell may start in ~/projects,");
    expect(queued.label).not.toBe("Agent");
  });

  it("names a supervisor handoff when the receiver model is unknown", () => {
    const sent = collaborationHandoffPresentation({
      kind: "transcript",
      preview: "Please confirm the branch.",
      sender: { modelSlug: "claude-opus-4", threadTitle: "Supervisor" },
    });
    expect(sent.badge).toBe("Cross-model note");
    expect(sent.label).toBe("Supervisor (Opus) to this thread");
  });

  it("formats a check result fed back into the primary chat", () => {
    const note = collaborationHandoffPresentation({
      kind: "check-result",
      preview: "The types compile and the tests pass.",
      sender: { modelSlug: "gpt-5-codex", checkRole: "secondary" },
    });
    expect(note.badge).toBe("Cross-model note");
    expect(note.label).toBe("★ Primary got a check from Codex (Secondary)");
    expect(note.heading).toBe(
      "★ Primary got a check from Codex (Secondary): The types compile and the tests pass.",
    );
  });
});

describe("firstMeaningfulLine and helpers", () => {
  it("truncates a long first line", () => {
    expect(firstMeaningfulLine("a".repeat(200), 20)).toBe(`${"a".repeat(19)}…`);
  });

  it("assigns Secondary then Third", () => {
    expect(nextCheckRole([])).toBe("secondary");
    expect(nextCheckRole(["secondary"])).toBe("third");
    expect(nextCheckRole(["secondary", "third"])).toBe("third");
  });

  it("explains the queued chip actions", () => {
    expect(QUEUED_HANDOFF_ACTION_TOOLTIPS.sendNow).toContain("cross-model note");
    expect(QUEUED_HANDOFF_ACTION_TOOLTIPS.edit).toContain("Edit");
    expect(QUEUED_HANDOFF_ACTION_TOOLTIPS.dismiss).toContain("Dismiss");
  });
});
