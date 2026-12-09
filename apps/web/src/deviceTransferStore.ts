import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

/** Where a thread was continued by a Device Transfer. */
export interface ThreadTransfer {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly label: string;
  /** Set once the destination has been seen as a real thread; it can be unreachable later. */
  readonly sent?: true;
}

/** Newest first. Earlier destinations stay, because a newer one may be a draft that is never sent. */
type Transfers = Readonly<Record<string, ReadonlyArray<ThreadTransfer>>>;

const MAX_TRANSFERS = 200;
const MAX_DESTINATIONS = 3;

/**
 * Re-adding moves a thread to the newest end; the oldest threads fall off past the cap. Within a
 * thread, destinations that never became a thread are dropped before one that did.
 */
export function rememberTransfer(
  transfers: Transfers,
  sourceThreadKey: string,
  transfer: ThreadTransfer,
  wasSent: (destination: ThreadTransfer) => boolean = () => false,
): Transfers {
  const kept = [
    transfer,
    ...(transfers[sourceThreadKey] ?? [])
      .filter(
        (entry) =>
          entry.threadId !== transfer.threadId || entry.environmentId !== transfer.environmentId,
      )
      .map((entry): ThreadTransfer =>
        entry.sent || !wasSent(entry) ? entry : { ...entry, sent: true },
      ),
  ];
  while (kept.length > MAX_DESTINATIONS) {
    const oldestUnsent = kept.findLastIndex((entry, index) => index > 0 && !entry.sent);
    kept.splice(oldestUnsent > 0 ? oldestUnsent : kept.length - 1, 1);
  }
  const entries = Object.entries(forgetTransfer(transfers, sourceThreadKey));
  entries.push([sourceThreadKey, kept]);
  return Object.fromEntries(entries.slice(-MAX_TRANSFERS));
}

export function forgetTransfer(transfers: Transfers, sourceThreadKey: string): Transfers {
  return Object.fromEntries(Object.entries(transfers).filter(([key]) => key !== sourceThreadKey));
}

/** Records that a destination exists as a thread. Returns the same object when nothing changes. */
export function markTransferSent(
  transfers: Transfers,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): Transfers {
  const matches = (entry: ThreadTransfer) =>
    !entry.sent && entry.environmentId === environmentId && entry.threadId === threadId;
  if (!Object.values(transfers).some((destinations) => destinations.some(matches)))
    return transfers;
  return Object.fromEntries(
    Object.entries(transfers).map(([key, destinations]) => [
      key,
      destinations.map((entry): ThreadTransfer =>
        matches(entry) ? { ...entry, sent: true } : entry,
      ),
    ]),
  );
}

/** A destination that can be looked up right now but is not yet saved as sent. */
export function unconfirmedSeenDestination(
  destinations: ReadonlyArray<ThreadTransfer>,
  exists: (destination: ThreadTransfer) => boolean,
): ThreadTransfer | undefined {
  return destinations.find((destination) => !destination.sent && exists(destination));
}

/** The newest destination that became a real thread; an unsent draft never counts. */
export function transferDestination(
  destinations: ReadonlyArray<ThreadTransfer>,
  exists: (destination: ThreadTransfer) => boolean,
): ThreadTransfer | undefined {
  return destinations.find((destination) => destination.sent || exists(destination));
}

function parseTransfer(value: unknown): ThreadTransfer[] {
  if (typeof value !== "object" || value === null) return [];
  const { environmentId, threadId, label, sent } = value as Record<string, unknown>;
  return typeof environmentId === "string" &&
    typeof threadId === "string" &&
    typeof label === "string"
    ? [
        {
          environmentId: EnvironmentId.make(environmentId),
          threadId: ThreadId.make(threadId),
          label,
          ...(sent === true ? { sent: true as const } : {}),
        },
      ]
    : [];
}

export function parseTransfers(raw: unknown): Transfers {
  if (typeof raw !== "object" || raw === null) return {};
  return Object.fromEntries(
    Object.entries(raw).flatMap(([key, value]): Array<[string, ThreadTransfer[]]> => {
      const destinations = (Array.isArray(value) ? value : [value]).flatMap(parseTransfer);
      return destinations.length > 0 ? [[key, destinations.slice(0, MAX_DESTINATIONS)]] : [];
    }),
  );
}

/**
 * Saved on this device only: the first machine's server is not told, so another device looking
 * at the same thread does not see that it moved.
 */
export const useDeviceTransferStore = create<{
  transfers: Transfers;
  remember: (
    sourceThreadKey: string,
    transfer: ThreadTransfer,
    wasSent?: (destination: ThreadTransfer) => boolean,
  ) => void;
  markSent: (environmentId: EnvironmentId, threadId: ThreadId) => void;
  forget: (sourceThreadKey: string) => void;
  /** Drafts an automatic takeover opened, to send as soon as they can; never persisted. */
  autoSendDraftIds: ReadonlySet<string>;
  queueAutoSend: (draftId: string) => void;
  /** True once per queued draft; the caller then sends it. */
  takeAutoSend: (draftId: string) => boolean;
}>()(
  persist(
    (set) => ({
      transfers: {},
      remember: (sourceThreadKey, transfer, wasSent) =>
        set((state) => ({
          transfers: rememberTransfer(state.transfers, sourceThreadKey, transfer, wasSent),
        })),
      markSent: (environmentId, threadId) =>
        set((state) => {
          const transfers = markTransferSent(state.transfers, environmentId, threadId);
          return transfers === state.transfers ? state : { transfers };
        }),
      forget: (sourceThreadKey) =>
        set((state) => ({ transfers: forgetTransfer(state.transfers, sourceThreadKey) })),
      autoSendDraftIds: new Set(),
      queueAutoSend: (draftId) =>
        set((state) => ({ autoSendDraftIds: new Set(state.autoSendDraftIds).add(draftId) })),
      takeAutoSend: (draftId) => {
        if (!useDeviceTransferStore.getState().autoSendDraftIds.has(draftId)) return false;
        set((state) => {
          const autoSendDraftIds = new Set(state.autoSendDraftIds);
          autoSendDraftIds.delete(draftId);
          return { autoSendDraftIds };
        });
        return true;
      },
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
