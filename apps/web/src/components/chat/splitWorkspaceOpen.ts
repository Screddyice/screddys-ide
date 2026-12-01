import type { ScopedThreadRef } from "@t3tools/contracts";

type SplitWorkspaceOpenHandler = (threadRef: ScopedThreadRef) => boolean;

let openHandler: SplitWorkspaceOpenHandler | null = null;

/** The mounted split workspace registers how sidebar (and similar) thread clicks should behave. */
export function registerSplitWorkspaceOpenHandler(handler: SplitWorkspaceOpenHandler | null) {
  openHandler = handler;
  return () => {
    if (openHandler === handler) openHandler = null;
  };
}

/**
 * When split view is open, focus an already visible thread or open a new one in
 * another pane without moving the first pane. Returns true when navigation should
 * be skipped.
 */
export function tryOpenThreadInSplitWorkspace(threadRef: ScopedThreadRef): boolean {
  return openHandler?.(threadRef) ?? false;
}
