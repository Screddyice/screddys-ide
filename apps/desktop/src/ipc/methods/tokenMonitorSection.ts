import { formatTokensPerSecond } from "@t3tools/shared/agentSwarm";
import {
  presentTokenMonitorRate,
  metricObservedAt,
  TOKEN_MONITOR_AWAITING_APPROVAL,
  TOKEN_MONITOR_TOTALS_MAX_AGE_MS,
  type TokenMonitorSnapshot,
} from "@t3tools/shared/tokenMonitorSnapshot";
import { formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import type { MenuItemConstructorOptions } from "electron";

export { parseTokenMonitorSnapshot } from "@t3tools/shared/tokenMonitorSnapshot";
export type { TokenMonitorSnapshot } from "@t3tools/shared/tokenMonitorSnapshot";

/**
 * The "Token Monitor" part of the menu under the Screddy logo. Token Monitor is a separate
 * open-source app; the Token Speedometer plug-in Screddy installs into it writes this
 * snapshot (integrations/token-monitor-speedometer/activity.cjs) while it runs.
 */
export const TOKEN_MONITOR_BUNDLE_ID = "com.javis.tokenmonitor";
export const SNAPSHOT_RELATIVE_PATH = ["token-monitor", "snapshot.json"] as const;
export const ACCOUNTS_RELATIVE_PATH = ["token-monitor", "screddy-accounts.json"] as const;
/** Today's totals this old are not shown. The live rate goes stale much sooner. */
export const SNAPSHOT_MAX_AGE_MS = TOKEN_MONITOR_TOTALS_MAX_AGE_MS;
const MAX_LIMIT_ROWS = 8;

export interface TokenMonitorMenuState {
  readonly installed: boolean;
  readonly snapshot: TokenMonitorSnapshot | null;
  /** Token Monitor holds an updated speedometer until its user approves the new files. */
  readonly awaitingApproval: boolean;
}

const info = (label: string): MenuItemConstructorOptions => ({ label, enabled: false });

/**
 * Screddy's SR logo always stays in the menu bar: Token Monitor's own icon can be hidden by a
 * full menu bar or by macOS settings, and nothing outside it can tell. With Token Monitor
 * installed, a click opens its panel; a right-click opens Screddy's menu.
 */
export const srLogoClickAction = (installed: boolean, button: "left" | "right") =>
  installed && button === "left" ? ("open-token-monitor" as const) : ("menu" as const);

export function tokenMonitorMenuItems(
  { installed, snapshot, awaitingApproval }: TokenMonitorMenuState,
  now: number,
  open: () => void,
): MenuItemConstructorOptions[] {
  if (!installed) return [];
  const items: MenuItemConstructorOptions[] = [{ type: "separator" }, info("Token Monitor")];
  const fresh =
    snapshot !== null &&
    snapshot.writtenAt <= now &&
    now - snapshot.writtenAt <= SNAPSHOT_MAX_AGE_MS
      ? snapshot
      : null;
  const presented = presentTokenMonitorRate(snapshot, now, { awaitingApproval });
  if (presented.status === "measured") {
    items.push(info(`Output · ${formatTokensPerSecond(presented.tokensPerSecond)}`));
  } else if (presented.status === "sampling") {
    items.push(info("Output · Sampling"));
  } else if (fresh !== null && presented.detail) {
    items.push(info(presented.detail));
  }
  // An older approved speedometer can keep writing while the new copy waits for approval.
  if (fresh !== null && awaitingApproval && presented.status !== "unavailable") {
    items.push(info(TOKEN_MONITOR_AWAITING_APPROVAL));
  }
  if (fresh === null) {
    items.push(
      info(
        awaitingApproval
          ? TOKEN_MONITOR_AWAITING_APPROVAL
          : "No recent numbers from Token Monitor. Allow the speedometer to run in the background, or restart it from Token Monitor's plug-ins.",
      ),
    );
  } else {
    const isFresh = (metric: "todayObservedAt" | "limitsObservedAt") => {
      const age = now - metricObservedAt(fresh, metric);
      return age >= 0 && age <= SNAPSHOT_MAX_AGE_MS;
    };
    if (fresh.today !== null && isFresh("todayObservedAt")) {
      const cost =
        fresh.today.knownUsd === null
          ? ""
          : ` · ${formatUsd(fresh.today.knownUsd)}${fresh.today.costComplete ? "" : "+"}`;
      items.push(info(`Today · ${formatTokens(fresh.today.totalTokens)} tokens${cost}`));
    }
    const rows = (isFresh("limitsObservedAt") ? fresh.limits : []).flatMap((provider) =>
      provider.windows.map((window) => {
        const left = Math.round(Math.min(100, Math.max(0, window.remainingPercent)));
        return info(`${provider.label} ${window.label} · ${left}% left`);
      }),
    );
    items.push(...rows.slice(0, MAX_LIMIT_ROWS));
    // A failed rate already uses snapshot.error as its own line.
    if (fresh.error && presented.status !== "unavailable") items.push(info(fresh.error));
  }
  items.push({ label: "Open Token Monitor…", click: open });
  return items;
}
