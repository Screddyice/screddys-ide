import { useState } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { ProviderIcon } from "../../components/ProviderIcon";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import type { EnvironmentUsageStatus } from "../../state/usage";
import { MonitorPanel, type MonitorPeriod } from "./MonitorPanel";
import { MonitorSheet, green, sheet as s } from "./MonitorSheet";
import { dashboardText, profiles, type DashboardView, type Profile } from "./dashboardText";

type Reading = DashboardView["tokens"][number];
function Observed({ row }: { readonly row: Reading }) {
  return (
    <Text style={[s.sub, row.stale && { color: "#ffcd92" }]}>
      {row.stale ? "Stale · " : ""}
      {row.time}
    </Text>
  );
}

function SourceReadings({ view }: { readonly view: DashboardView }) {
  if (!view.tokens.length && !view.limits.length && !view.credits.length) {
    return <Text style={s.sub}>No readings for this profile.</Text>;
  }
  return (
    <>
      {view.awaitingClaude ? (
        <Text style={s.sub}>Claude Code · Personal · Waiting for cloud data</Text>
      ) : null}
      {view.tokens.map((row) => (
        <View key={row.account} accessible style={[s.card, { gap: 7 }]}>
          <View style={s.row}>
            <ProviderIcon provider={row.provider} size={16} />
            <Text style={[s.label, s.grow]}>
              {row.name === "Claude" && row.scope !== "Mac" ? "Claude Code Cloud" : row.name}
            </Text>
            <Text style={s.sub}>{row.scope === "Mac" ? "Mac · All profiles" : row.scope}</Text>
          </View>
          <View style={[s.row, { justifyContent: "flex-start", alignItems: "baseline" }]}>
            <Text
              style={{
                fontSize: 27,
                flexShrink: 1,
                color: "#f5f8fa",
                fontWeight: "600",
                fontVariant: ["tabular-nums"],
              }}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.5}
            >
              {row.amount}
            </Text>
            <Text style={s.sub}>tokens</Text>
          </View>
          <Text style={s.sub}>
            {row.period}
            {row.scope === "Mac" ? " · Includes cache" : ""}
          </Text>
          <Observed row={row} />
        </View>
      ))}
      {(
        [
          ["LIMITS", view.limits],
          ["BALANCE", view.credits],
        ] as const
      ).map(([section, rows]) =>
        rows.length ? (
          <View key={section} style={s.card}>
            <Text accessibilityRole="header" style={s.heading}>
              {section}
            </Text>
            {rows.map((row) => (
              <View key={row.account} accessible style={{ gap: 6 }}>
                <View style={[s.row, { flexWrap: "wrap" }]}>
                  <ProviderIcon provider={row.provider} size={15} />
                  <Text style={s.label}>{row.name}</Text>
                  <Text style={[s.sub, { marginRight: "auto" }]}>{row.scope}</Text>
                  <Text style={s.value}>{row.amount}</Text>
                </View>
                {row.percent !== null ? (
                  <View style={{ flexDirection: "row", height: 5 }}>
                    <View style={s.track}>
                      <View
                        style={{
                          height: 5,
                          borderRadius: 3,
                          width: `${row.percent}%`,
                          backgroundColor: row.unit === "weekly_used_pct" ? "#efb07d" : green,
                        }}
                      />
                    </View>
                  </View>
                ) : null}
                <View style={[s.row, { flexWrap: "wrap" }]}>
                  <Text style={s.sub}>{row.period}</Text>
                  <Observed row={row} />
                </View>
              </View>
            ))}
          </View>
        ) : null,
      )}
    </>
  );
}

export function DashboardPanel({
  sources,
  now,
  close,
  refresh,
}: {
  readonly sources: readonly EnvironmentUsageStatus[];
  readonly now: number;
  readonly close: () => void;
  readonly refresh: () => void;
}) {
  const [profile, setProfile] = useState<Profile>("All");
  const [tab, setTab] = useState<MonitorPeriod>("day");
  const [accounts, setAccounts] = useState(false);
  const primary = sources.find((source) => source.summary?.monitor);
  const snapshot = primary?.summary?.monitor;
  const dismiss = () => {
    if (accounts && snapshot) setAccounts(false);
    else close();
  };
  const pending = sources.some((source) => source.isPending);
  return (
    <Modal
      transparent
      visible
      animationType="none"
      onRequestClose={dismiss}
      presentationStyle="overFullScreen"
    >
      <SafeAreaProvider>
        <Pressable
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          onPress={close}
          style={[StyleSheet.absoluteFill, { backgroundColor: "rgba(10,13,16,0.55)" }]}
        />
        <SafeAreaView
          pointerEvents="box-none"
          style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 12 }}
        >
          {primary && snapshot && !accounts ? (
            <MonitorPanel
              snapshot={snapshot}
              tab={tab}
              setTab={setTab}
              rows={primary.summary?.dashboard ?? []}
              now={now}
              accounts={() => setAccounts(true)}
              refresh={refresh}
              close={close}
              pending={pending}
            />
          ) : (
            <MonitorSheet
              title="Accounts"
              selected={profile}
              tabs={profiles}
              select={setProfile}
              close={close}
              back={snapshot ? dismiss : undefined}
              refresh={refresh}
              pending={pending}
            >
              <ScreenScrollView
                key={profile}
                style={{ flex: 1 }}
                indicatorStyle="white"
                contentInsetAdjustmentBehavior="never"
                contentContainerStyle={s.content}
              >
                {sources.map((source) => (
                  <View key={source.environmentId} style={{ gap: 12 }}>
                    <Text accessibilityRole="header" style={s.sub} numberOfLines={1}>
                      {source.label}
                    </Text>
                    <SourceReadings
                      view={dashboardText(source.summary?.dashboard ?? [], now, profile)}
                    />
                  </View>
                ))}
              </ScreenScrollView>
            </MonitorSheet>
          )}
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}
