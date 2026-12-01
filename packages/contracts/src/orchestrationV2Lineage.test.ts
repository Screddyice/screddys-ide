import { describe, expect, it } from "@effect/vitest";
import { ThreadId } from "./baseSchemas.ts";
import {
  isHiddenCheckThreadLineage,
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
} from "./orchestrationV2.ts";

const root = ThreadId.make("thread:root");
const child = ThreadId.make("thread:child");

const listed: OrchestrationV2AppThreadLineage = {
  parentThreadId: null,
  relationshipToParent: null,
  rootThreadId: root,
};

describe("isListedThreadLineage", () => {
  it("lists ordinary top-level threads", () => {
    expect(isListedThreadLineage(listed)).toBe(true);
    expect(
      isListedThreadLineage({
        parentThreadId: root,
        relationshipToParent: "fork",
        rootThreadId: root,
      }),
    ).toBe(true);
  });

  it("hides subagents, side chats, and model checks from thread lists", () => {
    expect(
      isListedThreadLineage({
        parentThreadId: root,
        relationshipToParent: "subagent",
        rootThreadId: root,
      }),
    ).toBe(false);
    expect(
      isListedThreadLineage({
        parentThreadId: root,
        relationshipToParent: "fork",
        rootThreadId: root,
        sideChat: true,
      }),
    ).toBe(false);
    const check: OrchestrationV2AppThreadLineage = {
      parentThreadId: root,
      relationshipToParent: "subagent",
      rootThreadId: root,
      checkRole: "secondary",
    };
    expect(isHiddenCheckThreadLineage(check)).toBe(true);
    expect(isListedThreadLineage(check)).toBe(false);
    expect(
      isListedThreadLineage({
        parentThreadId: child,
        relationshipToParent: null,
        rootThreadId: root,
        checkRole: "third",
      }),
    ).toBe(false);
  });
});
