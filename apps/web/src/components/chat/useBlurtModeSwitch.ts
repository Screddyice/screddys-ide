import { useEffect, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";

const MODE_EVENT = "blurt-mode-changed";

/**
 * Blurt mode lives in the Blurt Mac app: this reads it and turns it on or off from the IDE.
 * Every control that uses this shows the one Blurt mode, whichever of them switched it.
 */
export function useBlurtModeSwitch() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const switchBlurtMode = bridge?.switchBlurtMode;
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Tells every control that Blurt mode changed, such as when Blurt itself switched it. */
  const announce = useStableCallback((next: boolean) => {
    window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: next }));
  });
  /** Reads Blurt mode when `next` is left out; otherwise turns it on or off. */
  const apply = useStableCallback(async (next: boolean | undefined, fromShortcut?: boolean) => {
    if (!switchBlurtMode) return;
    const result = (await Promise.resolve()
      .then(() => switchBlurtMode(next, fromShortcut ?? false))
      .catch(() => null)) ?? { error: "Could not reach Blurt." };
    if ("on" in result) {
      setOn(result.on);
      setError(null);
      if (next !== undefined) announce(result.on);
    } else if (next !== undefined) {
      setError(result.error);
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Blurt mode lives in the Blurt app and can change there; read it on mount and when the window comes back
  useEffect(() => {
    void apply(undefined);
    const refresh = () => void apply(undefined);
    const changed = (event: Event) => {
      if (event instanceof CustomEvent && typeof event.detail === "boolean") setOn(event.detail);
    };
    window.addEventListener("focus", refresh);
    window.addEventListener(MODE_EVENT, changed);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener(MODE_EVENT, changed);
    };
  }, [apply]);
  const available =
    !!switchBlurtMode && typeof window !== "undefined" && /mac/i.test(window.navigator.platform);
  return { available, on, error, apply, announce };
}
