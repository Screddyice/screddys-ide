import type { SwarmModelFamily } from "@t3tools/contracts";
import {
  buildSwarmView,
  formatTokensPerSecond,
  SWARM_FAMILY_LABELS,
  swarmBurnLevel,
  swarmModelFamily,
  type SwarmView,
  type SwarmViewAgent,
} from "@t3tools/shared/agentSwarm";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { Link } from "@tanstack/react-router";
import { ActivityIcon, ChevronDownIcon, TriangleAlertIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { useThreadShells } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useSwarmSnapshot } from "../../state/swarm";
import { runningSwarmThreads } from "./agentSwarm.logic";
import { SwarmModelIcon } from "./SwarmModelIcon";

const MAX_PILL_FAMILIES = 5;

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

function SwarmPanel({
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
    <div
      className="pointer-events-auto mt-2 w-[min(380px,calc(100vw-24px))] overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg/10 shadow-xl"
      role="dialog"
      aria-label="Agent swarm"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <PulseDot active={(view.outputTokensPerSecond ?? 0) > 0} />
        <span className="text-sm font-semibold">Agent Swarm</span>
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
          value={formatTokensPerSecond(view.outputTokensPerSecond)}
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
      <ul className="mt-2 max-h-[320px] overflow-y-auto px-1 pb-1">
        {view.agents.map((agent) => (
          <AgentRow key={agent.key} agent={agent} />
        ))}
      </ul>
      {routes.length > 0 ? (
        <div className="border-t border-border px-3 py-2">
          <div className="mb-1 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
            Routed recently
          </div>
          <ul className="flex flex-col gap-0.5">
            {routes.slice(0, 4).map((route) => (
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
        Rates add per agent over the last {windowSeconds ?? 30}s. Cursor transcripts carry no token
        counts.
      </p>
    </div>
  );
}

/**
 * A pill under the top bar while any agent runs: which models (by maker mark), how many agents,
 * and how fast tokens burn. Click it for the full swarm.
 */
export function AgentSwarmHud() {
  const environmentId = usePrimaryEnvironmentId();
  const { snapshot, failed } = useSwarmSnapshot(environmentId);
  const threads = runningSwarmThreads(useThreadShells());
  const view = buildSwarmView(snapshot, threads);
  const [open, setOpen] = useState(false);
  if (view.running === 0 && !open) return null;
  const families = familiesOf(view);
  const flowing = (view.outputTokensPerSecond ?? 0) > 0;
  return (
    <div
      className="pointer-events-none fixed top-[calc(var(--workspace-controls-top,0px)+var(--workspace-topbar-height,44px)+6px)] right-3 z-40 flex flex-col items-end"
      data-agent-swarm-hud=""
    >
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-label={`${view.running} agents running, ${formatTokensPerSecond(view.outputTokensPerSecond)}. Show agent swarm`}
        className="pointer-events-auto flex items-center gap-2 rounded-full border border-border bg-popover/90 py-1 pr-2 pl-2.5 text-xs text-popover-foreground shadow-md backdrop-blur transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset outline-none"
      >
        <PulseDot active={flowing} />
        <span className="flex -space-x-1">
          {families.slice(0, MAX_PILL_FAMILIES).map(({ family, count }) => (
            <span
              key={family}
              className="relative flex size-5 items-center justify-center rounded-full border border-border bg-background"
              aria-label={`${SWARM_FAMILY_LABELS[family]} ×${count}`}
            >
              <SwarmModelIcon family={family} className="size-3" />
              {count > 1 ? (
                <span className="absolute -right-1 -bottom-1 min-w-3 rounded-full bg-foreground px-0.5 text-center text-4xs leading-3 font-semibold text-background">
                  {count}
                </span>
              ) : null}
            </span>
          ))}
          {view.running === 0 ? <ActivityIcon className="size-3.5 text-muted-foreground" /> : null}
        </span>
        <span className="font-medium tabular-nums">
          {view.running} {view.running === 1 ? "agent" : "agents"}
        </span>
        <span className="text-muted-foreground tabular-nums">
          {formatTokensPerSecond(view.outputTokensPerSecond)}
        </span>
        <BurnMeter rate={view.outputTokensPerSecond} className="w-10" />
        <ChevronDownIcon
          className={cn(
            "size-3.5 text-muted-foreground transition-transform",
            open && "rotate-180",
          )}
          aria-hidden="true"
        />
      </button>
      {open ? <SwarmPanel view={view} routes={snapshot?.routes ?? []} failed={failed} /> : null}
    </div>
  );
}
