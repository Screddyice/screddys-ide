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

type Answer = { action: "reply"; turn: string; text?: string } | { action: "failed"; turn: string };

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
  onTurnEnd,
}: {
  readonly canStart: boolean;
  /** Blurt mode turned on or off in Blurt (its X, a shortcut, Home). */
  readonly onModeChange?: (on: boolean) => void;
  /** A handed-over turn ended. Blurt mode may have switched while nobody here was waiting. */
  readonly onTurnEnd?: () => void;
  readonly runs: readonly OrchestrationV2Run[];
  readonly messages: readonly OrchestrationV2ConversationMessage[];
  /** Starts a turn, or answers by itself with words for Blurt to say. */
  readonly onSend: (messageId: MessageId, text: string) => Promise<void | { spoken: string }>;
}) {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const open = bridge?.openBlurtModeHandoff;
  const turn = bridge?.turnBlurtModeHandoff;
  const close = bridge?.closeBlurtModeHandoff;
  const session = useRef<string | null>(null);
  const connecting = useRef(false);
  const unmounted = useRef(false);
  const replying = useRef(false);
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [ready, setReady] = useState(true);
  const [pending, setPending] = useState<{
    turn: string;
    id: MessageId;
    accepted: boolean;
  } | null>(null);
  const reply = pending?.accepted ? getReply(pending.id, runs, messages) : undefined;

  // Closes a connection and, while this view is open, tries again later.
  const drop = useStableCallback((id: string | null) => {
    if (id && close)
      void Promise.resolve()
        .then(() => close(id))
        .catch(() => {});
    if (session.current === id) session.current = null;
    clearTimeout(retry.current);
    if (unmounted.current) return;
    setReady(false);
    retry.current = setTimeout(() => setReady(true), RETRY_MS);
  });

  // Ends a turn, which lasts as long as Blurt speaks. False when the view closed meanwhile.
  const answer = useStableCallback(async (id: string, request: Answer) => {
    replying.current = true;
    await Promise.resolve()
      .then(() => turn?.({ id, request }))
      .catch(() => {});
    replying.current = false;
    if (unmounted.current) drop(id);
    return !unmounted.current;
  });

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
        drop(id);
        return;
      }
      const messageId = newMessageId();
      setPending({ turn: result.turn, id: messageId, accepted: false });
      try {
        const answered = await onSend(messageId, result.request);
        if (answered) {
          setPending(null);
          if (!(await answer(id, { action: "reply", turn: result.turn, text: answered.spoken })))
            return;
          onTurnEnd?.();
          continue;
        }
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
    if (!(await answer(id, request))) return;
    void waitForRequest(id);
    onTurnEnd?.();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the local Blurt connection once this thread can take a turn; never hangs up on the turn that makes it busy
  useEffect(() => {
    if (!open || !turn || !close || !canStart || !ready) return;
    if (session.current || connecting.current) return;
    connecting.current = true;
    const connect = async () => {
      const id = newMessageId();
      const result = (await Promise.resolve()
        .then(() => open(id))
        .catch(() => null)) ?? { error: "Blurt is not running." };
      connecting.current = false;
      if (!("ok" in result)) drop(null);
      else if (unmounted.current) drop(id);
      else {
        session.current = id;
        await waitForRequest(id);
      }
    };
    void connect();
  }, [open, turn, close, canStart, ready, drop, waitForRequest]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the local Blurt connection when this thread's view goes away
  useEffect(() => {
    unmounted.current = false;
    return () => {
      unmounted.current = true;
      // Leaving the chat must not cut off the answer Blurt is speaking.
      if (!replying.current) drop(session.current);
    };
  }, [drop]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- returns the completed, matching run to Blurt once
  useEffect(() => {
    if (reply) void deliverReply(reply);
  }, [deliverReply, reply]);
}
