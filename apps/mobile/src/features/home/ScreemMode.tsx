import { useEffect, useRef, useState } from "react";
import { Modal, View, Pressable, ScrollView, Text, AppState, Image } from "react-native";
import { requireOptionalNativeModule } from "expo";
import { MessageId } from "@t3tools/contracts";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { SCREEM_MARK_SOURCE } from "../../components/brandAssets";
import { uuidv4 } from "../../lib/uuid";
import { useNavigationThreadShells } from "../../state/entities";
import { useThreadProjection } from "../../state/use-thread-detail";
import { useAtomCommand } from "../../state/use-atom-command";
import { threadEnvironment } from "../../state/threads";
import { useVoiceInputController } from "../voice-input/useVoiceInputController";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import type { ContextInput } from "./buildMissionContext";
import type { DesktopSnapshot } from "./desktopSnapshot";
import { voiceReply, localAnswer } from "./screemVoice";

const speech = requireOptionalNativeModule<{
  speakReply?: (text: string) => Promise<void>;
  stopReply?: () => Promise<void>;
}>("T3VoiceTranscription");
const muted = { color: "#bccbdd", fontSize: 14 };
const bright = { color: "white", fontSize: 17, lineHeight: 25 };
const owner = "mission-screem";
function silence() {
  void speech?.stopReply?.().catch(() => {});
}
function Button({
  label,
  press,
  disabled = false,
}: {
  label: string;
  press: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={press}
      style={{
        minHeight: 48,
        paddingHorizontal: 16,
        borderRadius: 22,
        backgroundColor: "#183449",
        opacity: disabled ? 0.5 : 1,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: "#92f4cf", fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}
type Props = {
  environments: ContextInput["environments"];
  snapshot: DesktopSnapshot | null;
  close: () => void;
  onThread: (t: ContextInput["threads"][number]) => void;
};
export function ScreemMode(props: Props) {
  const threads = useNavigationThreadShells();
  const [target] = useState(
    () =>
      threads
        .filter(
          (t) =>
            t.title === "Texting assistant" &&
            t.archivedAt === null &&
            t.deletedAt === null &&
            props.environments.some((e) => e.environmentId === t.environmentId),
        )
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0],
  );
  const assistant =
    target &&
    threads.find(
      (t) =>
        t.environmentId === target.environmentId &&
        t.id === target.id &&
        t.archivedAt === null &&
        t.deletedAt === null &&
        t.title === target.title,
    );
  const host = props.environments.find((e) => e.environmentId === target?.environmentId);
  return (
    <Modal visible presentationStyle="pageSheet" onRequestClose={props.close}>
      <View style={{ flex: 1, backgroundColor: "#081425", paddingTop: 24 }}>
        <ScrollView contentContainerStyle={{ padding: 24, gap: 16 }}>
          <Button label="Close Screem" press={props.close} />
          <Image
            source={SCREEM_MARK_SOURCE}
            style={{ width: 82, height: 82, alignSelf: "center" }}
          />
          <Text
            style={{
              ...bright,
              fontSize: 22,
              lineHeight: 30,
              textAlign: "center",
              fontWeight: "600",
            }}
          >
            Screem
          </Text>
          <VoiceTurn {...props} assistant={host ? assistant : undefined} host={host?.label} />
        </ScrollView>
      </View>
    </Modal>
  );
}
function VoiceTurn({
  assistant,
  host,
  close,
  snapshot,
  onThread,
}: Props & { assistant: EnvironmentThreadShell | undefined; host: string | undefined }) {
  const { session } = useGlobalVoiceInput();
  const start = useAtomCommand(threadEnvironment.startTurn, { reportFailure: false });
  const detail = useThreadProjection({
    threadId: assistant?.id ?? null,
    environmentId: assistant?.environmentId ?? null,
  });
  const projection = detail?.projection;
  const [text, setText] = useState("");
  const [id, setId] = useState<MessageId | null>(null);
  const [local, setLocal] = useState<string | null>(null);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const answer =
    local ?? (id && projection ? voiceReply(id, projection.runs, projection.messages) : null);
  const pending = !!id && !answer;
  const attention = assistant?.hasPendingApprovals || assistant?.hasPendingUserInput;
  const busy = assistant && threadRuntimeIsActive(assistant.runtime);
  const voice = useVoiceInputController({
    ownerKey: owner,
    label: "Screem",
    readDraftMessage: () => "",
    subscribeToDraftChanges: () => () => {},
    selection: { start: 0, end: 0 },
    onChangeDraftMessage: setText,
    onChangeSelection: () => {},
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- End audio when the sheet leaves the foreground.
  useEffect(() => {
    const stop = () => {
      session.cancel(owner);
      silence();
    };
    const listener = AppState.addEventListener("change", (s) => {
      if (s !== "active") stop();
    });
    return () => {
      listener.remove();
      stop();
    };
  }, [session]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only speak the completed reply to this sheet's own request.
  useEffect(() => {
    if (answer && AppState.currentState === "active")
      void speech?.speakReply?.(answer.slice(0, 8000)).catch(() => {});
  }, [answer]);
  const localReply = localAnswer(text, snapshot);
  const send = async () => {
    if (!text.trim() || pending || sending.current) return;
    if (localReply) {
      setLocal(localReply);
      return;
    }
    if (!assistant || attention || busy) return;
    sending.current = true;
    const messageId = MessageId.make(uuidv4());
    setId(messageId);
    try {
      const result = await start({
        environmentId: assistant.environmentId,
        input: {
          threadId: assistant.id,
          message: {
            messageId,
            role: "user",
            text:
              "Screem voice request. Answer briefly for speech. Use only relevant authorized connections. Respect existing permissions and confirmations.\n" +
              text.trim(),
            attachments: [],
          },
          runtimeMode: assistant.runtimeMode,
          interactionMode: "default",
          dispatchMode: "queue",
        },
      });
      if (result._tag === "Failure") {
        setId(null);
        setError("Could not confirm delivery. Check the assistant thread before retrying.");
      }
    } catch {
      setId(null);
      setError("Could not confirm delivery. Check the assistant thread before retrying.");
    }
    sending.current = false;
  };
  return (
    <>
      <Text style={muted}>
        {assistant
          ? host + " · Texting assistant · " + assistant.runtimeMode
          : "Connect to a machine with a Texting assistant thread to ask connected questions."}
      </Text>
      <Text style={bright}>
        Ask about your connections or describe a task. Review your words before sending.
      </Text>
      {snapshot ? (
        <Text style={muted}>
          Say “Read my priorities”, “Read my tasks” or “Read my health summary” for a local answer.
        </Text>
      ) : null}
      {!voice.isAvailable && !voice.isBusy ? (
        <Text style={muted}>Check Voice settings or finish the other recording first.</Text>
      ) : null}
      {voice.state.error || error ? <Text style={muted}>{voice.state.error || error}</Text> : null}
      {text ? <Text style={bright}>{text}</Text> : null}
      {attention || busy ? (
        <Text style={muted}>
          {attention ? "The assistant needs your input." : "The assistant is working."}
        </Text>
      ) : null}
      {pending ? (
        <Text style={muted}>
          {assistant
            ? "Waiting for your reply…"
            : "Connection lost. Check the thread when it reconnects."}
        </Text>
      ) : null}
      {answer ? (
        <>
          <Text selectable style={bright}>
            {answer}
          </Text>
          {speech?.stopReply ? <Button label="Stop speaking" press={silence} /> : null}
        </>
      ) : null}
      {voice.isBusy ? (
        <>
          <Button
            label={voice.state.phase === "recording" ? "Finish recording" : "Processing…"}
            press={voice.stop}
            disabled={voice.state.phase !== "recording"}
          />
          <Button label="Cancel recording" press={() => session.cancel(owner)} />
        </>
      ) : !pending ? (
        <>
          {text && !answer ? (
            <Button
              label={localReply ? "Read on device" : "Send to assistant"}
              disabled={!localReply && (!assistant || !!attention || !!busy)}
              press={() => void send()}
            />
          ) : null}
          <Button
            label={text ? "Record again" : "Start speaking"}
            disabled={!voice.isAvailable}
            press={() => {
              silence();
              setText("");
              setId(null);
              setLocal(null);
              setError("");
              voice.start();
            }}
          />
        </>
      ) : null}
      {assistant ? (
        <Button
          label="Open assistant thread"
          press={() => {
            close();
            onThread(assistant);
          }}
        />
      ) : null}
    </>
  );
}
