import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";

import {
  offlineTakeoverTarget,
  selectedTransferTarget,
  deviceTransferPrompt,
  parseDeviceTransferPrompt,
  deviceTransferSetupTargets,
  pickDeviceTransferSetupTarget,
  deviceTransferTargets,
  pickDeviceTransferTarget,
  transferBranchCheck,
  transferCarriesUncommitted,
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

it("hands an offline machine's thread to a connected machine with the project, the cloud first", () => {
  const candidate = (id: string, machine: string, projectId: string | null = `p-${id}`) => ({
    environmentId: EnvironmentId.make(id),
    projectId: projectId === null ? null : ProjectId.make(projectId),
    label: id,
    machine,
  });
  const mac = EnvironmentId.make("mac");
  const connected = (online: string[]) => (id: EnvironmentId) => online.includes(id);
  const candidates = [
    candidate("mac", "laptop"),
    candidate("laptop", "laptop"),
    candidate("cloud", "server"),
    candidate("bare", "server", null),
  ];
  expect(
    selectedTransferTarget(mac, env("laptop"), candidates, connected(["laptop", "cloud"])),
  ).toEqual({ ...project("laptop", "p-laptop"), label: "laptop" });
  for (const unavailable of ["mac", "cloud", "bare", "other"]) {
    expect(
      selectedTransferTarget(
        mac,
        env(unavailable),
        candidates,
        connected(["mac", "bare", "laptop"]),
      ),
    ).toBeNull();
  }
  expect(offlineTakeoverTarget(mac, candidates, connected(["laptop", "cloud", "bare"]))).toEqual({
    environmentId: "cloud",
    projectId: "p-cloud",
    label: "cloud",
  });
  expect(offlineTakeoverTarget(mac, candidates, connected(["laptop", "bare"]))?.environmentId).toBe(
    "laptop",
  );
  expect(offlineTakeoverTarget(mac, candidates, connected(["mac", "bare"]))).toBeNull();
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
    history: { kind: "full" },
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
    history: { kind: "full" },
  });
  expect(noBranch).not.toMatch(/branch/i);
});

it("is honest about what did not make it across", () => {
  const base = { sourceLabel: "Mac", title: "T", branch: "b", history: { kind: "full" } as const };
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
  const stale = deviceTransferPrompt({
    ...base,
    branchState: "current",
    uncommitted: false,
    history: { kind: "local", omitted: 12 },
  });
  expect(stale).toMatch(/last copy/i);
  expect(stale).toMatch(/oldest 12 items/i);
  expect(
    deviceTransferPrompt({
      ...base,
      branchState: "current",
      uncommitted: false,
      history: { kind: "none" },
    }),
  ).toMatch(/no history could be attached/i);
});

it("pushes only the thread's own branch, and only when it has somewhere to go and something to send", () => {
  const branch = "fix/voice-button";
  const status = {
    isRepo: true,
    hasPrimaryRemote: true,
    refName: branch,
    hasUpstream: true,
    aheadCount: 0,
  };
  expect(transferBranchCheck(branch, status)).toBe("current");
  expect(transferBranchCheck(branch, { ...status, aheadCount: 2 })).toBe("push");
  expect(transferBranchCheck(branch, { ...status, hasUpstream: false })).toBe("push");
  expect(transferBranchCheck(branch, { ...status, aheadCount: 2, hasPrimaryRemote: false })).toBe(
    "no-remote",
  );
  expect(transferBranchCheck(branch, { ...status, aheadCount: 2, isRepo: false })).toBe("unknown");
});

it("never pushes or vouches for a checkout that has left the thread's branch", () => {
  const status = {
    isRepo: true,
    hasPrimaryRemote: true,
    refName: "some/other-branch",
    hasUpstream: true,
    aheadCount: 3,
  };
  // Switched to another branch: pushing it would send the wrong work.
  expect(transferBranchCheck("fix/voice-button", status)).toBe("unknown");
  // Detached, even with nothing ahead: says nothing about the thread's branch.
  expect(transferBranchCheck("fix/voice-button", { ...status, refName: null, aheadCount: 0 })).toBe(
    "unknown",
  );
  // A thread with no recorded branch has nothing to push on its behalf.
  expect(transferBranchCheck(null, status)).toBe("unknown");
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

it("recognises a sent transfer message, so the thread can show the completed card", () => {
  const input = {
    sourceLabel: "Shawn's Mac: studio",
    title: 'Fix the "voice" button',
    branchState: "pushed" as const,
    uncommitted: true,
    history: { kind: "full" } as const,
  };
  expect(
    parseDeviceTransferPrompt(deviceTransferPrompt({ ...input, branch: "fix/voice" })),
  ).toEqual({
    sourceLabel: "Shawn's Mac: studio",
    title: 'Fix the "voice" button',
    branch: "fix/voice",
  });
  expect(parseDeviceTransferPrompt(deviceTransferPrompt({ ...input, branch: null }))).toEqual({
    sourceLabel: "Shawn's Mac: studio",
    title: 'Fix the "voice" button',
    branch: null,
  });
  // Text the user added after the opening line does not hide the card.
  expect(
    parseDeviceTransferPrompt(
      `${deviceTransferPrompt({ ...input, branch: null })} Also run the tests.`,
    ),
  )?.toMatchObject({ sourceLabel: "Shawn's Mac: studio" });
  // An ordinary message that merely mentions a transfer is not one.
  expect(parseDeviceTransferPrompt("Device Transfer from my Mac was slow today")).toBeNull();
  expect(parseDeviceTransferPrompt("Please continue the attached thread")).toBeNull();
});

it("carries uncommitted work only from a checkout that is on the thread's branch and can push", () => {
  expect(transferCarriesUncommitted("push", true)).toBe(true);
  expect(transferCarriesUncommitted("current", true)).toBe(true);
  // Nothing to carry, nowhere to push it, or a checkout that is not the thread's: leave it alone.
  expect(transferCarriesUncommitted("current", false)).toBe(false);
  expect(transferCarriesUncommitted("no-remote", true)).toBe(false);
  expect(transferCarriesUncommitted("unknown", true)).toBe(false);
});

it("tells the next machine when uncommitted work came across as an unreviewed commit", () => {
  const prompt = deviceTransferPrompt({
    sourceLabel: "Mac",
    title: "T",
    branch: "feature/device-transfer-wip",
    branchState: "carried",
    uncommitted: false,
    history: { kind: "full" },
  });
  expect(prompt).toContain("feature/device-transfer-wip");
  expect(prompt).toMatch(/uncommitted work .* committed .* new branch/i);
  expect(prompt).toMatch(/not been reviewed/i);
  expect(parseDeviceTransferPrompt(prompt)?.branch).toBe("feature/device-transfer-wip");
});

it("reads a transfer message whose names contain the message's own wording", () => {
  const input = {
    sourceLabel: 'Mac: continue the attached thread "old"',
    title: "Run it on this machine. Then stop",
    branch: null,
    branchState: "unknown" as const,
    uncommitted: false,
    history: { kind: "full" } as const,
  };
  expect(parseDeviceTransferPrompt(deviceTransferPrompt(input))).toEqual({
    sourceLabel: input.sourceLabel,
    title: input.title,
    branch: null,
  });
});

it("ignores a message whose quoted name is not valid JSON instead of failing", () => {
  expect(
    parseDeviceTransferPrompt(
      'Device Transfer from Mac: continue the attached thread "bad \\q escape" on this machine.',
    ),
  ).toBeNull();
});
