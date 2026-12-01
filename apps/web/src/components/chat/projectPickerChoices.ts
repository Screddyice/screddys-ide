import type { EnvironmentId } from "@t3tools/contracts";
import { normalizeProjectPathForComparison } from "@t3tools/client-runtime/state/projects";

/** Main folders directly under the projects root. */
const MAIN_PROJECT_FOLDERS = ["TMN", "SRC", "R2H"] as const;

export interface ProjectPickerSource {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly workspaceRoot: string;
  readonly archivedAt?: string | null | undefined;
  readonly isScratch?: boolean | undefined;
}

export type ProjectPickerChoice<T extends ProjectPickerSource> =
  | {
      readonly kind: "project";
      readonly project: T;
      readonly label: string;
    }
  | {
      readonly kind: "folder";
      readonly environmentId: T["environmentId"];
      readonly workspaceRoot: string;
      readonly label: string;
    };

function comparablePath(workspaceRoot: string): string {
  return normalizeProjectPathForComparison(workspaceRoot).replace(/\/+$/, "");
}

function parentPath(path: string): string | null {
  const index = path.lastIndexOf("/");
  if (index <= 0) return null;
  return path.slice(0, index);
}

/**
 * Session scratch directories, observer stores, and temporary workspaces are
 * not projects. They were registered beside the real folders and crowded the chooser.
 */
export function isIncidentalProjectWorkspace(workspaceRoot: string): boolean {
  const path = comparablePath(workspaceRoot);
  if (path.length === 0) return false;
  if (
    path === "/tmp" ||
    path.startsWith("/tmp/") ||
    path === "/private/tmp" ||
    path.startsWith("/private/tmp/")
  ) {
    return true;
  }
  if (path.endsWith("/.t3/scratch") || path.includes("/.t3/scratch/")) return true;
  if (path.endsWith("/.screddys-ide/scratch") || path.includes("/.screddys-ide/scratch/")) {
    return true;
  }
  if (path.includes("/.claude-mem/observer-sessions")) return true;
  if (path.endsWith("/projects/_workspace") || path.includes("/projects/_workspace/")) return true;
  const leaf = path.slice(path.lastIndexOf("/") + 1);
  return /^\d{4}-\d{2}-\d{2}-/.test(leaf) && path.includes("/scratch/");
}

/** A registered workspace that is the projects folder, or the parent of TMN, SRC, or R2H. */
function resolveProjectsRoot(workspaceRoots: readonly string[]): string | null {
  const paths = workspaceRoots.map(comparablePath).filter((path) => path.length > 0);
  const explicit = paths
    .filter((path) => path.endsWith("/projects"))
    .sort((left, right) => left.length - right.length);
  if (explicit[0]) return explicit[0];
  for (const folder of MAIN_PROJECT_FOLDERS) {
    const match = paths.find((path) => path.endsWith(`/${folder}`));
    const parent = match ? parentPath(match) : null;
    if (parent?.endsWith("/projects")) return parent;
  }
  return null;
}

function visibleProjects<T extends ProjectPickerSource>(projects: readonly T[]): T[] {
  return projects.filter(
    (project) =>
      project.archivedAt == null &&
      project.isScratch !== true &&
      !isIncidentalProjectWorkspace(project.workspaceRoot),
  );
}

/**
 * Projects first, then TMN, SRC, and R2H. A main folder that is not registered
 * yet is still offered, so the chooser matches the filesystem.
 */
export function buildProjectPickerChoices<T extends ProjectPickerSource>(
  projects: readonly T[],
): readonly ProjectPickerChoice<T>[] {
  const visible = visibleProjects(projects);
  const byPath = new Map(
    visible.map((project) => [comparablePath(project.workspaceRoot), project]),
  );
  const projectsRoot = resolveProjectsRoot(visible.map((project) => project.workspaceRoot));
  const choices: ProjectPickerChoice<T>[] = [];
  const used = new Set<T>();

  if (projectsRoot) {
    const rootProject = byPath.get(projectsRoot);
    const environmentId =
      rootProject?.environmentId ??
      MAIN_PROJECT_FOLDERS.map(
        (folder) => byPath.get(`${projectsRoot}/${folder}`)?.environmentId,
      ).find((environmentId) => environmentId !== undefined);
    if (rootProject) {
      choices.push({ kind: "project", project: rootProject, label: rootProject.title });
      used.add(rootProject);
    }
    if (environmentId) {
      for (const folder of MAIN_PROJECT_FOLDERS) {
        const workspaceRoot = `${projectsRoot}/${folder}`;
        const project = byPath.get(workspaceRoot);
        if (project) {
          choices.push({ kind: "project", project, label: folder });
          used.add(project);
        } else {
          choices.push({ kind: "folder", environmentId, workspaceRoot, label: folder });
        }
      }
    }
  }

  const rest = visible
    .filter((project) => !used.has(project))
    .sort((left, right) => left.title.localeCompare(right.title));
  for (const project of rest) {
    choices.push({ kind: "project", project, label: project.title });
  }
  return choices;
}

/**
 * Projects offered by the main New thread chooser: the same scratch, observer, and
 * temporary workspaces the split-pane chooser hides stay out. The project you are in
 * stays, so the chooser can still mark it as current.
 */
export function newThreadChooserProjects<T extends { readonly workspaceRoot: string }>(
  projects: readonly T[],
  options: {
    readonly isScratch: (project: T) => boolean;
    readonly isCurrent: (project: T) => boolean;
  },
): T[] {
  return projects.filter(
    (project) =>
      !options.isScratch(project) &&
      (options.isCurrent(project) || !isIncidentalProjectWorkspace(project.workspaceRoot)),
  );
}
