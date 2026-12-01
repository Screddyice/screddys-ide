import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type {
  MessageId,
  MissionControlItem,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
} from "@t3tools/contracts";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { resolveThreadDetailRef, useQuietThreadProjection } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useBlurtVoiceSession } from "../chat/useBlurtVoiceSession";
import { useLiveTokenUsage } from "../desktop/useLiveTokenUsage";
import type { MissionControlThreadStatus } from "../MissionControl.logic";
import { JarvisCore } from "./JarvisCore";
import { jarvisAvailability } from "./jarvisVoice.logic";

const EMPTY_RUNS: readonly OrchestrationV2Run[] = [];
const EMPTY_MESSAGES: readonly OrchestrationV2ConversationMessage[] = [];
const PANEL_ROWS = 3;

function Panel({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section aria-label={title} className="min-w-0 rounded-xl border border-border bg-card">
      <h2 className="border-b border-border px-4 py-2.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
        {title}
      </h2>
      <div className="px-4 py-3 text-sm">{children}</div>
    </section>
  );
}

function Rows({ rows, empty }: { readonly rows: readonly string[]; readonly empty: string }) {
  if (rows.length === 0) return <p className="text-muted-foreground">{empty}</p>;
  return (
    <ul className="space-y-1.5">
      {rows.map((row, index) => (
        // oxlint-disable-next-line react/no-array-index-key -- titles can repeat; order is stable for one render
        <li key={index} className="truncate" dir="auto">
          {row}
        </li>
      ))}
    </ul>
  );
}

function UsagePanel() {
  const { snapshot, rate } = useLiveTokenUsage();
  return (
    <Panel title="Usage">
      {snapshot ? (
        <p>
          <span className="font-mono text-lg font-medium">
            {formatTokens(snapshot.today.totalTokens)}
          </span>{" "}
          <span className="text-muted-foreground">tokens today</span>
          <br />
          <span className="text-muted-foreground">
            {rate === null ? "Measuring throughput…" : `${formatTokens(rate)} tokens/min`}
          </span>
        </p>
      ) : (
        <p className="text-muted-foreground">No usage report yet.</p>
      )}
    </Panel>
  );
}

function PrioritiesPanel() {
  const bridge = typeof window === "undefined" ? undefined : window.desktopBridge;
  const [items, setItems] = useState<readonly MissionControlItem[] | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the desktop's cached priorities feed once and drops the answer after unmount
  useEffect(() => {
    if (!bridge?.getMissionControl) return;
    let active = true;
    void bridge.getMissionControl({ view: "priorities", refresh: false }).then(
      (data) => {
        if (active) setItems(data.items);
      },
      () => {
        if (active) setItems([]);
      },
    );
    return () => {
      active = false;
    };
  }, [bridge]);
  return (
    <Panel title="Priorities">
      {items === null ? (
        <p className="text-muted-foreground">
          {bridge?.getMissionControl ? "Loading…" : "Priorities need the desktop app."}
        </p>
      ) : (
        <Rows rows={items.slice(0, PANEL_ROWS).map((item) => item.title)} empty="Nothing urgent." />
      )}
    </Panel>
  );
}

/**
 * Mission Control's voice view: the Jarvis core in the middle, talking to the Texting assistant
 * chat through Blurt, with usage, agents, priorities and the transcript around it.
 */
export function MissionControlJarvis({
  assistant,
  assistantStatus,
  running,
  attention,
  listenRequest = 0,
}: {
  readonly assistant: EnvironmentThreadShell | undefined;
  readonly assistantStatus: MissionControlThreadStatus | null;
  readonly running: readonly string[];
  readonly attention: readonly string[];
  /** Bumped by the Context map's centre: start listening once per bump when voice is free. */
  readonly listenRequest?: number;
}) {
  const ref = assistant ? scopeThreadRef(assistant.environmentId, assistant.id) : null;
  const projection = useQuietThreadProjection(
    resolveThreadDetailRef(ref, { shellExists: ref !== null, waitForShell: false }),
  )?.projection;
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });
  const availability = jarvisAvailability(assistant ? assistantStatus : null);

  const send = useStableCallback(async (messageId: MessageId, text: string) => {
    if (!assistant || !availability.canStart) throw new Error("The assistant is busy.");
    const result = await startThreadTurn({
      environmentId: assistant.environmentId,
      input: {
        threadId: assistant.id,
        message: { messageId, role: "user", text, attachments: [] },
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

  const handledRequest = useRef(0);
  const canListen = voice.available && !voice.phase && availability.canStart;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts the Blurt voice session once when the Context map's centre asks for it
  useEffect(() => {
    if (listenRequest === handledRequest.current || !canListen) return;
    handledRequest.current = listenRequest;
    voice.toggle(false);
  }, [listenRequest, canListen, voice]);

  const model = assistant?.modelSelection.model;
  const title = (assistant?.modelSelection.instanceId ?? "Jarvis").toUpperCase();
  const status = voice.error ?? availability.note;

  return (
    <div className="grid min-w-0 items-center gap-5 @3xl:grid-cols-[minmax(0,1fr)_minmax(0,1.6fr)_minmax(0,1fr)]">
      <div className="grid min-w-0 gap-4 @3xl:order-1">
        <UsagePanel />
        <Panel title="Agents">
          <p className="mb-2 text-muted-foreground">
            <span className="font-mono text-foreground">{running.length}</span> running ·{" "}
            <span className="font-mono text-foreground">{attention.length}</span> need you
          </p>
          <Rows rows={running.slice(0, PANEL_ROWS)} empty="Nothing is running." />
        </Panel>
      </div>

      <div className="flex min-w-0 flex-col items-center gap-3 @3xl:order-2">
        <JarvisCore
          phase={voice.phase}
          title={title}
          subtitle={model ? `Texting assistant · ${model}` : "Texting assistant"}
          disabled={!voice.available || (!voice.phase && !availability.canStart)}
          onPress={() => voice.toggle(false)}
        />
        <p
          role={voice.error ? "alert" : "status"}
          className="text-center text-xs text-muted-foreground"
        >
          {voice.available ? status : "Voice mode needs Blurt on macOS."}
        </p>
        {voice.phase === "paused" && availability.canStart ? (
          <button
            type="button"
            className="text-xs text-primary underline-offset-4 hover:underline"
            onClick={voice.resume}
          >
            Resume listening
          </button>
        ) : null}
      </div>

      <div className="grid min-w-0 gap-4 @3xl:order-3">
        <PrioritiesPanel />
        <Panel title="Transcript">
          {voice.heard || voice.spoke ? (
            <dl className="space-y-2">
              {voice.heard ? (
                <div>
                  <dt className="text-xs text-muted-foreground">You</dt>
                  <dd dir="auto">{voice.heard}</dd>
                </div>
              ) : null}
              {voice.spoke ? (
                <div>
                  <dt className="text-xs text-muted-foreground">Assistant</dt>
                  <dd className="line-clamp-6" dir="auto">
                    {voice.spoke}
                  </dd>
                </div>
              ) : null}
            </dl>
          ) : (
            <p className="text-muted-foreground">What you say and hear shows up here.</p>
          )}
        </Panel>
      </div>
    </div>
  );
}
