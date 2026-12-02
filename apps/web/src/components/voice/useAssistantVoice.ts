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
import { useBlurtVoiceSession } from "../chat/useBlurtVoiceSession";
import type { MissionControlThreadStatus } from "../MissionControl.logic";
import { jarvisAvailability } from "./jarvisVoice.logic";

const EMPTY_RUNS: readonly OrchestrationV2Run[] = [];
const EMPTY_MESSAGES: readonly OrchestrationV2ConversationMessage[] = [];

/**
 * A Blurt voice session with the Texting assistant chat. `frame` turns what you said into the
 * turn the chat receives, such as the Context map adding what it shows; the transcript keeps
 * your own words.
 */
export function useAssistantVoice({
  assistant,
  assistantStatus,
  frame,
}: {
  readonly assistant: EnvironmentThreadShell | undefined;
  readonly assistantStatus: MissionControlThreadStatus | null;
  readonly frame?: (said: string) => string;
}) {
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

  const voice = useBlurtVoiceSession({
    canStart: availability.canStart,
    needsAttention: availability.needsAttention,
    runs: projection?.runs ?? EMPTY_RUNS,
    messages: projection?.messages ?? EMPTY_MESSAGES,
    onSend: send,
  });
  return { voice, availability };
}
