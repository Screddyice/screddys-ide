import type { SwarmModelFamily } from "@t3tools/contracts";
import {
  buildSwarmView,
  formatSwarmRate,
  formatTokensPerSecond,
  SWARM_FAMILY_LABELS,
  swarmBurnLevel,
  swarmModelFamily,
  type SwarmView,
  type SwarmViewAgent,
} from "@t3tools/shared/agentSwarm";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { TriangleAlertIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useSwarmSnapshot } from "../../state/swarm";
import { runningSwarmThreads } from "./agentSwarm.logic";
import { SwarmModelIcon } from "./SwarmModelIcon";

/** A live dot; the ring pulses only while tokens are flowing. */
function PulseDot({
  active,
  className,
}: {
  readonly active: boolean;
  readonly className?: string;
}) {
  return (
    <span className={cn("relative inline-flex size-2 shrink-0", className)} aria-hidden="true">
      {active ? (
        <span className="absolute inline-flex size-full rounded-full bg-success opacity-60 motion-safe:animate-ping" />
      ) : null}
      <span
        className={cn(
          "relative inline-flex size-2 rounded-full",
          active ? "bg-success" : "bg-muted-foreground/50",
        )}
      />
    </span>
  );
}

/** Animated fill on a log scale, with a moving sheen while anything is generating. */
function BurnMeter({
  rate,
  className,
}: {
  readonly rate: number | null;
  readonly className?: string;
}) {
  const level = swarmBurnLevel(rate);
  return (
    <span
      className={cn("relative block h-1.5 overflow-hidden rounded-full bg-muted", className)}
      role="meter"
      aria-label="Token burn"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(level * 100)}
    >
      <span
        className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-warning to-destructive transition-[width] duration-700 ease-out"
        style={{ width: `${Math.max(level * 100, level > 0 ? 4 : 0)}%` }}
      >
        {level > 0 ? (
          <span className="swarm-sheen absolute inset-0 bg-gradient-to-r from-transparent via-background/50 to-transparent" />
        ) : null}
      </span>
    </span>
  );
}

function familiesOf(view: SwarmView): Array<{ family: SwarmModelFamily; count: number }> {
  const counts = new Map<SwarmModelFamily, number>();
  for (const agent of view.agents) {
    // A just-finished agent still adds to the rate, but the badges count running agents only.
    if (agent.finishing) continue;
    counts.set(agent.family, (counts.get(agent.family) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([family, count]) => ({ family, count }))
    .sort((a, b) => b.count - a.count);
}

function Figure({ label, value, detail }: { label: string; value: string; detail?: string }) {
  return (
    <div className="flex min-w-0 flex-col">
      <span className="text-3xs font-medium tracking-wide text-muted-foreground uppercase">
        {label}
      </span>
      <span className="truncate text-base font-semibold text-foreground tabular-nums">{value}</span>
      {detail ? (
        <span className="truncate text-2xs text-muted-foreground tabular-nums">{detail}</span>
      ) : null}
    </div>
  );
}

function AgentRow({ agent }: { readonly agent: SwarmViewAgent }) {
  const flowing = !agent.finishing && (agent.outputTokensPerSecond ?? 0) > 0;
  const content = (
    <>
      <span className="relative flex size-7 shrink-0 items-center justify-center rounded-lg border border-border bg-background">
        {flowing ? (
          <span className="absolute inset-0 rounded-lg ring-2 ring-success/50 motion-safe:animate-pulse" />
        ) : null}
        <SwarmModelIcon family={agent.family} className="size-4" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-xs font-medium text-foreground" dir="auto">
            {agent.label}
          </span>
          {agent.isSubagent ? (
            <span className="shrink-0 rounded bg-muted px-1 text-3xs text-muted-foreground">
              sub
            </span>
          ) : null}
          {agent.finishing ? (
            <span className="shrink-0 rounded bg-muted px-1 text-3xs text-muted-foreground">
              just finished
            </span>
          ) : null}
        </span>
        <span className="block truncate text-2xs text-muted-foreground">
          {agent.harness}
          {agent.model ? ` · ${agent.model}` : ""}
          {agent.origin === "thread" ? " · in Screddy" : ""}
        </span>
      </span>
      <span className="shrink-0 text-right tabular-nums">
        <span
          className={cn(
            "block text-xs font-medium",
            flowing ? "text-foreground" : "text-muted-foreground",
          )}
        >
          {formatTokensPerSecond(agent.outputTokensPerSecond)}
        </span>
        <span className="block text-2xs text-muted-foreground">
          {agent.sessionTokens === null
            ? "tokens n/a"
            : `${formatTokens(agent.sessionTokens)} total`}
        </span>
      </span>
    </>
  );
  const className = "flex items-center gap-2.5 rounded-lg px-2 py-1.5";
  return (
    <li>
      {agent.thread ? (
        <Link
          to="/$environmentId/$threadId"
          params={{ environmentId: agent.thread.environmentId, threadId: agent.thread.threadId }}
          className={cn(className, "hover:bg-accent/60 focus-visible:bg-accent/60 outline-none")}
        >
          {content}
        </Link>
      ) : (
        <div className={className}>{content}</div>
      )}
    </li>
  );
}

/** One maker mark per running model family, with a count badge when more than one runs. */
function ModelLogos({ view }: { readonly view: SwarmView }) {
  const families = familiesOf(view);
  if (families.length === 0) return null;
  return (
    <ul className="ml-1 flex items-center gap-1" aria-label="Running models">
      {families.map(({ family, count }) => (
        <li
          key={family}
          className="relative flex size-6 items-center justify-center rounded-full border border-border bg-background"
          aria-label={`${SWARM_FAMILY_LABELS[family]} ×${count}`}
        >
          <SwarmModelIcon family={family} className="size-3.5" />
          {count > 1 ? (
            <span className="absolute -right-1 -bottom-1 min-w-3.5 rounded-full bg-foreground px-0.5 text-center text-4xs leading-3.5 font-semibold text-background">
              {count}
            </span>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/** Live swarm data shared by the sidebar readout and the Agent Swarm page. */
export function useAgentSwarm() {
  const environmentId = usePrimaryEnvironmentId();
  const { snapshot, failed } = useSwarmSnapshot(environmentId);
  const threads = runningSwarmThreads(useThreadShells());
  return { view: buildSwarmView(snapshot, threads), routes: snapshot?.routes ?? [], failed };
}

/** The full swarm: totals, burn meter, models, every agent, recent routes and gaps in the data. */
export function AgentSwarmView({
  view,
  routes,
  failed,
}: {
  readonly view: SwarmView;
  readonly routes: ReadonlyArray<{ at: string; model: string; taskClass: string | null }>;
  readonly failed: boolean;
}) {
  const windowSeconds = view.windowMs === null ? null : Math.round(view.windowMs / 1000);
  return (
    <section
      className="w-full max-w-3xl overflow-hidden rounded-xl border border-border bg-card text-card-foreground"
      aria-label="Agent swarm"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <PulseDot active={(view.outputTokensPerSecond ?? 0) > 0} />
        <span className="text-sm font-semibold">Agent Swarm</span>
        <ModelLogos view={view} />
        <span className="ml-auto text-2xs text-muted-foreground">live · every 2s</span>
      </div>
      <div className="grid grid-cols-3 gap-3 px-3 pt-3">
        <Figure
          label="Running"
          value={String(view.running)}
          detail={
            view.subagents > 0
              ? `${view.subagents} subagent${view.subagents === 1 ? "" : "s"}`
              : "no subagents"
          }
        />
        <Figure
          label="Output"
          value={formatSwarmRate(view.rateStatus, view.outputTokensPerSecond)}
          detail={
            view.burnTokensPerSecond === null
              ? "burn n/a"
              : `${formatTokensPerSecond(view.burnTokensPerSecond)} burn`
          }
        />
        <Figure
          label="Session"
          value={view.sessionTokens === null ? "n/a" : formatTokens(view.sessionTokens)}
          detail={`${view.measuredAgents}/${view.running} measured`}
        />
      </div>
      <BurnMeter rate={view.outputTokensPerSecond} className="mx-3 mt-3" />
      {view.groups.length > 0 ? (
        <ul className="flex flex-wrap gap-1.5 px-3 pt-3" aria-label="Running models">
          {view.groups.map((group) => (
            <li
              key={`${group.family}:${group.model ?? ""}`}
              className="flex items-center gap-1 rounded-full border border-border bg-background py-0.5 pr-2 pl-1 text-2xs"
            >
              <SwarmModelIcon family={group.family} className="size-3.5" />
              <span className="max-w-[140px] truncate text-foreground">
                {group.model ?? SWARM_FAMILY_LABELS[group.family]}
              </span>
              <span className="text-muted-foreground tabular-nums">×{group.count}</span>
            </li>
          ))}
        </ul>
      ) : null}
      {view.agents.length > 0 ? (
        <ul className="mt-2 px-1 pb-1">
          {view.agents.map((agent) => (
            <AgentRow key={agent.key} agent={agent} />
          ))}
        </ul>
      ) : (
        <p className="px-3 py-6 text-center text-xs text-muted-foreground">
          No agents are running right now.
        </p>
      )}
      {routes.length > 0 ? (
        <div className="border-t border-border px-3 py-2">
          <div className="mb-1 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
            Routed recently
          </div>
          <ul className="flex flex-col gap-0.5">
            {routes.slice(0, 8).map((route) => (
              <li key={`${route.at}:${route.model}`} className="flex items-center gap-1.5 text-2xs">
                <SwarmModelIcon family={swarmModelFamily(null, route.model)} className="size-3" />
                <span className="truncate text-foreground">{route.model}</span>
                {route.taskClass ? (
                  <span className="truncate text-muted-foreground">· {route.taskClass}</span>
                ) : null}
                <span className="ml-auto shrink-0 text-muted-foreground tabular-nums">
                  {new Date(route.at).toLocaleTimeString([], {
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {failed || view.unavailableSources.length > 0 || !view.serverReported ? (
        <ul className="flex flex-col gap-1 border-t border-border px-3 py-2 text-2xs text-warning-foreground">
          {failed || !view.serverReported ? (
            <li className="flex gap-1.5">
              <TriangleAlertIcon className="mt-px size-3 shrink-0" aria-hidden="true" />
              Agents outside Screddy are unavailable: the local server did not answer.
            </li>
          ) : null}
          {view.unavailableSources.map((source) => (
            <li key={source.id} className="flex gap-1.5">
              <TriangleAlertIcon className="mt-px size-3 shrink-0" aria-hidden="true" />
              {source.detail ?? `${source.id} is unavailable.`}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="border-t border-border px-3 py-1.5 text-3xs text-muted-foreground">
        {view.rateSource === "tokenMonitor"
          ? "Output rate is Token Monitor's live tok/s and includes Cursor and Grok Bot."
          : `Output rate adds per agent over the last ${windowSeconds ?? 30}s. An empty window is not counted as zero.`}
      </p>
    </section>
  );
}

/**
 * The sidebar's Agent Swarm row: the label, and under it how many agents run and how fast tokens
 * burn. Model logos live on the Agent Swarm page so the row stays uncrowded.
 */
export function AgentSwarmRowLabel({ view }: { readonly view: SwarmView }) {
  if (view.running === 0) return <span className="min-w-0 truncate">Agent Swarm</span>;
  const flowing = (view.outputTokensPerSecond ?? 0) > 0;
  return (
    <span className="flex min-w-0 flex-col">
      <span className="truncate">Agent Swarm</span>
      <span className="flex min-w-0 items-center gap-1 text-2xs font-normal text-muted-foreground tabular-nums">
        <PulseDot active={flowing} className="size-1.5" />
        <span className="truncate">
          {view.running} {view.running === 1 ? "agent" : "agents"} running
          {` · ${formatSwarmRate(view.rateStatus, view.outputTokensPerSecond)}`}
        </span>
      </span>
    </span>
  );
}
