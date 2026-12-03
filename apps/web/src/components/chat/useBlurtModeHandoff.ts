import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import { useEffect, useRef, useState } from "react";
import { newMessageId } from "~/lib/utils";

import { useStableCallback } from "../../hooks/useStableCallback";
import { getReply } from "./useBlurtVoiceSession";

// Blurt may not be running yet; Blurt mode can only reach this window once it is.
const RETRY_MS = 10_000;

/**
 * While Blurt mode is on and this IDE is in front, Blurt hands the spoken request to this
 * thread instead of reading the screen, and speaks the agent's reply. One wait at a time; a
 * request becomes a turn, and the next wait starts once its reply has been spoken.
 */
export function useBlurtModeHandoff({
  canStart,
  runs,
  messages,
  onSend,
  onModeChange,
}: {
  readonly canStart: boolean;
  /** Blurt mode turned on or off in Blurt (its X, a shortcut, Home). */
  readonly onModeChange?: (on: boolean) => void;
  readonly runs: readonly OrchestrationV2Run[];
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  readonly onSend: (messageId: MessageId, text: string) => Promise<void>;
}) {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const open = bridge?.openBlurtModeHandoff;
  const turn = bridge?.turnBlurtModeHandoff;
  const close = bridge?.closeBlurtModeHandoff;
  const session = useRef<string | null>(null);
  const connecting = useRef(false);
  const unmounted = useRef(false);
  const [pending, setPending] = useState<{
    turn: string;
    id: MessageId;
    accepted: boolean;
  } | null>(null);
  const reply = pending?.accepted ? getReply(pending.id, runs, messages) : undefined;

  const waitForRequest = useStableCallback(async (id: string) => {
    if (!turn) return;
    while (session.current === id) {
      const result = (await Promise.resolve()
        .then(() => turn({ id, request: { action: "wait" } }))
        .catch(() => null)) ?? { error: "Blurt stopped." };
      if (session.current !== id) return;
      if ("mode" in result) {
        onModeChange?.(result.mode);
        continue;
      }
      if (!("request" in result)) {
        session.current = null;
        return;
      }
      const messageId = newMessageId();
      setPending({ turn: result.turn, id: messageId, accepted: false });
      try {
        await onSend(messageId, result.request);
      } catch {
        setPending(null);
        await Promise.resolve()
          .then(() => turn({ id, request: { action: "failed", turn: result.turn } }))
          .catch(() => {});
        continue;
      }
      if (session.current === id) setPending({ turn: result.turn, id: messageId, accepted: true });
      return;
    }
  });

  const deliverReply = useStableCallback(async (outcome: NonNullable<typeof reply>) => {
    const id = session.current;
    const owed = pending;
    setPending(null);
    if (!id || !turn || !owed) return;
    const request =
      "error" in outcome
        ? { action: "failed" as const, turn: owed.turn }
        : {
            action: "reply" as const,
            turn: owed.turn,
            ...(outcome.text ? { text: outcome.text } : {}),
          };
    await Promise.resolve()
      .then(() => turn({ id, request }))
      .catch(() => {});
    void waitForRequest(id);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the local Blurt connection once this thread can take a turn
  useEffect(() => {
    if (!open || !turn || !close || !canStart || session.current || connecting.current) return;
    let retry: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const connect = async () => {
      connecting.current = true;
      const id = newMessageId();
      const result = (await Promise.resolve()
        .then(() => open(id))
        .catch(() => null)) ?? { error: "Blurt is not running." };
      connecting.current = false;
      if (!unmounted.current && "ok" in result) {
        session.current = id;
        await waitForRequest(id);
      } else if ("ok" in result) {
        void Promise.resolve()
          .then(() => close(id))
          .catch(() => {});
      }
      if (!stopped && !unmounted.current && session.current === null) {
        retry = setTimeout(() => void connect(), RETRY_MS);
      }
    };
    void connect();
    // A turn the thread just started makes it busy: stop retrying, but never hang up on that turn.
    return () => {
      stopped = true;
      clearTimeout(retry);
    };
  }, [open, turn, close, canStart, waitForRequest]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the local Blurt connection when this thread's view goes away
  useEffect(
    () => () => {
      unmounted.current = true;
      const id = session.current;
      session.current = null;
      if (id && close)
        void Promise.resolve()
          .then(() => close(id))
          .catch(() => {});
    },
    [close],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns the completed, matching run to Blurt once
  useEffect(() => {
    if (reply) void deliverReply(reply);
  }, [deliverReply, reply]);
}
