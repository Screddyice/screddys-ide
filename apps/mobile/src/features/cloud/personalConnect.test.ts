import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { connectPersonalHosts } from "./personalConnect";

const mac = EnvironmentId.make("mac");
const src = EnvironmentId.make("src");
const record = (id: string) => ({
  environmentId: EnvironmentId.make(id),
  label: "Mac",
  linkedAt: "2026-12-14",
  endpoint: {
    providerKind: "cloudflare_tunnel" as const,
    httpBaseUrl: "https://example.com",
    wsBaseUrl: "wss://example.com",
  },
});
function setup() {
  return {
    pair: { mac, src },
    accountHash: "a".repeat(64),
    expectedHash: "a".repeat(64),
    available: [record("unrelated"), record(src), record(mac)],
    current: vi.fn(() => true),
    saved: vi.fn((_id: string) => false),
    register: vi.fn(async (_host: RelayClientEnvironmentRecord) => true),
  };
}
it("adds the two personal machines by ID on the matching account only", async () => {
  const options = setup();
  await connectPersonalHosts(options);
  expect(options.register.mock.calls.map(([h]) => h.environmentId)).toEqual([mac, src]);
  for (const change of [
    { accountHash: "b".repeat(64) },
    { pair: undefined },
    { pair: { mac } },
    { pair: { mac, src: mac } },
    { current: () => false },
    { available: [record("other")] },
  ]) {
    const input = { ...setup(), ...change };
    await connectPersonalHosts(input);
    expect(input.register).not.toHaveBeenCalled();
  }
});
it("keeps existing or disabled routes and ignores non-tunnel endpoints", async () => {
  const input = setup();
  input.saved.mockImplementation((id) => id === mac);
  await connectPersonalHosts(input);
  expect(input.register).toHaveBeenCalledExactlyOnceWith(record(src));
  input.register.mockClear();
  await connectPersonalHosts({
    ...input,
    available: [{ ...record(src), endpoint: { ...record(src).endpoint, providerKind: "manual" } }],
  });
  expect(input.register).not.toHaveBeenCalled();
});
it("rechecks sign-out and still tries SRC if the Mac cannot register", async () => {
  const input = setup();
  input.current.mockReturnValueOnce(true).mockReturnValue(false);
  await connectPersonalHosts(input);
  expect(input.register).toHaveBeenCalledExactlyOnceWith(record(mac));
  const retry = setup();
  retry.register.mockResolvedValueOnce(false);
  await connectPersonalHosts(retry);
  expect(retry.register).toHaveBeenCalledTimes(2);
});
