import type { EnvironmentId } from "@t3tools/contracts";
import { inferProjectTitleFromPath } from "@t3tools/client-runtime/state/projects";

import { newProjectId } from "~/lib/utils";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

/** Register an existing folder as a project. Does not create the directory. */
export function useEnsureProjectFolder() {
  const createProject = useAtomCommand(projectEnvironment.create, {
    reportFailure: false,
  });

  return async (environmentId: EnvironmentId, workspaceRoot: string) => {
    const projectId = newProjectId();
    const created = await createProject({
      environmentId,
      input: {
        projectId,
        title: inferProjectTitleFromPath(workspaceRoot),
        workspaceRoot,
        createWorkspaceRootIfMissing: false,
        defaultModelSelection: null,
      },
    });
    return created._tag === "Success" ? projectId : null;
  };
}
