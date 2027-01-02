import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  chooseRoute,
  personalChatTarget,
  type Machine,
  linkThreads,
  type Route,
  type RoutingMode,
} from "@t3tools/client-runtime/state/device-routing";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId, ScopedThreadRef, ServerConfig } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useEffectEvent, useState } from "react";

import type { Preferences } from "../persistence/mobile-preferences";
import { environmentCatalog } from "../connection/catalog";
import { canHandOffThread } from "./screddy-handoff";
import { personalRouting, pairedMachines } from "./screddy-handoff-pair";
import { useAtomCommand } from "./use-atom-command";
import { useProjects, useServerConfigs, useThreadShells } from "./entities";
import type { MachineMove } from "./machine-move";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "./preferences";
import { useRemoteConnectionStatus } from "./use-remote-environment-registry";

export type MachineSwitch = NonNullable<Preferences["machineSwitch"]>;
export const machineName = (machine: Machine) => (machine === "mac" ? "Mac" : "Cloud");

export interface MachineSwitchControl {
  readonly mode: RoutingMode;
  readonly checkingMac?: boolean;
  readonly route: Route;
  readonly select: (mode: RoutingMode) => void;
}

const policyOf = (config: ServerConfig | undefined) =>
  config?.environment.capabilities.workBackup === true
    ? { owners: config.settings.crossMachineOwners, excluded: config.settings.crossMachineExcluded }
    : null;

export function useMachineSwitch() {
  const preferences = useAtomValue(mobilePreferencesAtom);
  const save = useAtomSet(updateMobilePreferencesAtom);
  return {
    isLoaded: AsyncResult.isSuccess(preferences),
    saved: AsyncResult.isSuccess(preferences) ? pairedMachines(preferences.value) : undefined,
    update: (change: (current: MachineSwitch) => Partial<MachineSwitch>) =>
      save({
        transform: (current) => ({
          machineSwitch: { ...pairedMachines(current), ...change(pairedMachines(current) ?? {}) },
        }),
      }),
  };
}

/** Keeps the two machines' lists on the phone, so they still apply while a machine is off. */
export function useRememberMachinePolicies() {
  const { saved, update } = useMachineSwitch();
  const configs = useServerConfigs();
  const seen = Object.fromEntries(
    [saved?.mac, saved?.cloud].flatMap((id) => {
      const policy = id === undefined ? null : policyOf(configs.get(id));
      return policy === null ? [] : [[id, policy]];
    }),
  );
  const next = JSON.stringify({ ...saved?.policies, ...seen });
  const changed = next !== JSON.stringify(saved?.policies ?? {});
  const store = useEffectEvent((policies: string) =>
    update(() => ({ policies: JSON.parse(policies) as MachineSwitch["policies"] })),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- copies settings a remote machine reports into this phone's storage
  useEffect(() => {
    if (changed) store(next);
  }, [changed, next]);
}

/** Which machine the next message goes to, and what it takes to get there. */
export function useThreadMachine(
  project: EnvironmentProject | null,
  thread: EnvironmentThreadShell | null,
): {
  readonly control: MachineSwitchControl | null;
  readonly move: MachineMove | null;
  readonly cloudFallback: () => MachineMove | null;
  readonly confirmMac: (mac: EnvironmentId) => Promise<boolean | null>;
  readonly pin: (destination: ScopedThreadRef) => void;
  readonly remember: (destination: ScopedThreadRef) => void;
  /** Tries the Mac at once; a phone that lost it can otherwise wait minutes to try again. */
  readonly lookForMac: () => void;
} {
  const { saved, update } = useMachineSwitch();
  const projects = useProjects();
  const threads = useThreadShells();
  const configs = useServerConfigs();
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const retry = useAtomCommand(environmentCatalog.retryNow, "environment retry");
  const confirmReachable = useAtomCommand(environmentCatalog.confirmReachable, {
    reportFailure: false,
  });
  const [checkingMac, setCheckingMac] = useState(false);
  const isThisThread = (ref: ScopedThreadRef) =>
    ref.environmentId === thread?.environmentId && ref.threadId === thread.id;
  const mode: RoutingMode = saved?.modes?.find(isThisThread)?.mode ?? "auto";
  const policyFor = (id: EnvironmentId) => policyOf(configs.get(id)) ?? saved?.policies?.[id];
  const routing = {
    pair: saved,
    mode,
    project,
    projects,
    thread,
    hosts: connectedEnvironments.map((host) => ({
      environmentId: host.environmentId,
      connectionState: host.connectionState,
      isEnabled: host.isEnabled,
      policy: policyFor(host.environmentId) ?? null,
    })),
  };
  const personal = personalRouting(saved?.mac, saved?.cloud);
  const canTransfer = thread && thread.runtime?.status !== "queued" && canHandOffThread(thread);
  const macHost = routing.hosts.find((host) => host.environmentId === saved?.mac);
  const preferred =
    mode !== "auto" || !thread || !macHost?.isEnabled
      ? mode
      : macHost.connectionState === "connected"
        ? "mac"
        : macHost.connectionState === "connecting"
          ? "auto"
          : "cloud";
  // Personal pairs only move text between explicitly mapped projects and accounts.
  const personalRoute = (wanted: RoutingMode): Route | null => {
    if (!canTransfer || !personal) return null;
    const target = personalChatTarget(personal, project, projects, connectedEnvironments, wanted);
    return target
      ? {
          kind: "move",
          machine: target.environmentId === saved?.mac ? "mac" : "cloud",
          target,
          note: "Recent conversation only. Files stay here.",
        }
      : null;
  };
  const mapped = personalRoute(preferred);
  // A missing or ambiguous mapping must never fall through to file takeover.
  const standard = chooseRoute(routing);
  const route: Route | null =
    mapped ??
    (personal && standard?.kind === "move"
      ? {
          kind: "blocked",
          machine: standard.machine,
          note: "Check the paired project before moving this conversation.",
        }
      : standard);
  const moveFor = (choice: Route | null, paired = false): MachineMove | null =>
    choice?.kind === "move"
      ? {
          target: choice.target,
          ...(paired && personal ? { conversationOnly: true, routing: personal } : {}),
          label: machineName(choice.machine),
          config: configs.get(choice.target.environmentId) ?? null,
          excluded: connectedEnvironments.flatMap(
            (host) => policyFor(host.environmentId)?.excluded ?? [],
          ),
          links: saved?.links ?? [],
          threads,
        }
      : null;
  const saveMode = (ref: ScopedThreadRef, next: RoutingMode, current: MachineSwitch) => {
    const others = (current.modes ?? []).filter(
      (entry) => entry.environmentId !== ref.environmentId || entry.threadId !== ref.threadId,
    );
    return next === "auto" ? others : [{ ...ref, mode: next }, ...others].slice(0, 100);
  };
  return {
    control:
      route === null || thread === null
        ? null
        : {
            mode,
            checkingMac,
            route,
            select: (next) =>
              update((current) => ({
                modes: saveMode(
                  { environmentId: thread.environmentId, threadId: thread.id },
                  next,
                  current,
                ),
              })),
          },
    move: moveFor(route, mapped !== null),
    // Ask the same router about Cloud so a silent socket cannot bypass project or privacy rules.
    cloudFallback: () =>
      mode === "auto" && thread && thread.environmentId === saved?.mac
        ? personal
          ? moveFor(personalRoute("cloud"), true)
          : moveFor(chooseRoute({ ...routing, mode: "cloud" }))
        : null,
    confirmMac: async (mac) => {
      setCheckingMac(true);
      const result = await confirmReachable(mac).finally(() => setCheckingMac(false));
      return result._tag === "Success" ? result.value : null;
    },
    lookForMac: () => {
      const mac = connectedEnvironments.find((host) => host.environmentId === saved?.mac);
      const usesCloud = saved?.cloud !== undefined && project?.environmentId === saved.cloud;
      if (!usesCloud || mode === "cloud" || !mac?.isEnabled) return;
      if (mac.connectionState !== "connected") void retry(mac.environmentId);
    },
    pin: (destination) => {
      if (!saved?.mac || !saved.cloud || saved.mac === saved.cloud) return;
      const chosen =
        destination.environmentId === saved.mac
          ? "mac"
          : destination.environmentId === saved.cloud
            ? "cloud"
            : null;
      if (chosen) update((current) => ({ modes: saveMode(destination, chosen, current) }));
    },
    remember: (destination) => {
      if (thread === null) return;
      update((current) => ({
        links: linkThreads(thread, destination, current.links),
        modes: saveMode(destination, mode, current),
      }));
    },
  };
}
