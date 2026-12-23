import type { ExecutionEnvironmentCapabilities, ThreadPromptMode } from "@t3tools/contracts";

export const THREAD_PROMPT_MODES = [
  {
    mode: "auto",
    label: "Auto",
    description: "Screddy writes the next prompt until the goal is met or it needs you.",
  },
  {
    mode: "standard",
    label: "Standard",
    description: "Only you write prompts.",
  },
] as const satisfies ReadonlyArray<{
  readonly mode: ThreadPromptMode;
  readonly label: string;
  readonly description: string;
}>;

/** The mode a thread is in now, or null when its server has no prompt modes. */
export function threadPromptMode(
  thread: { readonly promptMode?: ThreadPromptMode | undefined },
  capabilities: Pick<ExecutionEnvironmentCapabilities, "threadPromptMode"> | undefined,
): ThreadPromptMode | null {
  const unchosen = capabilities?.threadPromptMode;
  return unchosen === undefined ? null : (thread.promptMode ?? unchosen);
}
