import { RegistryContext } from "@effect/atom-react";
import { type RelayConnectionRegistration } from "@t3tools/client-runtime/connection";
import { setManagedRelaySession } from "@t3tools/client-runtime/relay";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vite-plus/test";
import { PersonalConnectSetup } from "./PersonalConnectSetup";

const setup = vi.hoisted(() => ({
  registry: vi.fn(),
  commands:
    vi.fn<
      (
        _registry: unknown,
        _command: RelayConnectionRegistration,
      ) => Promise<AsyncResult.AsyncResult<boolean>>
    >(),
  listing: vi.fn(),
  digest: vi.fn(),
}));
vi.mock("expo-constants", () => ({
  default: {
    expoConfig: {
      extra: {
        screddyAccountHash: "e".repeat(64),
        screddyHandoff: { mac: "mac", src: "src" },
      },
    },
  },
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digestStringAsync: setup.digest,
}));
vi.mock("./managedRelayState", () => ({ useManagedRelayEnvironments: setup.listing }));
vi.mock("../../state/atom-registry", () => ({
  appAtomRegistry: { get: (atom: Atom.Atom<unknown>) => setup.registry().get(atom) },
}));
vi.mock("../../state/preferences", () => ({
  mobilePreferencesAtom: Atom.make(AsyncResult.success({})),
}));
vi.mock("../../connection/catalog", () => ({
  environmentCatalog: {
    catalogValueAtom: Atom.make({ isReady: true, entries: new Map() }),
    register: { label: "test register", run: setup.commands },
  },
}));

it("registers each pinned host once from the matching live account and ignores a stale account", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const registry = AtomRegistry.make();
  setup.registry.mockReturnValue(registry);
  setup.commands.mockResolvedValue(AsyncResult.success(true));
  setup.digest.mockResolvedValue("e".repeat(64));
  const data = ["other", "src", "mac"].map((environmentId) => ({
    environmentId,
    label: environmentId,
    endpoint: { providerKind: "cloudflare_tunnel" },
  }));
  setup.listing.mockReturnValue({ accountId: "personal", data, isPending: false, error: null });
  const root = createRoot(document.createElement("div"));
  try {
    const render = () =>
      root.render(
        <RegistryContext.Provider value={registry}>
          <PersonalConnectSetup />
        </RegistryContext.Provider>,
      );
    await act(async () => render());
    expect(setup.commands).not.toHaveBeenCalled();
    await act(async () =>
      setManagedRelaySession(registry, { accountId: "other", readClerkToken: async () => null }),
    );
    expect(setup.commands).not.toHaveBeenCalled();
    await act(async () =>
      setManagedRelaySession(registry, { accountId: "personal", readClerkToken: async () => null }),
    );
    await act(async () => render());
    expect(setup.digest).toHaveBeenCalledExactlyOnceWith("SHA-256", "personal");
    expect(setup.commands.mock.calls.map(([, command]) => command.target.environmentId)).toEqual([
      "mac",
      "src",
    ]);
  } finally {
    act(() => root.unmount());
    registry.dispose();
    vi.unstubAllGlobals();
  }
});
