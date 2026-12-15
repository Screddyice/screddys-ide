import type { MonitorSnapshot, DashboardReading } from "@t3tools/contracts";
import { StyleSheet, Text, View } from "react-native";
import { ProviderIcon } from "../../components/ProviderIcon";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { dashboardText } from "./dashboardText";
import { grokCloudLine, liveOutput, remaining, sessionAge } from "./monitorText";
import { MonitorSheet, green, sheet as s } from "./MonitorSheet";

const tabs = ["day", "month", "total"] as const;
export type MonitorPeriod = (typeof tabs)[number];
const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

function Meter({ percent }: { readonly percent: number }) {
  return (
    <View style={s.track}>
      <View
        style={{
          height: 5,
          borderRadius: 3,
          backgroundColor: percent < 10 ? "#ffac84" : green,
          width: `${Math.min(100, Math.max(0, percent))}%`,
        }}
      />
    </View>
  );
}

function Limits({
  rows,
  now,
}: {
  readonly rows: readonly DashboardReading[];
  readonly now: number;
}) {
  const limits = dashboardText(rows, now).limits;
  if (!limits.length) return null;
  return (
    <View style={s.card}>
      <View style={s.row}>
        <Text style={s.heading}>LIMITS</Text>
        <Text style={s.sub}>Weekly remaining</Text>
      </View>
      {limits.map((row) => {
        if (row.percent === null) return null;
        const left = remaining(row.unit, row.percent);
        return (
          <View key={row.account} accessible style={{ gap: 7 }}>
            <View style={s.row}>
              <ProviderIcon provider={row.provider} size={15} />
              <Text style={[s.label, s.grow]} numberOfLines={1} adjustsFontSizeToFit>
                {row.name}
              </Text>
              <Text style={s.sub}>
                {row.stale ? "Stale · " : ""}
                {row.scope}
              </Text>
              <Text style={[s.value, { minWidth: 42, textAlign: "right" }]}>{left}%</Text>
            </View>
            <View style={{ height: 5, flexDirection: "row" }}>
              <Meter percent={left} />
            </View>
          </View>
        );
      })}
    </View>
  );
}

function Breakdown({ data, now }: { readonly data: MonitorSnapshot["day"]; readonly now: number }) {
  return (
    <>
      <View style={s.card}>
        <View style={s.row}>
          <Text style={s.heading}>MODELS</Text>
          <Text style={s.sub}>Tokens</Text>
        </View>
        {data.models.length === 0 ? <Text style={s.sub}>No model activity</Text> : null}
        {data.models.map((m) => (
          <View key={m.name} accessible style={{ gap: 6 }}>
            <View style={s.row}>
              <Text style={[s.label, s.grow]} numberOfLines={1} adjustsFontSizeToFit>
                {m.name}
              </Text>
              <Text style={s.value}>{compact.format(m.tokens)}</Text>
            </View>
            <View style={{ height: 5, flexDirection: "row" }}>
              <Meter percent={(100 * m.tokens) / Math.max(1, data.tokens)} />
            </View>
          </View>
        ))}
      </View>
      <View style={s.card}>
        <View style={s.row}>
          <Text style={s.heading}>SESSIONS</Text>
          <Text style={s.sub}>Recent</Text>
        </View>
        {data.sessions.length === 0 ? <Text style={s.sub}>No sessions in this period</Text> : null}
        {data.sessions.map(({ client: tool, lastUsed, tokens }) => (
          <View key={tool + lastUsed + tokens} accessible style={s.row}>
            <ProviderIcon provider={tool === "claude" ? "claudeAgent" : tool} size={14} />
            <Text style={[s.label, s.grow]} numberOfLines={1}>
              {tool[0]?.toUpperCase()}
              {tool.slice(1)}
            </Text>
            <Text style={s.sub}>{sessionAge(lastUsed, now)}</Text>
            <Text style={s.value}>{compact.format(tokens)}</Text>
          </View>
        ))}
      </View>
    </>
  );
}

export function MonitorPanel({
  snapshot,
  rows,
  now,
  accounts,
  refresh,
  close,
  pending,
  tab,
  setTab,
}: {
  readonly snapshot: MonitorSnapshot;
  readonly rows: readonly DashboardReading[];
  readonly now: number;
  readonly accounts: () => void;
  readonly refresh: () => void;
  readonly close: () => void;
  readonly pending: boolean;
  readonly tab: MonitorPeriod;
  readonly setTab: (tab: MonitorPeriod) => void;
}) {
  const data = snapshot[tab];
  const ago = now - Date.parse(snapshot.captured);
  const fresh = ago < 90_000 && ago >= -5000;
  const cloud = grokCloudLine(snapshot, now);
  return (
    <MonitorSheet
      title="Token Monitor"
      rate={liveOutput(snapshot, now)}
      tabs={tabs}
      selected={tab}
      select={setTab}
      back={accounts}
      refresh={refresh}
      close={close}
      pending={pending}
    >
      <ScreenScrollView
        key={tab}
        style={{ flex: 1 }}
        contentInsetAdjustmentBehavior="never"
        contentContainerStyle={s.content}
        indicatorStyle="white"
      >
        <View style={[s.card, styles.hero]}>
          <View style={s.row}>
            <Text style={[s.heading, styles.kicker]}>TOTAL TOKENS</Text>
            <Text style={s.sub}>
              {tab === "day" ? "Today" : tab === "month" ? "This month" : "All time"}
            </Text>
          </View>
          <Text style={styles.big} adjustsFontSizeToFit minimumFontScale={0.4} numberOfLines={1}>
            {data.tokens.toLocaleString("en-US")}
          </Text>
          <View style={[s.row, { justifyContent: "flex-start", flexWrap: "wrap" }]}>
            <Text style={[s.value, styles.cost]}>{usd.format(data.costUsd)}</Text>
            <Text style={s.sub}>Estimated cost</Text>
          </View>
          {!fresh ? <Text style={s.sub}>Stale · {sessionAge(snapshot.captured, now)}</Text> : null}
          {cloud ? <Text style={s.sub}>{cloud}</Text> : null}
        </View>
        <Limits rows={rows} now={now} />
        <Breakdown data={data} now={now} />
      </ScreenScrollView>
    </MonitorSheet>
  );
}
const styles = StyleSheet.create({
  hero: { backgroundColor: "#294139", gap: 7, borderWidth: 1, borderColor: "#426554" },
  kicker: { color: "#abedc9" },
  big: {
    fontSize: 39,
    letterSpacing: -1.3,
    fontWeight: "600",
    color: "#f4fffb",
    fontVariant: ["tabular-nums"],
  },
  cost: {
    paddingVertical: 4,
    paddingHorizontal: 7,
    backgroundColor: "#39594e",
    color: "#cdffe3",
    borderRadius: 6,
    overflow: "hidden",
  },
});
