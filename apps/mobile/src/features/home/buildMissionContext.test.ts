import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, it, expect } from "vite-plus/test";
import { missionContext, type ContextInput } from "./buildMissionContext";

const mac = EnvironmentId.make("mac");
const cloud = EnvironmentId.make("cloud");
const projectId = ProjectId.make("shared");
const input: ContextInput = {
  environments: [
    { environmentId: mac, label: "Mac", connectionState: "connected" },
    { environmentId: cloud, label: "Cloud", connectionState: "disconnected" },
  ],
  selectedEnvironmentId: null,
  scopes: [mac, cloud].map((environmentId) => ({
    key: environmentId,
    title: "App",
    projectRefs: [{ environmentId, projectId }],
  })),
  threads: [mac, cloud].map((environmentId) => ({
    id: ThreadId.make("thread"),
    environmentId,
    projectId,
    title: environmentId,
    updatedAt: "2026-01-01T00:00:00Z",
    archivedAt: null,
  })),
};
describe("Mission Control context", () => {
  it("isolates identical project IDs and removes cached records on disconnect", () => {
    expect(missionContext(input).projects).toEqual([
      { key: mac, title: "App", threads: [input.threads[0]] },
    ]);
    expect(missionContext({ ...input, selectedEnvironmentId: cloud }).projects).toEqual([]);
  });
  it("uses the selected connection and excludes archived threads", () => {
    const environments = input.environments.map((e) => ({ ...e, connectionState: "connected" }));
    const threads = input.threads.map((t) => ({ ...t, archivedAt: t.updatedAt }));
    expect(
      missionContext({ ...input, environments, threads, selectedEnvironmentId: cloud }).projects,
    ).toEqual([{ key: cloud, title: "App", threads: [] }]);
  });
});
