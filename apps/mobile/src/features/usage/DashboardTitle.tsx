import { useAtomValue } from "@effect/atom-react";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, View } from "react-native";

import { Image } from "expo-image";
import { T3_CODE_BRAND_MARK_SOURCE } from "../../components/brandAssets";
import { grokCloudLine, liveOutput } from "./monitorText";
import { DashboardPanel } from "./DashboardPanel";
import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { isAppActive, subscribeAppActive } from "../../lib/appState";
import {
  type EnvironmentUsageStatus,
  dashboardEnvironmentsAtom,
  refreshDashboards,
} from "../../state/usage";
import { dashboardText } from "./dashboardText";

export function DashboardTitle({
  fallback,
  expanded = false,
  selectedEnvironmentIds,
}: {
  readonly fallback: ReactNode;
  readonly expanded?: boolean;
  readonly selectedEnvironmentIds?: ReadonlySet<EnvironmentUsageStatus["environmentId"]> | null;
}) {
  const environments = useAtomValue(dashboardEnvironmentsAtom);
  const [now, setNow] = useState(() => Date.now());
  const hasMonitor = environments.some(
    (e) => e.canReadDiagnostics && e.isConnected && e.summary?.monitor,
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refresh paired dashboard readings on foreground and while the header is visible
  useEffect(() => {
    const refresh = () => {
      if (!isAppActive()) return;
      setNow(Date.now());
      refreshDashboards();
    };
    const stop = subscribeAppActive(refresh);
    const id = setInterval(refresh, hasMonitor ? 2000 : 15_000);
    return () => {
      clearInterval(id);
      stop();
    };
  }, [hasMonitor]);
  const sources = environments.filter(
    (e) =>
      (!selectedEnvironmentIds || selectedEnvironmentIds.has(e.environmentId)) &&
      e.canReadDiagnostics &&
      e.isConnected &&
      (e.summary?.dashboard?.length || e.summary?.monitor),
  );
  return sources.length ? (
    <UsageButton sources={sources} now={now} expanded={expanded} />
  ) : (
    fallback
  );
}

function UsageButton({
  expanded,
  sources,
  now,
}: {
  readonly expanded: boolean;
  readonly sources: readonly EnvironmentUsageStatus[];
  readonly now: number;
}) {
  const [open, setOpen] = useState(false);
  const primary = sources.find((s) => s.summary?.monitor) ?? sources[0];
  if (!primary) return null;
  const view = dashboardText(primary.summary?.dashboard ?? [], now);
  const monitor = primary.summary?.monitor;
  const rate = monitor ? liveOutput(monitor, now) : null;
  const cloud = monitor ? grokCloudLine(monitor, now) : null;
  const lines = rate ? (cloud ? [rate, cloud] : [rate]) : view.lines;
  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={
          rate
            ? "Token Monitor. " + rate + (cloud ? ". Estimated visible output. " + cloud : "")
            : "Account usage. " + view.lines.join(". ") + (view.stale ? ". Stale" : "")
        }
        accessibilityHint="Shows account readings and update times"
        onPress={() => {
          setOpen(true);
          refreshDashboards();
        }}
        hitSlop={4}
        className={
          expanded
            ? "rounded-2xl border-continuous bg-grouped-card px-4 py-3 active:opacity-70"
            : undefined
        }
        style={{
          flexShrink: 1,
          alignItems: "center",
          flexDirection: "row",
          gap: expanded ? 11 : 6,
          minHeight: expanded ? 64 : 36,
        }}
      >
        <Image
          source={T3_CODE_BRAND_MARK_SOURCE}
          style={{ width: expanded ? 32 : 22, height: expanded ? 32 : 22 }}
        />
        {expanded ? (
          <>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  flexWrap: "wrap",
                  columnGap: 8,
                  rowGap: 3,
                }}
              >
                <AppText className="font-t3-medium text-base" style={{ flexGrow: 1 }}>
                  {rate ? "Token Monitor" : "Account usage"}
                </AppText>
                {rate ? (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <View
                      style={{
                        width: 7,
                        height: 7,
                        borderRadius: 4,
                        backgroundColor: rate === "Offline" ? "#92989c" : "#2ab673",
                      }}
                    />
                    <AppText className="font-t3-medium text-sm tabular-nums">{rate}</AppText>
                  </View>
                ) : null}
              </View>
              <AppText className="text-xs text-foreground-muted" numberOfLines={1}>
                {primary.label}
              </AppText>
              {cloud ? <AppText className="text-xs text-foreground-muted">{cloud}</AppText> : null}
            </View>
            <SymbolView name="chevron.right" size={14} tintColorClassName="accent-icon-muted" />
          </>
        ) : (
          <View style={{ flexShrink: 1 }}>
            {lines.map((line, index) => (
              <AppText
                key={line}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.7}
                maxFontSizeMultiplier={1.2}
                className={index === 0 ? "font-t3-medium text-foreground" : "text-foreground-muted"}
                style={{ fontSize: 12, lineHeight: 16, fontVariant: ["tabular-nums"] }}
              >
                {!rate && view.stale && index === 0 ? "Stale · " : ""}
                {line}
              </AppText>
            ))}
          </View>
        )}
      </Pressable>
      {open ? (
        <DashboardPanel
          sources={sources}
          now={now}
          close={() => setOpen(false)}
          refresh={refreshDashboards}
        />
      ) : null}
    </>
  );
}
