import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type EnvironmentId,
} from "@t3tools/contracts";

import { toastManager } from "../components/ui/toast";
import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { readEnvironment } from "../state/environments";
import { environmentServerConfigsAtom } from "../state/server";
import { readEnvironmentScope } from "../state/session";

export function machineCanRunThreads(environmentId: EnvironmentId): boolean {
  return (
    readEnvironment(environmentId)?.connection.phase === "connected" &&
    readEnvironmentScope(environmentId, AuthOrchestrationReadScope) &&
    readEnvironmentScope(environmentId, AuthOrchestrationOperateScope) &&
    appAtomRegistry.get(environmentServerConfigsAtom).has(environmentId)
  );
}

/** Brings a machine that is waiting to retry back now, so a transfer need not wait for a reload. */
export async function ensureMachineCanRunThreads(
  environmentId: EnvironmentId,
  label: string,
): Promise<boolean> {
  if (machineCanRunThreads(environmentId)) return true;
  const progress =
    readEnvironment(environmentId)?.connection.phase === "connected"
      ? null
      : toastManager.add({ type: "loading", title: `Connecting to ${label}…`, timeout: 0 });
  const result = await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.reconnectForThread,
    environmentId,
    { reportFailure: false },
  );
  if (progress !== null) toastManager.close(progress);
  return result._tag === "Success" && result.value;
}

/** A check that could not run counts as reachable, so the send keeps its usual path. */
export async function machineAnswers(environmentId: EnvironmentId): Promise<boolean> {
  const result = await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.confirmReachable,
    environmentId,
    { reportFailure: false },
  );
  return result._tag !== "Success" || result.value;
}
