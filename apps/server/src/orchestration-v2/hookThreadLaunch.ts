/**
 * Hook-triggered launches should land in the originating thread, not a new chat.
 * A new thread is only created when no origin exists, and then it gets a descriptive name.
 */
import { isInternalThreadTitle, isTextingAssistantTitle } from "../selfPrompt/threadSelfPrompt.ts";

export interface HookThreadCandidate {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly branch?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly updatedAtMs?: number;
}

export type HookThreadLaunchDecision =
  | { readonly action: "reuse"; readonly threadId: string; readonly text: string }
  | { readonly action: "create"; readonly title: string }
  | { readonly action: "launch" };

const ROUTED_HOOK_TITLE = /\brouted (?:probe|writing)\b/iu;

function trimOrEmpty(value: string | null | undefined): string {
  return value?.trim() ?? "";
}

function withBranch(
  target: string | null | undefined,
  branch: string | null | undefined,
): string | undefined {
  const labeled = trimOrEmpty(target);
  const namedBranch = trimOrEmpty(branch);
  if (!labeled) return namedBranch || undefined;
  if (
    !namedBranch ||
    labeled === namedBranch ||
    labeled.endsWith(`/${namedBranch}`) ||
    labeled.includes("/")
  ) {
    return labeled;
  }
  return `${labeled}/${namedBranch}`;
}

function hookNameOf(input: {
  hookName?: string | null | undefined;
  title?: string | null | undefined;
}): string {
  return trimOrEmpty(input.hookName) || trimOrEmpty(input.title) || "hook";
}

function isExcludedOriginTitle(title: string): boolean {
  return isTextingAssistantTitle(title) || isInternalThreadTitle(title);
}

export function isHookTriggeredLaunch(input: {
  readonly hookName?: string | null | undefined;
  readonly title?: string | null | undefined;
}): boolean {
  if (trimOrEmpty(input.hookName).length > 0) return true;
  const title = trimOrEmpty(input.title);
  if (!title || isTextingAssistantTitle(title)) return false;
  return isInternalThreadTitle(title) || ROUTED_HOOK_TITLE.test(title);
}

export function hookTargetLabel(input: {
  readonly projectTitle?: string | null | undefined;
  readonly workspaceRoot?: string | null | undefined;
  readonly branch?: string | null | undefined;
}): string | undefined {
  const title = trimOrEmpty(input.projectTitle);
  const root = trimOrEmpty(input.workspaceRoot);
  const folder = root
    ? root
        .replace(/[\\/]+$/u, "")
        .split(/[\\/]/u)
        .filter(Boolean)
        .at(-1)
    : undefined;
  const repo = title || folder;
  const branch = trimOrEmpty(input.branch);
  if (repo && branch) return `${repo}/${branch}`;
  return repo || branch || undefined;
}

export function formatHookFallbackTitle(input: {
  readonly hookName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly target?: string | null | undefined;
}): string {
  const name = hookNameOf(input);
  const target = trimOrEmpty(input.target);
  return target ? `Hook: ${name} - ${target}` : `Hook: ${name}`;
}

export function formatHookEntryText(input: {
  readonly hookName: string;
  readonly target?: string | null | undefined;
  readonly message: string;
}): string {
  const name = hookNameOf({ hookName: input.hookName });
  const target = trimOrEmpty(input.target);
  const heading = target ? `Hook: ${name} - ${target}` : `Hook: ${name}`;
  const message = input.message.trim();
  return message ? `${heading}\n\n${message}` : heading;
}

export function pickOriginatingThread(input: {
  readonly callerThreadId?: string | null | undefined;
  readonly projectId: string;
  readonly branch?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly candidates: ReadonlyArray<HookThreadCandidate>;
}): HookThreadCandidate | null {
  const inProject = input.candidates.filter((candidate) => candidate.projectId === input.projectId);
  const callerId = trimOrEmpty(input.callerThreadId);
  if (callerId) {
    const caller = inProject.find((candidate) => candidate.id === callerId);
    if (caller) return caller;
  }

  const origins = inProject.filter((candidate) => !isExcludedOriginTitle(candidate.title));
  const worktree = trimOrEmpty(input.worktreePath);
  const branch = trimOrEmpty(input.branch);
  const byRecency = (left: HookThreadCandidate, right: HookThreadCandidate) =>
    (right.updatedAtMs ?? 0) - (left.updatedAtMs ?? 0) || right.id.localeCompare(left.id);
  const matchingWorktree = worktree
    ? origins
        .filter((candidate) => trimOrEmpty(candidate.worktreePath) === worktree)
        .toSorted(byRecency)
    : [];
  if (matchingWorktree[0]) return matchingWorktree[0];
  const matchingBranch = branch
    ? origins.filter((candidate) => trimOrEmpty(candidate.branch) === branch).toSorted(byRecency)
    : [];
  if (matchingBranch[0]) return matchingBranch[0];
  return origins.toSorted(byRecency)[0] ?? null;
}

export function decideHookThreadLaunch(input: {
  readonly hookName?: string | null | undefined;
  readonly title?: string | null | undefined;
  readonly message?: string | null | undefined;
  readonly projectId: string;
  readonly branch?: string | null | undefined;
  readonly worktreePath?: string | null | undefined;
  readonly target?: string | null | undefined;
  readonly callerThreadId?: string | null | undefined;
  readonly candidates: ReadonlyArray<HookThreadCandidate>;
}): HookThreadLaunchDecision {
  if (!isHookTriggeredLaunch(input)) return { action: "launch" };
  const origin = pickOriginatingThread(input);
  const target = withBranch(input.target, trimOrEmpty(input.branch) || origin?.branch);
  if (origin) {
    return {
      action: "reuse",
      threadId: origin.id,
      text: formatHookEntryText({
        hookName: hookNameOf(input),
        target,
        message: input.message ?? "",
      }),
    };
  }
  return { action: "create", title: formatHookFallbackTitle({ ...input, target }) };
}
