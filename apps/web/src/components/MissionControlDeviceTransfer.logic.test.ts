import { AUTH_SCOPE_OPTIONS } from "@t3tools/shared/authScopeOptions";
import { describe, expect, it } from "vite-plus/test";

import type { ServerClientSessionRecord } from "~/environments/primary";

import { deviceTransferReadiness, handoffDevices } from "./MissionControlDeviceTransfer.logic";

const chat = ["orchestration:read", "orchestration:operate"] as const;
const session = (
  id: string,
  overrides: Partial<ServerClientSessionRecord> & {
    client: ServerClientSessionRecord["client"];
  },
): ServerClientSessionRecord =>
  ({
    sessionId: id,
    subject: "one-time-token",
    scopes: chat,
    method: "bearer-access-token",
    issuedAt: "2026-12-06T00:00:00Z",
    expiresAt: "2027-01-06T00:00:00Z",
    lastConnectedAt: null,
    connected: false,
    current: false,
    ...overrides,
  }) as ServerClientSessionRecord;

describe("handoffDevices", () => {
  it("keeps phones and other computers, not this Mac or agent tools", () => {
    const devices = handoffDevices([
      session("phone", {
        client: { label: "iPhone", deviceType: "mobile", ipAddress: "192.168.1.135" },
      }),
      session("laptop", {
        client: { label: "MacBook Air", deviceType: "desktop", ipAddress: "100.64.0.2" },
        scopes: AUTH_SCOPE_OPTIONS.map(({ scope }) => scope),
      }),
      session("this-app", { current: true, client: { deviceType: "desktop" } }),
      session("bootstrap", {
        subject: "desktop-bootstrap",
        client: { deviceType: "desktop", ipAddress: "127.0.0.1" },
      }),
      session("same-mac", { client: { deviceType: "desktop", ipAddress: "127.0.0.1" } }),
      session("cli", { subject: "mcp-client", client: { deviceType: "bot" } }),
      session("reader", {
        scopes: ["orchestration:read"],
        client: { label: "iPad", deviceType: "tablet" },
      }),
    ]);
    expect(
      devices.map(({ label, access, canContinue, fullAccess }) => [
        label,
        access,
        canContinue,
        fullAccess,
      ]),
    ).toEqual([
      ["iPhone", "Chat only", true, false],
      ["MacBook Air", "Full access", true, true],
      ["iPad", `1 of ${AUTH_SCOPE_OPTIONS.length} permissions`, false, false],
    ]);
  });
});

describe("deviceTransferReadiness", () => {
  const phone = handoffDevices([
    session("phone", { client: { label: "iPhone", deviceType: "mobile" } }),
  ]);
  const fallback = { instanceId: "claudeAgent", model: "claude-sonnet-5-5" } as never;

  it("is ready with a device that can pick up threads and a cloud fallback", () => {
    expect(deviceTransferReadiness({ devices: phone, machines: [], fallback })).toEqual({
      state: "ready",
      note: "iPhone can pick up your threads. When a chat runs out of usage it keeps going on claude-sonnet-5-5.",
    });
  });

  it("names what is missing", () => {
    expect(deviceTransferReadiness({ devices: [], machines: ["Studio"], fallback: null })).toEqual({
      state: "partial",
      note: "Studio can pick up your threads. No fallback model: a chat that runs out of usage waits for the reset.",
    });
    expect(deviceTransferReadiness({ devices: [], machines: [], fallback: null }).state).toBe(
      "off",
    );
  });
});
