import type { EnvironmentId } from "@t3tools/contracts";
import type { RelayClientEnvironmentRecord } from "@t3tools/contracts/relay";

export async function connectPersonalHosts(input: {
  readonly pair: { readonly mac?: EnvironmentId; readonly src?: EnvironmentId } | undefined;
  readonly accountHash: string;
  readonly expectedHash: string;
  readonly available: ReadonlyArray<RelayClientEnvironmentRecord>;
  readonly current: () => boolean;
  readonly saved: (id: EnvironmentId) => boolean;
  readonly register: (host: RelayClientEnvironmentRecord) => Promise<boolean>;
}) {
  const { pair, accountHash, expectedHash } = input;
  if (
    !pair?.mac ||
    !pair.src ||
    pair.mac === pair.src ||
    !/^[0-9a-f]{64}$/.test(expectedHash) ||
    accountHash !== expectedHash
  )
    return;
  // Only the signed-in account's managed routes qualify. Offline hosts can be
  // saved too, so a Mac asleep at first sign-in can reconnect on its own.
  for (const id of [pair.mac, pair.src]) {
    if (!input.current()) return;
    if (input.saved(id)) continue;
    const host = input.available.find((entry) => entry.environmentId === id);
    if (host?.endpoint.providerKind !== "cloudflare_tunnel") continue;
    await input.register(host);
  }
}
