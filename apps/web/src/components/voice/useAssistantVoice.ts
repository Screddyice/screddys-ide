import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  MessageId,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";

import { useStableCallback } from "../../hooks/useStableCallback";
import { resolveThreadDetailRef, useQuietThreadProjection } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { useBlurtModeHandoff } from "../chat/useBlurtModeHandoff";
import { useBlurtModeSwitch } from "../chat/useBlurtModeSwitch";
import { useBlurtVoiceSession } from "../chat/useBlurtVoiceSession";
import type { MissionControlThreadStatus } from "../MissionControl.logic";
import { jarvisAvailability } from "./jarvisVoice.logic";

const EMPTY_RUNS: readonly OrchestrationV2Run[] = [];
const EMPTY_MESSAGES: readonly OrchestrationV2ConversationMessage[] = [];

type AssistantVoiceInput = {
  readonly assistant: EnvironmentThreadShell | undefined;
  readonly assistantStatus: MissionControlThreadStatus | null;
  readonly frame?: (said: string) => string;
};

/**
 * What a voice control needs to give the Texting assistant chat a turn. `frame` turns what you
 * said into the turn the chat receives, such as the Context map adding what it shows; the
 * transcript keeps your own words.
 */
function useAssistantTurns({ assistant, assistantStatus, frame }: AssistantVoiceInput) {
  const ref = assistant ? scopeThreadRef(assistant.environmentId, assistant.id) : null;
  const projection = useQuietThreadProjection(
    resolveThreadDetailRef(ref, { shellExists: ref !== null, waitForShell: false }),
  )?.projection;
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const availability = jarvisAvailability(assistant ? assistantStatus : null);
  const send = useStableCallback(async (messageId: MessageId, said: string) => {
    if (!assistant || !availability.canStart) throw new Error("The assistant is busy.");
    const result = await startThreadTurn({
      environmentId: assistant.environmentId,
      input: {
        threadId: assistant.id,
        message: { messageId, role: "user", text: frame ? frame(said) : said, attachments: [] },
        runtimeMode: assistant.runtimeMode,
        interactionMode: DEFAULT_INTERACTION_MODE,
        dispatchMode: "queue",
      },
    });
    if (result._tag === "Failure") throw new Error("The IDE could not start the voice turn.");
  });
  return {
    availability,
    send,
    runs: projection?.runs ?? EMPTY_RUNS,
    messages: projection?.messages ?? EMPTY_MESSAGES,
  };
}

/** A Blurt voice session with the Texting assistant chat: one spoken turn at a time. */
export function useAssistantVoice(input: AssistantVoiceInput) {
  const { availability, send, runs, messages } = useAssistantTurns(input);
  const voice = useBlurtVoiceSession({
    canStart: availability.canStart,
    needsAttention: availability.needsAttention,
    runs,
    messages,
    onSend: send,
  });
  return { voice, availability };
}

/**
 * Blurt mode, switched from Mission Control. While it is on and the IDE is in front, Blurt
 * hands what you say to the Texting assistant chat and speaks the reply.
 */
export function useAssistantBlurtMode(input: AssistantVoiceInput) {
  const { availability, send, runs, messages } = useAssistantTurns(input);
  const mode = useBlurtModeSwitch();
  useBlurtModeHandoff({
    canStart: availability.canStart,
    runs,
    messages,
    onSend: send,
    onModeChange: mode.announce,
    onTurnEnd: () => void mode.apply(undefined),
  });
  return { mode, availability };
}
