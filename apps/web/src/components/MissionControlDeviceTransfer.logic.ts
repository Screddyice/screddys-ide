import type { ModelSelection } from "@t3tools/contracts";

import type { ServerClientSessionRecord } from "~/environments/primary";

import { describeClientAccess } from "./settings/ConnectionsSettings.logic";

/** A signed-in phone, tablet or other computer you can hand a thread to. */
export interface HandoffDevice {
  readonly sessionId: ServerClientSessionRecord["sessionId"];
  readonly label: string;
  readonly access: string;
  readonly canContinue: boolean;
  readonly fullAccess: boolean;
  readonly connected: boolean;
}

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

/** Sessions that are a real device, leaving out this app, this Mac and agent tools. */
export function handoffDevices(
  sessions: ReadonlyArray<ServerClientSessionRecord>,
): readonly HandoffDevice[] {
  return sessions
    .filter(({ current, subject, client }) => {
      if (current || client.deviceType === "bot" || subject === "desktop-bootstrap") return false;
      const handheld = client.deviceType === "mobile" || client.deviceType === "tablet";
      return handheld || !client.ipAddress || !LOOPBACK.has(client.ipAddress);
    })
    .map(({ sessionId, client, scopes, connected }) => {
      const access = describeClientAccess(scopes);
      return {
        sessionId,
        label: client.label ?? client.os ?? "Device",
        access,
        canContinue:
          scopes.includes("orchestration:read") && scopes.includes("orchestration:operate"),
        fullAccess: access === "Full access",
        connected,
      };
    });
}

export type DeviceTransferState = "ready" | "partial" | "off";

/** Ready means a thread can move to another device and keep going on a cloud model when usage runs out. */
export function deviceTransferReadiness(input: {
  readonly devices: readonly HandoffDevice[];
  readonly machines: readonly string[];
  readonly fallback: ModelSelection | null;
}): { readonly state: DeviceTransferState; readonly note: string } {
  const pickUp = [
    ...input.devices.filter(({ canContinue }) => canContinue).map(({ label }) => label),
    ...input.machines,
  ];
  const where = pickUp.length
    ? `${pickUp.join(", ")} can pick up your threads.`
    : "No other device can pick up your threads yet. Pair one first.";
  const cloud = input.fallback
    ? `When a chat runs out of usage it keeps going on ${input.fallback.model}.`
    : "No fallback model: a chat that runs out of usage waits for the reset.";
  const state =
    pickUp.length && input.fallback ? "ready" : pickUp.length || input.fallback ? "partial" : "off";
  return { state, note: `${where} ${cloud}` };
}
