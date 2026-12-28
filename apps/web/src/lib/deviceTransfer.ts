import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

import type { TransferHistory } from "./deviceTransferHistory";

/** Another machine that already holds the thread's project. */
export interface DeviceTransferTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly label: string;
}

interface ProjectOnMachine {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

/** The machines a thread can continue on: every other one with the same project, by name. */
export function deviceTransferTargets(
  source: ProjectOnMachine,
  sameProject: ReadonlyArray<ProjectOnMachine>,
  labelById: ReadonlyMap<EnvironmentId, string>,
): DeviceTransferTarget[] {
  const targets = new Map<EnvironmentId, DeviceTransferTarget>();
  for (const member of sameProject) {
    if (member.environmentId === source.environmentId || targets.has(member.environmentId))
      continue;
    targets.set(member.environmentId, {
      environmentId: member.environmentId,
      projectId: member.projectId,
      label: labelById.get(member.environmentId) ?? member.environmentId,
    });
  }
  return [...targets.values()].toSorted((a, b) => a.label.localeCompare(b.label));
}

/**
 * Where a thread goes on its own when its machine is offline: a connected machine with the same
 * project, a server (the cloud) before another desktop; null when there is none.
 */
export function offlineTakeoverTarget(
  sourceEnvironmentId: EnvironmentId,
  candidates: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly label: string;
    readonly machine: string;
  }>,
  isConnected: (environmentId: EnvironmentId) => boolean,
): DeviceTransferTarget | null {
  const ready = candidates.flatMap((candidate) =>
    candidate.projectId !== null &&
    candidate.environmentId !== sourceEnvironmentId &&
    isConnected(candidate.environmentId)
      ? [{ ...candidate, projectId: candidate.projectId }]
      : [],
  );
  const pick =
    ready.find((candidate) => candidate.machine === "server") ??
    ready.toSorted((a, b) => a.label.localeCompare(b.label))[0];
  return pick
    ? { environmentId: pick.environmentId, projectId: pick.projectId, label: pick.label }
    : null;
}

/** A manual pick must never fall through to another connected machine. */
export function selectedTransferTarget(
  source: EnvironmentId,
  selected: EnvironmentId,
  candidates: Parameters<typeof offlineTakeoverTarget>[1],
  ready: (id: EnvironmentId) => boolean,
) {
  const matches = candidates.filter((candidate) => candidate.environmentId === selected);
  return matches.length === 1 ? offlineTakeoverTarget(source, matches, ready) : null;
}

export const DEVICE_TRANSFER_ACTION = "transfer";
export type DeviceTransferActionId = `${typeof DEVICE_TRANSFER_ACTION}:${string}`;

export function deviceTransferActionId(target: DeviceTransferTarget): DeviceTransferActionId {
  return `${DEVICE_TRANSFER_ACTION}:${target.environmentId}`;
}

export function pickDeviceTransferTarget(
  action: string,
  targets: ReadonlyArray<DeviceTransferTarget>,
): DeviceTransferTarget | null {
  return targets.find((target) => deviceTransferActionId(target) === action) ?? null;
}

/** A paired machine that does not have the thread's project yet. */
export interface DeviceTransferSetupTarget {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}

/** Every other paired machine that still needs the project before a thread can continue there. */
export function deviceTransferSetupTargets(
  source: ProjectOnMachine,
  sameProject: ReadonlyArray<ProjectOnMachine>,
  labelById: ReadonlyMap<EnvironmentId, string>,
): DeviceTransferSetupTarget[] {
  const hasProject = new Set(sameProject.map((member) => member.environmentId));
  return [...labelById]
    .filter(
      ([environmentId]) => environmentId !== source.environmentId && !hasProject.has(environmentId),
    )
    .map(([environmentId, label]) => ({ environmentId, label }))
    .toSorted((a, b) => a.label.localeCompare(b.label));
}

export const DEVICE_TRANSFER_PAIR_ACTION = "transfer-pair";
export type DeviceTransferSetupActionId = `transfer-setup:${string}`;

export function deviceTransferSetupActionId(
  target: DeviceTransferSetupTarget,
): DeviceTransferSetupActionId {
  return `transfer-setup:${target.environmentId}`;
}

export function pickDeviceTransferSetupTarget(
  action: string,
  targets: ReadonlyArray<DeviceTransferSetupTarget>,
): DeviceTransferSetupTarget | null {
  return targets.find((target) => deviceTransferSetupActionId(target) === action) ?? null;
}

/** What happened to the source branch just before the transfer. */
export type TransferBranchState =
  | "carried"
  | "pushed"
  | "current"
  | "push-failed"
  | "no-remote"
  | "unknown";

/** Uncommitted work is committed and pushed only where the thread's own branch can be pushed. */
export function transferCarriesUncommitted(
  check: ReturnType<typeof transferBranchCheck>,
  uncommitted: boolean,
): boolean {
  return uncommitted && (check === "push" || check === "current");
}

export const TRANSFER_COMMIT_MESSAGE = "Device Transfer: work in progress";

/**
 * What to do about the thread's branch before a transfer. A checkout that has moved to another
 * branch, or is detached, says nothing about the thread's branch, so it is never pushed or vouched for.
 */
export function transferBranchCheck(
  branch: string | null,
  status: {
    readonly isRepo: boolean;
    readonly hasPrimaryRemote: boolean;
    readonly refName: string | null;
    readonly hasUpstream: boolean;
    readonly aheadCount: number;
  },
): "push" | "current" | "no-remote" | "unknown" {
  if (!status.isRepo || branch === null || status.refName !== branch) return "unknown";
  if (!status.hasPrimaryRemote) return "no-remote";
  return !status.hasUpstream || status.aheadCount > 0 ? "push" : "current";
}

const BRANCH_NOTES: Record<TransferBranchState, string> = {
  carried:
    "The first machine's uncommitted work was committed to this new branch as a work-in-progress commit and pushed just now, so fetch it. That commit has not been reviewed.",
  pushed: "Its commits were pushed just now, so fetch before you compare.",
  current: "Its commits were already pushed.",
  "push-failed":
    "Its latest commits could not be pushed, so this checkout may be behind; say so if it is.",
  "no-remote":
    "The first machine's checkout has no remote, so its commits are not here unless this checkout got them another way.",
  unknown: "Whether its commits are pushed could not be checked, so this checkout may be behind.",
};

const OPENING_START = "Device Transfer from ";
const OPENING_MIDDLE = ": continue the attached thread ";
const OPENING_END = " on this machine.";
const BRANCH_START = "It was working on the branch ";

/** The quote scan is looser than JSON (it allows any escape), so parsing can still fail. */
function parseJsonString(quoted: string): string | null {
  try {
    const value: unknown = JSON.parse(quoted);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/**
 * Reads back the opening of a transfer message, so the thread it starts can show the completed
 * card. Built from the same pieces as the prompt, so the two cannot drift apart.
 */
export function parseDeviceTransferPrompt(
  text: string,
): { readonly sourceLabel: string; readonly title: string; readonly branch: string | null } | null {
  if (!text.startsWith(OPENING_START)) return null;
  // Names can contain the message's own wording, so take the first place where a whole JSON
  // string sits between the middle and the ending.
  let from = OPENING_START.length;
  for (;;) {
    const middle = text.indexOf(`${OPENING_MIDDLE}"`, from);
    if (middle < 0) return null;
    const quoted = /^"(?:[^"\\]|\\.)*"/.exec(text.slice(middle + OPENING_MIDDLE.length))?.[0];
    const rest = quoted ? text.slice(middle + OPENING_MIDDLE.length + quoted.length) : "";
    const title = quoted && rest.startsWith(OPENING_END) ? parseJsonString(quoted) : null;
    if (title !== null) {
      const branchAt = rest.indexOf(BRANCH_START);
      return {
        sourceLabel: text.slice(OPENING_START.length, middle),
        title,
        branch:
          branchAt < 0 ? null : (rest.slice(branchAt + BRANCH_START.length).split(". ")[0] ?? null),
      };
    }
    from = middle + 1;
  }
}

/** The first message of the continued thread; the source thread rides along as an attachment. */
const HISTORY_NOTES: Record<TransferHistory["kind"], string> = {
  full: "Its history is attached as a file; read it first, even if the linked thread will not open here.",
  local:
    "The first machine could not be reached, so the attached file is the last copy of its history this device saw and may miss its latest steps; read it first.",
  none: "No history could be attached: the first machine could not be reached and this device has no copy. Ask me what was happening before changing anything.",
};

export function deviceTransferPrompt(input: {
  readonly sourceLabel: string;
  readonly title: string;
  readonly branch: string | null;
  readonly branchState: TransferBranchState;
  readonly uncommitted: boolean;
  readonly history: TransferHistory;
}): string {
  return [
    `${OPENING_START}${input.sourceLabel}${OPENING_MIDDLE}${JSON.stringify(input.title)}${OPENING_END}`,
    HISTORY_NOTES[input.history.kind],
    ...(input.history.kind === "local" && input.history.omitted > 0
      ? [`Its oldest ${input.history.omitted} items were left out to fit.`]
      : []),
    ...(input.branch
      ? [
          `${BRANCH_START}${input.branch}. ${BRANCH_NOTES[input.branchState]}`,
          "Check that this checkout is on that branch and has its latest commits before changing anything, and say so if it does not.",
        ]
      : [
          "Check that this checkout matches what the history describes before changing anything, and say so if it does not.",
        ]),
    ...(input.uncommitted
      ? [
          "The first machine also has uncommitted changes. They are not on the branch and not here; ask me before redoing or relying on them.",
        ]
      : []),
    "Then carry on from where it stopped.",
  ].join(" ");
}
