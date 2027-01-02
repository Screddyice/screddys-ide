import { useAtomSet, useAtomValue } from "@effect/atom-react";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  type ModelSelection,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { AsyncResult } from "effect/reactivity";

import {
  handoffModel,
  isModelSelectionUnavailable,
  resolveSelectableModelSelection,
} from "../lib/modelOptions";
import { useProjects, useServerConfigs, useThreadShell } from "./entities";
import { mobilePreferencesAtom, updateMobilePreferencesAtom } from "./preferences";
import { pairedMachines, selectedHandoffPair } from "./screddy-handoff-pair";
import { handoffDestination, resumeThreadId } from "./screddy-handoff";
import { readEnvironmentScope } from "./session";
import { useRemoteConnectionStatus } from "./use-remote-environment-registry";

export function useScreddyHandoff(
  project: EnvironmentProject | null,
  source?: EnvironmentThreadShell | null,
) {
  const save = useAtomSet(updateMobilePreferencesAtom);
  const preferences = useAtomValue(mobilePreferencesAtom);
  // A configured machine switch owns both moves and decisions to stay or block.
  // Never let the older phone fallback override a pin or a project restriction.
  const machines = AsyncResult.isSuccess(preferences)
    ? pairedMachines(preferences.value)
    : undefined;
  const pair =
    AsyncResult.isSuccess(preferences) && !(machines?.mac && machines.cloud)
      ? selectedHandoffPair(preferences.value)
      : undefined;
  const projects = useProjects();
  const configs = useServerConfigs();
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const target = handoffDestination({ pair, project, projects, hosts: connectedEnvironments });
  const saved =
    source && target && AsyncResult.isSuccess(preferences)
      ? preferences.value.handoffReturns?.find(
          (entry) =>
            entry.fromThreadId === source.id &&
            entry.fromEnvironmentId === source.environmentId &&
            entry.environmentId === target.environmentId,
        )
      : undefined;
  const previous = useThreadShell(
    saved ? { environmentId: saved.environmentId, threadId: saved.threadId } : null,
  );
  if (!target || !project) return null;
  const environmentId = target.environmentId;
  const config = configs.get(environmentId);
  const toMac = environmentId === pair?.mac;
  if (config?.environment.platform.os !== (toMac ? "darwin" : "linux")) return null;
  const label = toMac ? "Mac" : "SRC";
  return {
    target,
    label,
    config,
    resumeId: resumeThreadId(saved, target, previous),
    remember(destination: ScopedThreadRef) {
      if (!source) return;
      const entry = {
        fromEnvironmentId: destination.environmentId,
        fromThreadId: destination.threadId,
        environmentId: source.environmentId,
        threadId: source.id,
        updatedAt: source.updatedAt,
      };
      save({
        transform: (current) => ({
          handoffReturns: [
            entry,
            ...(current.handoffReturns ?? []).filter(
              (old) =>
                old.fromEnvironmentId !== destination.environmentId ||
                old.fromThreadId !== destination.threadId,
            ),
          ].slice(0, 100),
        }),
      });
    },
    resolveModel: (selection: ModelSelection) =>
      handoffModel(config, selection, target.id, configs.get(project.environmentId)),
    check(selection: ModelSelection) {
      if (
        !readEnvironmentScope(environmentId, AuthOrchestrationReadScope) ||
        !readEnvironmentScope(environmentId, AuthOrchestrationOperateScope)
      ) {
        return "This phone needs permission to read and run threads on " + label + ".";
      }
      const provider = config.providers.find((p) => p.instanceId === selection.instanceId);
      const requested = resolveSelectableModelSelection(config, selection, target.id);
      if (
        !provider ||
        provider.availability === "unavailable" ||
        !provider.models.some((entry) => entry.slug === selection.model) ||
        requested?.instanceId !== selection.instanceId ||
        requested.model !== selection.model ||
        isModelSelectionUnavailable(config, selection, target.id)
      ) {
        return (
          selection.model + " is unavailable on " + label + ". Choose a model available there."
        );
      }
      return null;
    },
  };
}
