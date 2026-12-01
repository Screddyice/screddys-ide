import * as Schema from "effect/Schema";

import { useLocalStorage } from "./hooks/useLocalStorage";

/** Persisted across every workspace view, pane, and route that shows the top toolbar. */
export const WORKSPACE_CHROME_HIDDEN_STORAGE_KEY = "t3code:workspace-chrome-hidden:v1";

export function useWorkspaceChromeHidden() {
  return useLocalStorage(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY, false, Schema.Boolean);
}
