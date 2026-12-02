import type { EnvironmentId, ProjectId } from "@t3tools/contracts";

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

/** The first message of the continued thread; the source thread rides along as an attachment. */
export function deviceTransferPrompt(input: {
  readonly sourceLabel: string;
  readonly title: string;
  readonly branch: string | null;
}): string {
  return [
    `Device Transfer from ${input.sourceLabel}: continue the attached thread ${JSON.stringify(input.title)} on this machine.`,
    "Read the attached history first.",
    input.branch
      ? `It was working on the branch ${input.branch}. Check that this checkout is on that branch and has its latest commits before changing anything, and say so if it does not.`
      : "Check that this checkout matches what the history describes before changing anything, and say so if it does not.",
    "Then carry on from where it stopped.",
  ].join(" ");
}
