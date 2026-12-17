import { useAtomValue } from "@effect/atom-react";
import {
  RelayConnectionRegistration,
  RelayConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import {
  runAtomCommand,
  settlePromise,
  reportAtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { AsyncResult } from "effect/reactivity";
import * as Crypto from "expo-crypto";
import { useEffect } from "react";
import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { personalAccountHash, selectedHandoffPair } from "../../state/screddy-handoff-pair";
import { useManagedRelayEnvironments } from "./managedRelayState";
import { connectPersonalHosts } from "./personalConnect";

export function PersonalConnectSetup() {
  const session = useAtomValue(managedRelaySessionAtom);
  const { data, accountId, isPending, error } = useManagedRelayEnvironments();
  const ready = useAtomValue(environmentCatalog.catalogValueAtom).isReady;
  const preferences = useAtomValue(mobilePreferencesAtom);
  const defaultsEnabled =
    AsyncResult.isSuccess(preferences) && preferences.value.handoffPair === undefined;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register previously unsaved targets from the authenticated relay list after catalog hydration
  useEffect(() => {
    const expectedHash = personalAccountHash;
    if (
      !ready ||
      !defaultsEnabled ||
      !session ||
      session.accountId !== accountId ||
      !expectedHash ||
      !data ||
      error ||
      isPending
    )
      return;
    let disposed = false;
    const current = () => {
      const latest = appAtomRegistry.get(mobilePreferencesAtom);
      return (
        !disposed &&
        session === appAtomRegistry.get(managedRelaySessionAtom) &&
        AsyncResult.isSuccess(latest) &&
        latest.value.handoffPair === undefined
      );
    };
    void settlePromise(async () => {
      const accountHash = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        accountId,
      );
      await connectPersonalHosts({
        pair: selectedHandoffPair({}),
        accountHash,
        expectedHash,
        available: data,
        current,
        saved: (id) => appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries.has(id),
        register: async ({ environmentId, label }) => {
          const result = await runAtomCommand(
            appAtomRegistry,
            environmentCatalog.register,
            new RelayConnectionRegistration({
              target: new RelayConnectionTarget({ environmentId, label }),
            }),
            { label: "Screddy personal host setup" },
          );
          return AsyncResult.isSuccess(result) && result.value;
        },
      });
    }).then((result) => reportAtomCommandResult(result, { label: "Screddy personal setup" }));
    return () => {
      disposed = true;
    };
  }, [session, accountId, ready, defaultsEnabled, data, isPending, error]);
  return null;
}
