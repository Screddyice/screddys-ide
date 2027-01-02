import type {
  MessageId,
  ThreadVoiceProvider,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import { AudioLinesIcon, SquareIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  startThreadVoice,
  voiceName,
  voiceDisclosure,
  type ThreadVoiceSession,
  type ThreadVoicePhase,
} from "@t3tools/client-runtime/voice-input";
import { newMessageId } from "~/lib/utils";
import { useStableCallback } from "../../hooks/useStableCallback";
import { browserThreadVoice } from "../../speech/browserThreadVoice";
import {
  Dialog,
  DialogPopup,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "../ui/dialog";

import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { useBlurtModeHandoff } from "./useBlurtModeHandoff";
import { useBlurtModeSwitch } from "./useBlurtModeSwitch";

/**
 * The same control starts provider speech or the existing Blurt companion. Both submit
 * through the composer, so the selected thread owns tools, responses and approvals.
 */
export function BlurtVoiceButton({
  canStart,
  splitPane = false,
  needsAttention,
  route,
  runs,
  messages,
  onSend,
}: {
  readonly canStart: boolean;
  readonly route?: {
    provider: ThreadVoiceProvider;
    microphone: string;
    connect: (signal: AbortSignal) => Promise<string>;
  } | null;
  readonly splitPane?: boolean;
  readonly needsAttention?: boolean;
  readonly runs: readonly OrchestrationV2Run[];
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly onSend: (messageId: MessageId, text: string) => Promise<void | { spoken: string }>;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const { available, on, error, apply, announce } = useBlurtModeSwitch();
  const [choosing, setChoosing] = useState(false);
  const [phase, setPhase] = useState<ThreadVoicePhase | null>(null);
  const [problem, setProblem] = useState<string>();
  const session = useRef<ThreadVoiceSession | null>(null);
  const canSend = useStableCallback(() => canStart && !needsAttention && !on && !document.hidden);
  const start = () => {
    if (!route || session.current || !canSend()) return;
    setChoosing(false);
    setProblem(undefined);
    // Split panes must never listen to the same utterance.
    window.dispatchEvent(new Event("screddy-voice-start"));
    session.current = startThreadVoice({
      provider: route.provider,
      connect: route.connect,
      canSend,
      device: browserThreadVoice(route.microphone),
      onPhase: (next) => setPhase(next),
      onEnd: (reason) => {
        session.current = null;
        setPhase(null);
        setProblem(reason);
      },
      submit: async (text) => {
        const messageId = newMessageId();
        return (await onSend(messageId, text)) ?? { id: messageId };
      },
    });
  };
  const toggle = useStableCallback((shortcut: boolean = false) => {
    setProblem(undefined);
    if (session.current) session.current.end();
    else if (!on && route) setChoosing(true);
    else void apply(!on, shortcut);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release microphone and socket on navigation, pane replacement or hide
  useLayoutEffect(() => {
    const stop = () => session.current?.end();
    const visibility = () => {
      if (document.hidden) stop();
    };
    window.addEventListener("screddy-voice-start", stop);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      window.removeEventListener("screddy-voice-start", stop);
      document.removeEventListener("visibilitychange", visibility);
      stop();
    };
  }, []);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- match the server's completed turn and stop before any approval
  useLayoutEffect(() => {
    if (needsAttention || on || !route)
      session.current?.end(needsAttention ? "Review the request in this thread." : undefined);
    else session.current?.update(runs, messages);
  }, [needsAttention, on, route, runs, messages]);
  // Follows Blurt mode switched in Blurt itself (its X, a shortcut, Home), in every pane. A pane
  // answering a turn is not waiting, so it reads the state again once the turn ends.
  useBlurtModeHandoff({
    canStart: canStart && !phase,
    runs,
    messages,
    onSend: async (messageId, text) => {
      // A wait issued to the companion before voice started can still resolve.
      if (session.current) throw new Error("Provider voice already owns the microphone.");
      return onSend(messageId, text);
    },
    onModeChange: announce,
    onTurnEnd: () => void apply(undefined),
  });

  const visible = available || !!route;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the native shortcut to the selected pane's control
  useEffect(() => {
    const target = button.current;
    if (!visible || !target) return;
    const onShortcut = () => toggle(true);
    target.addEventListener("blurt-toggle-voice", onShortcut);
    return () => target.removeEventListener("blurt-toggle-voice", onShortcut);
  }, [toggle, visible]);

  if (!visible) return null;
  const active = on || !!phase;
  const name = route ? voiceName(route.provider) : "";
  const label = on
    ? "Turn off Blurt mode"
    : route
      ? (phase ? "Stop " : "Start ") + name
      : "Turn on Blurt mode";
  const alert = problem ?? (!phase ? error : null);
  return (
    <>
      {route ? (
        <Dialog open={choosing} onOpenChange={setChoosing}>
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{name} in this thread</DialogTitle>
              <DialogDescription>
                {voiceDisclosure(route.provider)} Say “stop session” or use the stop button.
                Submitted tasks continue.
              </DialogDescription>
            </DialogHeader>
            {!canStart ? (
              <p className="px-6 text-sm">
                Finish the current turn or review pending requests first.
              </p>
            ) : null}
            <DialogFooter>
              <Button variant="ghost" onClick={() => setChoosing(false)}>
                Cancel
              </Button>
              {available ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setChoosing(false);
                    void apply(true);
                  }}
                >
                  Use Blurt
                </Button>
              ) : null}
              <Button disabled={!canStart || on} onClick={start}>
                Use {name}
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
      {alert || active ? (
        <span role={alert ? "alert" : "status"} className="max-w-44 text-xs text-muted-foreground">
          {alert ?? (phase ? name + " · " + phase : "Blurt mode is on")}
        </span>
      ) : null}
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={button}
              size="icon-sm"
              type="button"
              variant={active ? "secondary" : "ghost"}
            />
          }
          data-blurt-voice={splitPane ? "split" : "main"}
          data-blurt-voice-active={active ? "true" : undefined}
          aria-label={label}
          aria-pressed={active}
          onClick={() => toggle()}
        >
          {active ? <SquareIcon aria-hidden="true" /> : <AudioLinesIcon aria-hidden="true" />}
        </TooltipTrigger>
        <TooltipPopup side="top">{label}</TooltipPopup>
      </Tooltip>
    </>
  );
}
