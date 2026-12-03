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
import { phaseLabel, useBlurtVoiceSession } from "./useBlurtVoiceSession";

export function BlurtVoiceButton({
  canStart,
  splitPane = false,
  needsAttention,
  runs,
  messages,
  onSend,
}: {
  readonly canStart: boolean;
  readonly splitPane?: boolean;
  readonly needsAttention: boolean;
  readonly runs: readonly OrchestrationV2Run[];
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly onSend: (messageId: MessageId, text: string) => Promise<void>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const { available, phase, error, toggle, resume } = useBlurtVoiceSession({
    canStart,
    needsAttention,
    runs,
    messages,
    onSend,
  });
  useBlurtModeHandoff({ canStart, runs, messages, onSend });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the native shortcut to the selected pane's control
  useEffect(() => {
    const target = button.current;
    if (!target) return;
    const onShortcut = () => toggle(true);
    target.addEventListener("blurt-toggle-voice", onShortcut);
    return () => target.removeEventListener("blurt-toggle-voice", onShortcut);
  }, [toggle]);

  if (!available) return null;
  const label = phase ? "End Blurt voice mode" : "Start Blurt voice mode";
  return (
    <>
      {error || phase ? (
        <span role={error ? "alert" : "status"} className="max-w-44 text-xs text-muted-foreground">
          {error ?? (phase ? phaseLabel[phase] : null)}
        </span>
      ) : null}
      {phase === "paused" ? (
        <Button size="sm" variant="ghost" disabled={!canStart} onClick={resume}>
          Resume
        </Button>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={button}
              size="icon-sm"
              type="button"
              variant={phase ? "secondary" : "ghost"}
            />
          }
          data-blurt-voice={splitPane ? "split" : "main"}
          data-blurt-voice-active={phase ? "true" : undefined}
          aria-label={label}
          aria-pressed={phase !== null}
          disabled={!phase && !canStart}
          onClick={() => toggle(false)}
        >
          {phase ? <SquareIcon aria-hidden="true" /> : <AudioLinesIcon aria-hidden="true" />}
        </TooltipTrigger>
        <TooltipPopup side="top">{label}</TooltipPopup>
      </Tooltip>
    </>
  );
}
