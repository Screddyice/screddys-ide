import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { ListChecksIcon } from "lucide-react";

import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { getDefaultProviderInstanceModel } from "../providerInstances";
import { serverEnvironment } from "../state/server";
import type { ContextGraphInput } from "./MissionControlContextGraph.logic";
import { contextOrganizePrompt, pickOrganizer } from "./MissionControlContextOrganize.logic";
import { Button } from "./ui/button";
import { toastManager } from "./ui/toast";

const NO_PROVIDERS = [] as const;

export type ContextOrganizeProject = {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
};

/**
 * Under the context map: hands the whole map to Grok in a new thread and asks for a cleanup plan.
 * Grok proposes first; nothing on the map changes until the user approves in that thread.
 */
export function MissionControlContextOrganize(props: {
  readonly input: ContextGraphInput;
  /** Where the cleanup thread is opened. */
  readonly project: ContextOrganizeProject | null;
}) {
  return props.project ? (
    <OrganizeButton input={props.input} project={props.project} />
  ) : (
    <OrganizeFrame ready={false} note="Add a project first." />
  );
}

function OrganizeButton({
  input,
  project,
}: {
  input: ContextGraphInput;
  project: ContextOrganizeProject;
}) {
  const startThread = useNewThreadHandler();
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(project.environmentId)) ?? NO_PROVIDERS;
  const instanceId = pickOrganizer(providers);
  const model = instanceId ? getDefaultProviderInstanceModel(providers, instanceId) : undefined;
  if (instanceId === null || model === undefined) {
    return <OrganizeFrame ready={false} note="Needs Grok installed and switched on." />;
  }
  const organize = () => {
    void startThread(scopeProjectRef(project.environmentId, project.id), {
      prompt: contextOrganizePrompt(input),
      modelSelection: { instanceId, model },
    }).catch((error: unknown) =>
      toastManager.add({
        type: "error",
        title: "Couldn’t open the cleanup thread",
        description: error instanceof Error ? error.message : "Try again from Mission Control.",
      }),
    );
  };
  return (
    <OrganizeFrame
      ready
      onOrganize={organize}
      note="Opens a Grok thread with this map and asks for a cleanup plan. Nothing changes until you approve it."
    />
  );
}

function OrganizeFrame(props: { ready: boolean; note: string; onOrganize?: () => void }) {
  return (
    <div className="mission-control-accent mt-3 flex flex-col items-center gap-1">
      <Button size="sm" variant="outline" disabled={!props.ready} onClick={props.onOrganize}>
        <ListChecksIcon />
        Organize with Grok
      </Button>
      <p className="mission-control-on-scene text-center text-2xs text-white/90">{props.note}</p>
    </div>
  );
}
