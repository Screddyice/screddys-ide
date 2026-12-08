import type { DesktopBridge } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef } from "react";

import { useEnvironmentProviders } from "../../state/environments";
import { useUsage } from "../../state/usage";
import { buildDesktopUsageSnapshot, limitAccounts, usagePlans } from "./desktopUsageSnapshot";
import { useTokenThroughput } from "./observeTokenThroughput";
import { useUsageRange } from "./useUsageRange";

// One read a minute keeps today's usage in the menu. The tok/s beside the logo
// comes from Token Monitor's snapshot, not from these totals.
const REFRESH_MS = 60_000;

export function DesktopTokenUsageCoordinator() {
  const bridge = window.desktopBridge;
  if (
    typeof bridge?.setTokenUsageMenu !== "function" ||
    typeof bridge.onTokenUsageMenuAction !== "function"
  )
    return null;
  return (
    <TokenUsagePublisher
      subscribe={bridge.onTokenUsageMenuAction}
      publish={bridge.setTokenUsageMenu}
    />
  );
}

function TokenUsagePublisher({
  subscribe,
  publish,
}: {
  readonly subscribe: NonNullable<DesktopBridge["onTokenUsageMenuAction"]>;
  readonly publish: NonNullable<DesktopBridge["setTokenUsageMenu"]>;
}) {
  const { range, rollOver } = useUsageRange();
  const { environments, isPending, refresh } = useUsage(range.month);
  const providers = useEnvironmentProviders();
  const plans = usagePlans(providers);
  const accounts = limitAccounts(providers);
  const summary = buildDesktopUsageSnapshot(
    environments,
    range.month.untilDay,
    range.weekStart,
    plans,
  );
  // The menu title is Token Monitor's tok/s. Recording here keeps the Usage page's
  // per-minute series alive while that page is closed.
  useTokenThroughput(environments, summary?.today.totalTokens ?? null);
  const busy = useRef(false);
  const navigate = useNavigate();
  const requestRefresh = useEffectEvent((automatic: boolean) => {
    // Midnight or a time zone change moves "today", even while nothing can be read.
    const next = rollOver();
    if (busy.current || !environments.some((host) => host.canReadDiagnostics && host.isConnected)) {
      return;
    }
    busy.current = true;
    void refresh(next.month, automatic)
      .finally(() => {
        busy.current = false;
      })
      .catch(() => {});
  });
  const openUsage = useEffectEvent(() => void navigate({ to: "/usage" }));

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns native menu subscriptions and a refresh timer while the renderer is mounted.
  useEffect(() => {
    const unsubscribe = subscribe((action) => {
      if (action === "refresh") requestRefresh(false);
      if (action === "open") openUsage();
    });
    const timer = window.setInterval(() => requestRefresh(true), REFRESH_MS);
    return () => {
      window.clearInterval(timer);
      unsubscribe();
      void publish({ loading: false, summary: null }).catch(() => {});
    };
  }, [subscribe, publish]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Updates the native menu when authenticated usage data changes.
  useEffect(() => {
    void publish({ loading: isPending, summary, accounts }).catch(() => {});
  }, [publish, isPending, summary, accounts]);

  return null;
}
