import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  deviceTransferPrompt,
  deviceTransferTargets,
  pickDeviceTransferTarget,
} from "./deviceTransfer";

const env = (id: string) => EnvironmentId.make(id);
const project = (environmentId: string, projectId: string) => ({
  environmentId: env(environmentId),
  projectId: ProjectId.make(projectId),
});
const labels = new Map([
  [env("mac"), "Shawn's Mac"],
  [env("cloud"), "Cloud box"],
]);

it("offers the other machines that hold the same project, one row each, by name", () => {
  const targets = deviceTransferTargets(
    project("mac", "p-mac"),
    [
      project("mac", "p-mac"),
      project("laptop", "p-laptop"),
      project("cloud", "p-cloud"),
      project("cloud", "p-cloud-2"),
    ],
    labels,
  );
  expect(targets).toEqual([
    { ...project("cloud", "p-cloud"), label: "Cloud box" },
    { ...project("laptop", "p-laptop"), label: "laptop" },
  ]);
  // A project that lives on one machine has nowhere to go.
  expect(deviceTransferTargets(project("mac", "p-mac"), [project("mac", "p-mac")], labels)).toEqual(
    [],
  );
});

it("maps a clicked menu row back to its machine, and nothing else", () => {
  const targets = deviceTransferTargets(project("mac", "p"), [project("cloud", "p-cloud")], labels);
  expect(pickDeviceTransferTarget("transfer:cloud", targets)).toEqual(targets[0]);
  expect(pickDeviceTransferTarget("transfer:elsewhere", targets)).toBeNull();
  expect(pickDeviceTransferTarget("archive", targets)).toBeNull();
});

it("tells the next machine where the work came from and to check its copy before continuing", () => {
  const prompt = deviceTransferPrompt({
    sourceLabel: "Shawn's Mac",
    title: "Fix the voice button",
    branch: "fix/voice-button",
  });
  expect(prompt).toContain("Device Transfer from Shawn's Mac");
  expect(prompt).toContain('"Fix the voice button"');
  expect(prompt).toContain("fix/voice-button");
  expect(prompt).toMatch(/attached/i);
  const noBranch = deviceTransferPrompt({ sourceLabel: "Mac", title: "Notes", branch: null });
  expect(noBranch).not.toMatch(/branch/i);
});
