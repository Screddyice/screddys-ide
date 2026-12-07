import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import { AudioLinesIcon, SquareIcon } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useBlurtModeHandoff } from "./useBlurtModeHandoff";
import { useBlurtModeSwitch } from "./useBlurtModeSwitch";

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
  const { available, on, error, apply, announce } = useBlurtModeSwitch();
  // Follows Blurt mode switched in Blurt itself (its X, a shortcut, Home), in every pane. A pane
  // answering a turn is not waiting, so it reads the state again once the turn ends.
  useBlurtModeHandoff({
    canStart,
    runs,
    messages,
    onSend,
    onModeChange: announce,
    onTurnEnd: () => void apply(undefined),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the native shortcut to the selected pane's control
  useEffect(() => {
    const target = button.current;
    if (!target) return;
    const onShortcut = () => void apply(!on, true);
    target.addEventListener("blurt-toggle-voice", onShortcut);
    return () => target.removeEventListener("blurt-toggle-voice", onShortcut);
  }, [apply, on]);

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
