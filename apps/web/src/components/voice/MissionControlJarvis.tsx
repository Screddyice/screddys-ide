import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { MissionControlItem } from "@t3tools/contracts";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { useEffect, useState, type ReactNode } from "react";

import { useLiveTokenUsage } from "../desktop/useLiveTokenUsage";
import type { MissionControlThreadStatus } from "../MissionControl.logic";
import { JarvisCore } from "./JarvisCore";
import { useAssistantVoice } from "./useAssistantVoice";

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
}: {
  readonly assistant: EnvironmentThreadShell | undefined;
  readonly assistantStatus: MissionControlThreadStatus | null;
  readonly running: readonly string[];
  readonly attention: readonly string[];
}) {
  const { voice, availability } = useAssistantVoice({ assistant, assistantStatus });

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
