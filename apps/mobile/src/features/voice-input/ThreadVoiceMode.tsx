import { useAtomValue } from "@effect/atom-react";
import { useLayoutEffect, useRef, useState } from "react";
import { AppState, Image, ScrollView, Text, View } from "react-native";
import { MessageId, type ThreadVoiceProvider } from "@t3tools/contracts";
import {
  type EnvironmentThreadShell,
  threadRuntimeIsActive,
} from "@t3tools/client-runtime/state/shell";
import {
  getEnvironmentSpeechStreamUrl,
  startThreadVoice,
  voiceName,
  voiceDisclosure,
  type ThreadVoicePhase,
  type ThreadVoiceSession,
} from "@t3tools/client-runtime/voice-input";
import { SCREEM_MARK_SOURCE } from "../../components/brandAssets";
import { uuidv4 } from "../../lib/uuid";
import { useThreadProjection } from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadEnvironment } from "../../state/threads";
import { nativeThreadVoice } from "./nativeThreadVoice";
import { cloudVoiceConnectionAtom, runSpeech } from "./voiceDestination";
import { Button, bright, muted, title, panel, ScreemVoiceSheet } from "./ScreemVoiceSheet";

export function ThreadVoiceMode({
  thread,
  provider,
  host,
  busy,
  close,
}: {
  thread: EnvironmentThreadShell;
  provider: ThreadVoiceProvider;
  host: string | null;
  busy: boolean;
  close: () => void;
}) {
  const connection = useAtomValue(cloudVoiceConnectionAtom(thread.environmentId));
  const start = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const projection = useThreadProjection({
    threadId: thread.id,
    environmentId: thread.environmentId,
  })?.projection;
  const session = useRef<ThreadVoiceSession | null>(null);
  const [phase, setPhase] = useState<ThreadVoicePhase | null>(null);
  const [error, setError] = useState<string>();
  const [question, setQuestion] = useState("");
  const [reply, setReply] = useState("");
  const attention = thread.hasPendingApprovals || thread.hasPendingUserInput;
  const blocked =
    attention || busy || threadRuntimeIsActive(thread.runtime) || !connection || !projection;
  const permitted = useRef(false);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- server projection owns the result, permissions and pending approvals
  useLayoutEffect(() => {
    permitted.current = !blocked;
    if (!connection || !projection || attention) session.current?.end();
    else session.current?.update(projection.runs, projection.messages);
  }, [blocked, attention, connection, projection]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release audio on background, server replacement and sheet dismissal
  useLayoutEffect(() => {
    if (!connection) return;
    const stop = () => session.current?.end();
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") stop();
    });
    return () => {
      subscription.remove();
      stop();
    };
  }, [connection]);
  const leave = () => {
    session.current?.end();
    close();
  };
  const begin = () => {
    if (!permitted.current || !connection || session.current) return;
    setError(undefined);
    setQuestion("");
    setReply("");
    const canSend = () => permitted.current && AppState.currentState === "active";
    session.current = startThreadVoice({
      provider,
      device: nativeThreadVoice,
      canSend,
      connect: (signal) => runSpeech(getEnvironmentSpeechStreamUrl(connection), signal, canSend),
      onPhase: (next, text) => {
        setPhase(next);
        if (next === "Working") {
          setQuestion(text ?? "");
          setReply("");
        }
        if (next === "Speaking") setReply(text ?? "");
      },
      onEnd: (reason) => {
        session.current = null;
        setPhase(null);
        setError(reason);
      },
      submit: async (text) => {
        const messageId = MessageId.make(uuidv4());
        const result = await start({
          environmentId: thread.environmentId,
          input: {
            threadId: thread.id,
            message: { messageId, role: "user", text, attachments: [] },
            modelSelection: thread.modelSelection,
            runtimeMode: thread.runtimeMode,
            interactionMode: "default",
            dispatchMode: "queue",
          },
        });
        if (result._tag === "Failure") throw new Error("Could not confirm voice turn");
        return { id: messageId };
      },
    });
  };
  return (
    <ScreemVoiceSheet close={leave}>
      <View style={{ padding: 18, gap: 10 }}>
        <Button label={phase ? "Stop voice" : "Back to thread"} press={leave} />
      </View>
      <ScrollView contentContainerStyle={{ padding: 20, gap: 18 }}>
        <View style={{ alignItems: "center", gap: 12 }}>
          <Image source={SCREEM_MARK_SOURCE} style={{ width: 84, height: 84 }} />
          <Text accessibilityLiveRegion="polite" style={title}>
            {voiceName(provider)}
            {phase ? " · " + phase : ""}
          </Text>
          <Text style={bright}>{thread.title}</Text>
          <Text style={muted}>
            {host ?? "Connected server"} · {thread.modelSelection.model} · {thread.runtimeMode}
          </Text>
        </View>
        {!phase ? (
          <View style={panel}>
            <Text style={bright}>{voiceDisclosure(provider)}</Text>
            <Text style={muted}>
              Speak after listening starts. Say “stop session” to finish. Submitted work continues.
            </Text>
            {attention ? (
              <Button label="Review request in thread" press={leave} />
            ) : !connection ? (
              <Text style={muted}>
                Voice is unavailable on this server. Check the connection and Voice settings.
              </Text>
            ) : (
              <Button
                label={blocked ? "Waiting for thread" : "Start listening"}
                disabled={blocked}
                press={begin}
              />
            )}
          </View>
        ) : null}
        {error ? (
          <Text accessibilityRole="alert" style={{ ...muted, color: "#ffb9ad" }}>
            {error}
          </Text>
        ) : null}
        {question ? (
          <View style={panel}>
            <Text style={muted}>You</Text>
            <Text selectable style={bright}>
              {question}
            </Text>
          </View>
        ) : null}
        {reply ? (
          <View style={panel}>
            <Text style={muted}>Thread reply</Text>
            <Text selectable style={bright}>
              {reply}
            </Text>
          </View>
        ) : null}
      </ScrollView>
    </ScreemVoiceSheet>
  );
}
