import { describe, expect, it } from "vite-plus/test";

import {
  decideHookThreadLaunch,
  formatHookEntryText,
  formatHookFallbackTitle,
  hookTargetLabel,
  isHookTriggeredLaunch,
  pickOriginatingThread,
  type HookThreadCandidate,
} from "./hookThreadLaunch.ts";

const thread = (overrides: Partial<HookThreadCandidate> = {}): HookThreadCandidate => ({
  id: "thread-main",
  projectId: "proj-ide",
  title: "Keep the first split pane still",
  branch: "main",
  worktreePath: "/Users/screddy/projects/SRC/screddys-ide",
  updatedAtMs: 100,
  ...overrides,
});

describe("isHookTriggeredLaunch", () => {
  it("treats an explicit hook name as a hook run, even with a normal title", () => {
    expect(isHookTriggeredLaunch({ hookName: "JEV tool check", title: "Keep going" })).toBe(true);
  });

  it("treats internal check titles as hook runs", () => {
    expect(isHookTriggeredLaunch({ title: "JEV tool check" })).toBe(true);
    expect(isHookTriggeredLaunch({ title: "Corpus tool check" })).toBe(true);
    expect(isHookTriggeredLaunch({ title: "routed probe" })).toBe(true);
    expect(isHookTriggeredLaunch({ title: "Grok session check (auto test)" })).toBe(true);
    expect(isHookTriggeredLaunch({ title: "Memsync probe (Screddy IDE)" })).toBe(true);
    expect(isHookTriggeredLaunch({ title: "SCR-30 install check: delegate" })).toBe(true);
    expect(isHookTriggeredLaunch({ title: "routed writing" })).toBe(true);
  });

  it("does not treat a Texting assistant chat or a normal new chat as a hook run", () => {
    expect(isHookTriggeredLaunch({ title: "Texting assistant" })).toBe(false);
    expect(isHookTriggeredLaunch({ title: "New thread" })).toBe(false);
    expect(isHookTriggeredLaunch({ title: "Keep the first split pane still" })).toBe(false);
    expect(isHookTriggeredLaunch({ title: "" })).toBe(false);
    expect(isHookTriggeredLaunch({})).toBe(false);
  });
});

describe("formatHookFallbackTitle", () => {
  it("names a fallback thread after the hook and its target", () => {
    expect(
      formatHookFallbackTitle({ hookName: "JEV tool check", target: "screddys-ide/main" }),
    ).toBe("Hook: JEV tool check - screddys-ide/main");
  });

  it("falls back to Hook: name when there is no target", () => {
    expect(formatHookFallbackTitle({ hookName: "JEV tool check" })).toBe("Hook: JEV tool check");
    expect(formatHookFallbackTitle({ title: "Corpus tool check" })).toBe("Hook: Corpus tool check");
  });
});

describe("hookTargetLabel", () => {
  it("prefers project title and branch", () => {
    expect(
      hookTargetLabel({
        projectTitle: "screddys-ide",
        workspaceRoot: "/Users/screddy/projects/SRC/screddys-ide",
        branch: "feat/hooks",
      }),
    ).toBe("screddys-ide/feat/hooks");
  });

  it("uses the workspace folder name when the project has no title", () => {
    expect(
      hookTargetLabel({
        workspaceRoot: "/Users/screddy/projects/SRC/screddys-ide",
        branch: "main",
      }),
    ).toBe("screddys-ide/main");
  });
});

describe("formatHookEntryText", () => {
  it("wraps the hook prompt as an inline hook entry", () => {
    expect(
      formatHookEntryText({
        hookName: "JEV tool check",
        target: "screddys-ide/main",
        message: "Read-only check. Call jev_decide.",
      }),
    ).toBe("Hook: JEV tool check - screddys-ide/main\n\nRead-only check. Call jev_decide.");
  });

  it("still records a hook with no prompt so the originating thread shows it fired", () => {
    expect(formatHookEntryText({ hookName: "routed probe", message: "" })).toBe(
      "Hook: routed probe",
    );
  });
});

describe("pickOriginatingThread", () => {
  const main = thread();
  const branchWork = thread({
    id: "thread-branch",
    title: "Fix split pane click",
    branch: "fix/split-pane-stable-click",
    worktreePath: "/tmp/wt-split",
    updatedAtMs: 200,
  });
  const staleHook = thread({
    id: "thread-old-hook",
    title: "JEV tool check",
    updatedAtMs: 300,
  });
  const assistant = thread({
    id: "thread-assistant",
    title: "Texting assistant",
    updatedAtMs: 400,
  });
  const otherProject = thread({
    id: "thread-other",
    projectId: "proj-other",
    title: "Other work",
    updatedAtMs: 500,
  });

  it("reuses the caller thread when it belongs to the same project", () => {
    expect(
      pickOriginatingThread({
        callerThreadId: "thread-branch",
        projectId: "proj-ide",
        candidates: [main, branchWork, staleHook],
      })?.id,
    ).toBe("thread-branch");
  });

  it("does not reuse a caller from a different project", () => {
    expect(
      pickOriginatingThread({
        callerThreadId: "thread-other",
        projectId: "proj-ide",
        branch: "main",
        worktreePath: main.worktreePath,
        candidates: [main, otherProject],
      })?.id,
    ).toBe("thread-main");
  });

  it("prefers a thread tied to the same worktree, then the same branch", () => {
    expect(
      pickOriginatingThread({
        projectId: "proj-ide",
        worktreePath: "/tmp/wt-split",
        branch: "main",
        candidates: [main, branchWork],
      })?.id,
    ).toBe("thread-branch");
    expect(
      pickOriginatingThread({
        projectId: "proj-ide",
        branch: "main",
        candidates: [main, branchWork],
      })?.id,
    ).toBe("thread-main");
  });

  it("ignores other hook-check threads and the Texting assistant when looking for a workspace origin", () => {
    expect(
      pickOriginatingThread({
        projectId: "proj-ide",
        branch: "main",
        candidates: [staleHook, assistant, main],
      })?.id,
    ).toBe("thread-main");
  });

  it("returns null when no originating thread exists", () => {
    expect(
      pickOriginatingThread({
        projectId: "proj-ide",
        branch: "main",
        candidates: [staleHook, assistant, otherProject],
      }),
    ).toBeNull();
  });
});

describe("decideHookThreadLaunch", () => {
  it("reuses the originating thread instead of opening a new chat", () => {
    const decision = decideHookThreadLaunch({
      title: "JEV tool check",
      message: "Read-only check. Call jev_decide.",
      projectId: "proj-ide",
      branch: "main",
      target: "screddys-ide/main",
      candidates: [thread()],
    });
    expect(decision).toEqual({
      action: "reuse",
      threadId: "thread-main",
      text: "Hook: JEV tool check - screddys-ide/main\n\nRead-only check. Call jev_decide.",
    });
  });

  it("creates a descriptively named thread only when no origin exists", () => {
    const decision = decideHookThreadLaunch({
      hookName: "JEV tool check",
      title: "JEV tool check",
      projectId: "proj-ide",
      target: "screddys-ide/main",
      candidates: [thread({ title: "JEV tool check", id: "thread-old-hook" })],
    });
    expect(decision).toEqual({
      action: "create",
      title: "Hook: JEV tool check - screddys-ide/main",
    });
  });

  it("leaves ordinary new chats alone", () => {
    expect(
      decideHookThreadLaunch({
        title: "Keep the first split pane still",
        projectId: "proj-ide",
        candidates: [thread()],
      }),
    ).toEqual({ action: "launch" });
  });
});
