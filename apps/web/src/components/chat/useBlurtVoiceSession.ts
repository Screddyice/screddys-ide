import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { newMessageId } from "~/lib/utils";

import { useStableCallback } from "../../hooks/useStableCallback";

export type Phase = "connecting" | "listening" | "waiting" | "speaking" | "paused";
export const phaseLabel = {
  connecting: "Connecting to Blurt",
  listening: "Blurt is listening",
  waiting: "Waiting for the IDE",
  speaking: "Blurt is speaking",
  paused: "Blurt is paused",
} satisfies Record<Phase, string>;

function getReply(
  messageId: MessageId,
  runs: readonly OrchestrationV2Run[],
  messages: readonly OrchestrationV2ConversationMessage[],
) {
  const run = runs.find((item) => item.userMessageId === messageId);
  if (!run) return;
  switch (run.status) {
    case "interrupted":
    case "failed":
    case "cancelled":
    case "rolled_back":
      return { error: "The IDE turn ended before it produced a spoken reply." };
    case "completed":
      return {
        text:
          messages
            .filter(
              (message) =>
                message.runId === run.id && message.role === "assistant" && !message.streaming,
            )
            .map((message) => message.text.trim())
            .filter(Boolean)
            .at(-1)
            ?.slice(0, 8_000) ?? "",
      };
  }
}

/**
 * One Blurt voice session against a thread: listen, send what you said as a turn, wait for that
 * turn's reply, speak it, and listen again. It pauses when the thread needs your attention.
 */
export function useBlurtVoiceSession({
  canStart,
  needsAttention,
  runs,
  messages,
  onSend,
}: {
  readonly canStart: boolean;
  readonly needsAttention: boolean;
  readonly runs: readonly OrchestrationV2Run[];
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly onSend: (messageId: MessageId, text: string) => Promise<void>;
}) {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const open = bridge?.openBlurtVoice;
  const turn = bridge?.turnBlurtVoice;
  const close = bridge?.closeBlurtVoice;
  const active = useRef<string | null>(null);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The last thing you said and the last reply it spoke, for a transcript.
  const [heard, setHeard] = useState<string | null>(null);
  const [spoke, setSpoke] = useState<string | null>(null);
  const [pending, setPending] = useState<{ id: MessageId; accepted: boolean } | null>(null);
  const reply = pending?.accepted ? getReply(pending.id, runs, messages) : undefined;

  function disconnect() {
    const id = active.current;
    if (id && close) void close(id).catch(() => {});
    active.current = null;
  }

  function end(failure?: string) {
    disconnect();
    setPhase(null);
    setPending(null);
    setError(failure ?? null);
  }

  async function listen(id: string) {
    if (!turn || active.current !== id) return;
    setPhase("listening");
    const result = await turn({ id, request: { action: "listen" } }).catch(() => ({
      error: "Could not receive audio from Blurt.",
    }));
    if (active.current !== id) return;
    if ("error" in result) {
      end(result.error);
      return;
    }
    if (!("text" in result) || !result.text.trim()) {
      setPhase("paused");
      return;
    }
    setPhase("waiting");
    setHeard(result.text.trim());
    const messageId = newMessageId();
    setPending({ id: messageId, accepted: false });
    try {
      await onSend(messageId, result.text.trim());
    } catch {
      if (active.current === id) end("Could not send the voice turn to this IDE thread.");
      return;
    }
    if (active.current === id) setPending({ id: messageId, accepted: true });
  }

  async function start(fromShortcut = false) {
    if (!open || !canStart || active.current) return;
    const id = newMessageId();
    active.current = id;
    setError(null);
    setPhase("connecting");
    const result = await open(id, fromShortcut).catch(() => ({
      error: "Could not connect to Blurt.",
    }));
    if (active.current !== id) return;
    if ("error" in result) end(result.error);
    else await listen(id);
  }

  const deliverReply = useStableCallback((outcome: NonNullable<typeof reply>) => {
    const id = active.current;
    if (!id || !turn) return;
    setPending(null);
    if ("error" in outcome) {
      end(outcome.error);
      return;
    }
    if (!outcome.text) {
      setPhase("paused");
      return;
    }
    setPhase("speaking");
    setSpoke(outcome.text);
    void turn({ id, request: { action: "speak", text: outcome.text } }).then(
      (result) => {
        if (active.current !== id) return;
        if ("error" in result) end(result.error);
        else if (needsAttention) setPhase("paused");
        else void listen(id);
      },
      () => {
        if (active.current === id) end("Blurt could not play the reply.");
      },
    );
  });

  const toggleVoice = useStableCallback((fromShortcut: boolean) => {
    if (active.current) end();
    else void start(fromShortcut);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the local connection owns the microphone and closes on unmount
  useEffect(
    () => () => {
      const id = active.current;
      if (id && close) void close(id).catch(() => {});
      active.current = null;
    },
    [close],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- delivers the completed, matching IDE run to Blurt once
  useEffect(() => {
    if (reply) deliverReply(reply);
  }, [deliverReply, reply]);

  const available =
    !!open &&
    !!turn &&
    !!close &&
    typeof window !== "undefined" &&
    /mac/i.test(window.navigator.platform);
  const resume = () => {
    if (active.current) void listen(active.current);
  };
  return { available, phase, error, heard, spoke, toggle: toggleVoice, resume };
}
