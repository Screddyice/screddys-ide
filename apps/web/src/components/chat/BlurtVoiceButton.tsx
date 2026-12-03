import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import { AudioLinesIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useBlurtModeHandoff } from "./useBlurtModeHandoff";

const MODE_EVENT = "blurt-mode-changed";

/**
 * The composer's voice button turns on Blurt mode in the Blurt Mac app. While this IDE is in
 * front, Blurt hands what you say to this chat (useBlurtModeHandoff) and speaks the reply.
 */
export function BlurtVoiceButton({
  canStart,
  splitPane = false,
  runs,
  messages,
  onSend,
}: {
  readonly canStart: boolean;
  readonly splitPane?: boolean;
  readonly needsAttention?: boolean;
  readonly runs: readonly OrchestrationV2Run[];
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly onSend: (messageId: MessageId, text: string) => Promise<void | { spoken: string }>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const switchBlurtMode = bridge?.switchBlurtMode;
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = useStableCallback(async (next: boolean | undefined, fromShortcut?: boolean) => {
    if (!switchBlurtMode) return;
    const result = (await Promise.resolve()
      .then(() => switchBlurtMode(next, fromShortcut ?? false))
      .catch(() => null)) ?? { error: "Could not reach Blurt." };
    if ("on" in result) {
      setOn(result.on);
      setError(null);
      // Every pane's button shows the one Blurt mode.
      if (next !== undefined)
        window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: result.on }));
    } else if (next !== undefined) {
      setError(result.error);
    }
  });

  // Follows Blurt mode switched in Blurt itself (its X, a shortcut, Home), in every pane. A pane
  // answering a turn is not waiting, so it reads the state again once the turn ends.
  useBlurtModeHandoff({
    canStart,
    runs,
    messages,
    onSend,
    onModeChange: (next) => window.dispatchEvent(new CustomEvent(MODE_EVENT, { detail: next })),
    onTurnEnd: () => void apply(undefined),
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the native shortcut to the selected pane's control
  useEffect(() => {
    const target = button.current;
    if (!target) return;
    const onShortcut = () => void apply(!on, true);
    target.addEventListener("blurt-toggle-voice", onShortcut);
    return () => target.removeEventListener("blurt-toggle-voice", onShortcut);
  }, [apply, on]);

  const available =
    !!switchBlurtMode && typeof window !== "undefined" && /mac/i.test(window.navigator.platform);
  if (!available) return null;
  const label = on ? "Turn off Blurt mode" : "Turn on Blurt mode";
  return (
    <>
      {error || on ? (
        <span role={error ? "alert" : "status"} className="max-w-44 text-xs text-muted-foreground">
          {error ?? "Blurt mode is on"}
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={button}
              size="icon-sm"
              type="button"
              variant={on ? "secondary" : "ghost"}
            />
          }
          data-blurt-voice={splitPane ? "split" : "main"}
          data-blurt-voice-active={on ? "true" : undefined}
          aria-label={label}
          aria-pressed={on}
          onClick={() => void apply(!on)}
        >
          {on ? <SquareIcon aria-hidden="true" /> : <AudioLinesIcon aria-hidden="true" />}
        </TooltipTrigger>
        <TooltipPopup side="top">{label}</TooltipPopup>
      </Tooltip>
    </>
  );
}
