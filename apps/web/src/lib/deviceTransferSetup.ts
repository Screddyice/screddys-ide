import type { ScopedProjectRef } from "@t3tools/contracts";

import { openAddProjectToMachine } from "../components/AddProjectToMachineDialog";
import { requestPairMachine } from "../components/settings/pairMachineRequest";
import {
  DEVICE_TRANSFER_PAIR_ACTION,
  type DeviceTransferSetupTarget,
  pickDeviceTransferSetupTarget,
} from "./deviceTransfer";

/**
 * Runs the two menu rows that get a machine ready for a transfer: pairing one, and putting the
 * project on a paired one. Returns whether the action was one of them.
 */
export function runDeviceTransferSetupAction(input: {
  readonly action: string;
  readonly setupTargets: ReadonlyArray<DeviceTransferSetupTarget>;
  readonly projectRef: ScopedProjectRef;
  readonly openConnections: () => void;
}): boolean {
  if (input.action === DEVICE_TRANSFER_PAIR_ACTION) {
    requestPairMachine();
    input.openConnections();
    return true;
  }
  const target = pickDeviceTransferSetupTarget(input.action, input.setupTargets);
  if (!target) return false;
  openAddProjectToMachine({
    projectRef: input.projectRef,
    targetEnvironmentId: target.environmentId,
  });
  return true;
}
