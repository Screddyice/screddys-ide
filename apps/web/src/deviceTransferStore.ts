import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

/** Where a thread was continued by a Device Transfer. */
export interface ThreadTransfer {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
}

type Transfers = Readonly<Record<string, ThreadTransfer>>;

const MAX_TRANSFERS = 200;

/** Re-adding moves a thread to the newest end; the oldest entries fall off past the cap. */
export function rememberTransfer(
  transfers: Transfers,
  sourceThreadKey: string,
  transfer: ThreadTransfer,
): Transfers {
  const entries = Object.entries(forgetTransfer(transfers, sourceThreadKey));
  entries.push([sourceThreadKey, transfer]);
  return Object.fromEntries(entries.slice(-MAX_TRANSFERS));
}

export function forgetTransfer(transfers: Transfers, sourceThreadKey: string): Transfers {
  return Object.fromEntries(Object.entries(transfers).filter(([key]) => key !== sourceThreadKey));
}

export function parseTransfers(raw: unknown): Transfers {
  if (typeof raw !== "object" || raw === null) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]): Array<[string, ThreadTransfer]> => {
      if (typeof value !== "object" || value === null) return [];
      const { environmentId, threadId, label } = value as Record<string, unknown>;
      return typeof environmentId === "string" &&
        typeof threadId === "string" &&
        typeof label === "string"
        ? [
            [
              key,
              {
                environmentId: EnvironmentId.make(environmentId),
                threadId: ThreadId.make(threadId),
                label,
              },
            ],
          ]
        : [];
    }),
  );
}

/**
 * Saved on this device only: the first machine's server is not told, so another device looking
 * at the same thread does not see that it moved.
 */
export const useDeviceTransferStore = create<{
  transfers: Transfers;
  remember: (sourceThreadKey: string, transfer: ThreadTransfer) => void;
  forget: (sourceThreadKey: string) => void;
}>()(
  persist(
    (set) => ({
      transfers: {},
      remember: (sourceThreadKey, transfer) =>
        set((state) => ({
          transfers: rememberTransfer(state.transfers, sourceThreadKey, transfer),
        })),
      forget: (sourceThreadKey) =>
        set((state) => ({ transfers: forgetTransfer(state.transfers, sourceThreadKey) })),
    }),
    {
      name: "screddy:device-transfers:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      version: 1,
      partialize: (state) => ({ transfers: state.transfers }),
      merge: (persisted, current) => ({
        ...current,
        transfers: parseTransfers((persisted as { transfers?: unknown } | null)?.transfers),
      }),
    },
  ),
);
