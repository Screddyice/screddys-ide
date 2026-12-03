import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  deviceTransferPrompt,
  deviceTransferSetupTargets,
  pickDeviceTransferSetupTarget,
  deviceTransferTargets,
  pickDeviceTransferTarget,
  transferPushNeeded,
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
    branchState: "pushed",
    uncommitted: false,
  });
  expect(prompt).toContain("Device Transfer from Shawn's Mac");
  expect(prompt).toContain('"Fix the voice button"');
  expect(prompt).toContain("fix/voice-button");
  expect(prompt).toMatch(/attached/i);
  expect(prompt).toMatch(/pushed just now/i);
  const noBranch = deviceTransferPrompt({
    sourceLabel: "Mac",
    title: "Notes",
    branch: null,
    branchState: "unknown",
    uncommitted: false,
  });
  expect(noBranch).not.toMatch(/branch/i);
});

it("is honest about what did not make it across", () => {
  const base = { sourceLabel: "Mac", title: "T", branch: "b" };
  expect(deviceTransferPrompt({ ...base, branchState: "push-failed", uncommitted: false })).toMatch(
    /could not be pushed/i,
  );
  expect(deviceTransferPrompt({ ...base, branchState: "no-remote", uncommitted: false })).toMatch(
    /no remote/i,
  );
  expect(deviceTransferPrompt({ ...base, branchState: "unknown", uncommitted: false })).toMatch(
    /could not be checked/i,
  );
  const dirty = deviceTransferPrompt({ ...base, branchState: "current", uncommitted: true });
  expect(dirty).toMatch(/uncommitted changes/i);
  expect(dirty).toMatch(/not .*here/i);
});

it("pushes only a branch that has somewhere to go and something to send", () => {
  const status = {
    isRepo: true,
    hasPrimaryRemote: true,
    refName: "fix/voice-button",
    hasUpstream: true,
    aheadCount: 0,
  };
  expect(transferPushNeeded(status)).toBe(false);
  expect(transferPushNeeded({ ...status, aheadCount: 2 })).toBe(true);
  expect(transferPushNeeded({ ...status, hasUpstream: false })).toBe(true);
  expect(transferPushNeeded({ ...status, aheadCount: 2, hasPrimaryRemote: false })).toBe(false);
  expect(transferPushNeeded({ ...status, aheadCount: 2, refName: null })).toBe(false);
  expect(transferPushNeeded({ ...status, aheadCount: 2, isRepo: false })).toBe(false);
});

it("offers paired machines that lack the project for setup, and never the ones that have it", () => {
  const all = new Map([...labels, [env("laptop"), "Laptop"]]);
  const setup = deviceTransferSetupTargets(
    project("mac", "p-mac"),
    [project("mac", "p-mac"), project("cloud", "p-cloud")],
    all,
  );
  expect(setup).toEqual([{ environmentId: env("laptop"), label: "Laptop" }]);
  expect(pickDeviceTransferSetupTarget("transfer-setup:laptop", setup)).toEqual(setup[0]);
  // A machine that already has the project is a transfer target, not a setup target.
  expect(pickDeviceTransferSetupTarget("transfer-setup:cloud", setup)).toBeNull();
  expect(pickDeviceTransferSetupTarget("transfer:laptop", setup)).toBeNull();
});
