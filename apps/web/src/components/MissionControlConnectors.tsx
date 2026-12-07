import type { MissionControlConnector } from "@t3tools/contracts";
import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "~/lib/utils";

import { Button } from "./ui/button";

const stateLabel = {
  ready: "Feeding context",
  partial: "Partly available",
  unavailable: "Not answering",
  off: "Not set up",
} satisfies Record<MissionControlConnector["state"], string>;

const stateDot = {
  ready: "bg-success",
  partial: "bg-warning",
  unavailable: "bg-destructive",
  off: "bg-muted-foreground/40",
} satisfies Record<MissionControlConnector["state"], string>;

/** How many connectors are giving Mission Control context right now. */
function connectorSummary(connectors: readonly MissionControlConnector[]): string {
  const feeding = connectors.filter(({ state }) => state === "ready" || state === "partial").length;
  return `${feeding} of ${connectors.length} connectors are feeding context`;
}

/** The Context view: every connector Mission Control can read from, and whether each is working. */
export function MissionControlConnectors() {
  const read =
    typeof window === "undefined" ? undefined : window.desktopBridge?.getMissionControlConnectors;
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<{
    revision: number;
    connectors?: readonly MissionControlConnector[];
  }>();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reads an external IPC list and drops the answer if the view closed or was refreshed meanwhile
  useEffect(() => {
    if (!read) return;
    let active = true;
    void read().then(
      (connectors) => {
        if (active) setResult({ revision, connectors });
      },
      () => {
        if (active) setResult({ revision });
      },
    );
    return () => {
      active = false;
    };
  }, [read, revision]);

  if (!read) {
    return (
      <p className="rounded-lg border border-border px-4 py-3 text-sm text-muted-foreground">
        Connectors are shown in the Screddy Mac app.
      </p>
    );
  }
  const loading = result?.revision !== revision;
  const connectors = result?.connectors;
  return (
    <section aria-label="Context connectors" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <p role="status" className="text-sm text-muted-foreground">
          {connectors
            ? connectorSummary(connectors)
            : loading
              ? "Checking your connectors…"
              : "Could not read your connectors. Try again."}
        </p>
        <Button
          size="sm"
          variant="outline"
          disabled={loading}
          onClick={() => setRevision((current) => current + 1)}
        >
          <RefreshCwIcon aria-hidden="true" className={cn(loading && "animate-spin")} />
          Check again
        </Button>
      </div>
      {connectors ? (
        <ul className="divide-y divide-border rounded-lg border border-border">
          {connectors.map((connector) => (
            <li
              key={`${connector.source}:${connector.account}`}
              className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 py-3 text-sm"
            >
              <span className="font-medium">{connector.name}</span>
              {connector.reads ? (
                <span className="min-w-0 truncate text-xs text-muted-foreground">
                  {connector.reads}
                </span>
              ) : null}
              <span className="ml-auto flex items-center gap-1.5 text-xs">
                <span
                  aria-hidden="true"
                  className={cn("size-2 rounded-full", stateDot[connector.state])}
                />
                {stateLabel[connector.state]}
              </span>
              {connector.note ? (
                <p className="w-full text-xs text-muted-foreground">{connector.note}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <p className="text-xs text-muted-foreground">
        Connectors are set up in <code>mission-control.json</code> in Screddy's folder on this Mac (
        <code>~/.screddys-ide</code> by default).
      </p>
    </section>
  );
}
