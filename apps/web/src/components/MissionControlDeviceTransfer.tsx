import {
  AuthAccessReadScope,
  AuthAccessWriteScope,
  type AuthClientSession,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useNavigate } from "@tanstack/react-router";

import { cn } from "~/lib/utils";
import { authEnvironment } from "~/state/auth";
import { useEnvironments, usePrimaryEnvironment } from "~/state/environments";
import { useEnvironmentQuery } from "~/state/query";
import { useEnvironmentScope } from "~/state/session";
import { usePrimarySettings } from "~/hooks/useSettings";
import { useAtomCommand } from "~/state/use-atom-command";

import {
  deviceTransferReadiness,
  type DeviceTransferState,
  handoffDevices,
} from "./MissionControlDeviceTransfer.logic";
import { requestPairMachine } from "./settings/pairMachineRequest";
import { toDesktopClientSessionRecord } from "./settings/ConnectionsSettings.logic";
import { Button } from "./ui/button";
import { stackedThreadToast, toastManager } from "./ui/toast";

const stateLabel = {
  ready: "Ready",
  partial: "Partly ready",
  off: "Not set up",
} satisfies Record<DeviceTransferState, string>;

const stateDot = {
  ready: "bg-success",
  partial: "bg-warning",
  off: "bg-muted-foreground/40",
} satisfies Record<DeviceTransferState, string>;

/** The Context view's Device Transfer row: the devices that can pick up a thread, and the cloud fallback. */
export function MissionControlDeviceTransfer() {
  const navigate = useNavigate();
  const primary = usePrimaryEnvironment();
  const environmentId = primary?.environmentId ?? null;
  const { environments } = useEnvironments();
  const canRead = useEnvironmentScope(environmentId, AuthAccessReadScope);
  const canWrite = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const access = useEnvironmentQuery(
    canRead && environmentId !== null
      ? authEnvironment.accessChanges({ environmentId, input: null })
      : null,
  );
  const grant = useAtomCommand(authEnvironment.grantClientFullAccess, { reportFailure: false });
  const fallback = usePrimarySettings((settings) => settings.fallbackModelSelection);

  const event = access.data;
  const devices =
    event?.type === "snapshot"
      ? handoffDevices(
          event.payload.clientSessions.map((session: AuthClientSession) =>
            toDesktopClientSessionRecord(session),
          ),
        )
      : [];
  const machines = environments
    .filter((environment) => environment.environmentId !== environmentId)
    .map(({ label }) => label);
  const { state, note } = deviceTransferReadiness({ devices, machines, fallback });

  const giveFullAccess = async (sessionId: (typeof devices)[number]["sessionId"]) => {
    if (environmentId === null) return;
    const result = await grant({ environmentId, input: { sessionId } });
    if (result._tag === "Success") {
      toastManager.add({
        type: "success",
        title: result.value.granted ? "Full access given" : "That device is no longer signed in",
      });
    } else if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: "Could not give full access",
          description: error instanceof Error ? error.message : "The request failed.",
        }),
      );
    }
  };

  return (
    <li
      aria-label="Device Transfer"
      className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 text-sm"
    >
      <span className="font-medium">Device Transfer</span>
      <span className="min-w-0 truncate text-xs text-muted-foreground">
        {devices.length + machines.length === 1
          ? "1 device"
          : `${devices.length + machines.length} devices`}
      </span>
      <span className="ml-auto flex items-center gap-1.5 text-xs">
        <span aria-hidden="true" className={cn("size-2 rounded-full", stateDot[state])} />
        {stateLabel[state]}
      </span>
      <Button
        size="sm"
        variant="outline"
        onClick={() => {
          requestPairMachine();
          void navigate({ to: "/settings/connections" });
        }}
      >
        Pair a device
      </Button>
      <p className="w-full text-xs text-muted-foreground">{note}</p>
      {devices.length ? (
        <ul className="w-full space-y-1 pt-1">
          {devices.map((device) => (
            <li key={device.sessionId} className="flex flex-wrap items-center gap-x-2 text-xs">
              <span
                aria-hidden="true"
                className={cn(
                  "size-1.5 rounded-full",
                  device.connected ? "bg-success" : "bg-muted-foreground/40",
                )}
              />
              <span className="font-medium">{device.label}</span>
              <span className="text-muted-foreground">
                {device.access} · {device.connected ? "connected" : "not connected now"}
              </span>
              {canWrite && !device.fullAccess ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="ml-auto"
                  onClick={() => void giveFullAccess(device.sessionId)}
                >
                  Give full access
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      {fallback ? null : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => void navigate({ to: "/settings/threads" })}
        >
          Set a fallback model
        </Button>
      )}
    </li>
  );
}
