import { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildProjectPickerChoices,
  isIncidentalProjectWorkspace,
  newThreadChooserProjects,
  type ProjectPickerSource,
} from "./projectPickerChoices";

function project(
  overrides: Partial<ProjectPickerSource> & Pick<ProjectPickerSource, "title" | "workspaceRoot">,
): ProjectPickerSource {
  return {
    environmentId: EnvironmentId.make("local"),
    archivedAt: null,
    ...overrides,
  };
}

describe("isIncidentalProjectWorkspace", () => {
  it("drops scratch sessions, observer stores, and temporary workspaces", () => {
    expect(
      isIncidentalProjectWorkspace(
        "/Users/screddy/.t3/scratch/2026-11-04-can-we-look-at-installing-90f3a22a",
      ),
    ).toBe(true);
    expect(isIncidentalProjectWorkspace("/Users/screddy/.screddys-ide/scratch")).toBe(true);
    expect(isIncidentalProjectWorkspace("/Users/screddy/.claude-mem/observer-sessions")).toBe(true);
    expect(
      isIncidentalProjectWorkspace("/Users/screddy/projects/_workspace/model-routing-verify"),
    ).toBe(true);
    expect(isIncidentalProjectWorkspace("/private/tmp/claude-501/screddy-e2e")).toBe(true);
  });

  it("keeps the projects root and the main folders", () => {
    expect(isIncidentalProjectWorkspace("/Users/screddy/projects")).toBe(false);
    expect(isIncidentalProjectWorkspace("/Users/screddy/projects/TMN")).toBe(false);
    expect(isIncidentalProjectWorkspace("/Users/screddy/projects/SRC")).toBe(false);
    expect(isIncidentalProjectWorkspace("/Users/screddy/projects/R2H")).toBe(false);
  });
});

describe("buildProjectPickerChoices", () => {
  it("lists projects, then TMN, SRC, and R2H, and leaves scratch sessions out", () => {
    const choices = buildProjectPickerChoices([
      project({
        title: "2026-11-04-can-we-look-at-installing-90f3a22a",
        workspaceRoot: "/Users/screddy/.t3/scratch/2026-11-04-can-we-look-at-installing-90f3a22a",
      }),
      project({
        title: "observer-sessions",
        workspaceRoot: "/Users/screddy/.claude-mem/observer-sessions",
      }),
      project({
        title: "Computer Use canary (temporary)",
        workspaceRoot: "/Users/screddy/projects/_workspace/screddy-cua-canary/project",
      }),
      project({ title: "projects", workspaceRoot: "/Users/screddy/projects" }),
      project({ title: "TMN", workspaceRoot: "/Users/screddy/projects/TMN" }),
      project({
        title: "Provider verification",
        workspaceRoot: "/Users/screddy/projects/_workspace/grok-routing-canary",
        archivedAt: "2026-11-30T03:04:44.783Z",
      }),
    ]);

    expect(choices.map((choice) => choice.label)).toEqual(["projects", "TMN", "SRC", "R2H"]);
    expect(choices[2]).toMatchObject({
      kind: "folder",
      workspaceRoot: "/Users/screddy/projects/SRC",
    });
    expect(choices[3]).toMatchObject({
      kind: "folder",
      workspaceRoot: "/Users/screddy/projects/R2H",
    });
  });

  it("still offers the main folders when only TMN is registered", () => {
    const choices = buildProjectPickerChoices([
      project({ title: "TMN", workspaceRoot: "/Users/screddy/projects/TMN" }),
    ]);

    expect(choices.map((choice) => `${choice.kind}:${choice.label}`)).toEqual([
      "project:TMN",
      "folder:SRC",
      "folder:R2H",
    ]);
  });
});

describe("newThreadChooserProjects", () => {
  const screddy = project({
    title: "screddys-ide",
    workspaceRoot: "/Users/screddy/projects/SRC/screddys-ide",
  });
  const scratch = project({ title: "scratch", workspaceRoot: "/Users/screddy/.t3/scratch" });
  const observer = project({
    title: "observer-sessions",
    workspaceRoot: "/Users/screddy/.claude-mem/observer-sessions",
  });
  const temporary = project({
    title: "model-routing-verify (temporary)",
    workspaceRoot: "/Users/screddy/projects/_workspace/model-routing-verify",
  });
  const noProject = project({
    title: "No project",
    workspaceRoot: "/Users/screddy/.screddys-ide/home",
  });

  it("hides scratch, observer, and temporary workspaces", () => {
    const chosen = newThreadChooserProjects([screddy, scratch, observer, temporary, noProject], {
      isScratch: (candidate) => candidate === noProject,
      isCurrent: () => false,
    });
    expect(chosen).toEqual([screddy]);
  });

  it("keeps the project you are in, even when it is temporary", () => {
    const chosen = newThreadChooserProjects([screddy, temporary], {
      isScratch: () => false,
      isCurrent: (candidate) => candidate === temporary,
    });
    expect(chosen).toEqual([screddy, temporary]);
  });
});
