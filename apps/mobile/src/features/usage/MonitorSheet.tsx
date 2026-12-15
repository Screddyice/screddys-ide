import { Image } from "expo-image";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { T3_CODE_BRAND_MARK_SOURCE } from "../../components/brandAssets";
import { SymbolView } from "../../components/ui/AppSymbol";

export function MonitorSheet<T extends string>({
  title,
  rate,
  tabs,
  selected,
  select,
  close,
  pending,
  refresh,
  back,
  children,
}: {
  readonly title: "Token Monitor" | "Accounts";
  readonly rate?: string;
  readonly tabs: readonly T[];
  readonly selected: T;
  readonly select: (tab: T) => void;
  readonly close: () => void;
  readonly pending: boolean;
  readonly refresh: () => void;
  readonly back?: () => void;
  readonly children: React.ReactNode;
}) {
  const accounts = title === "Accounts";
  const active = rate && rate !== "Offline";
  return (
    <View
      accessibilityViewIsModal
      onAccessibilityEscape={accounts && back ? back : close}
      style={sheet.panel}
    >
      <View style={sheet.bar}>
        <Image source={T3_CODE_BRAND_MARK_SOURCE} style={{ width: 24, height: 24 }} />
        <Text accessibilityRole="header" style={sheet.title} numberOfLines={1} adjustsFontSizeToFit>
          {title}
        </Text>
        {rate ? (
          <View style={sheet.sample}>
            <View style={[sheet.dot, { backgroundColor: active ? green : muted }]} />
            <Text
              style={[sheet.mono, { color: active ? green : muted }]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {rate}
            </Text>
          </View>
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accounts ? "Close account usage" : "Close Token Monitor"}
          onPress={close}
          style={sheet.action}
        >
          <SymbolView name="xmark" size={16} tintColor={muted} />
        </Pressable>
      </View>
      <View style={sheet.tabs}>
        {tabs.map((key) => (
          <Pressable
            key={key}
            accessibilityRole="tab"
            accessibilityLabel={accounts ? key : key.toUpperCase()}
            accessibilityState={{ selected: key === selected }}
            style={[sheet.tab, selected === key && sheet.selected]}
            onPress={() => select(key)}
          >
            <Text
              style={[sheet.tabLabel, { color: key === selected ? green : muted }]}
              numberOfLines={1}
              adjustsFontSizeToFit
            >
              {key.toUpperCase()}
            </Text>
          </Pressable>
        ))}
      </View>
      <View style={sheet.body}>{children}</View>
      <View style={sheet.footer}>
        {back ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={accounts ? "Back to Token Monitor" : "Account usage"}
            style={sheet.link}
            onPress={back}
          >
            <SymbolView
              name={accounts ? "chevron.left" : "person.crop.circle"}
              size={17}
              tintColor={white}
            />
            <Text style={sheet.linkLabel}>{accounts ? "Token Monitor" : "Accounts"}</Text>
          </Pressable>
        ) : (
          <View />
        )}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={accounts ? "Refresh account readings" : "Refresh Token Monitor"}
          disabled={pending}
          accessibilityState={{ busy: pending, disabled: pending }}
          onPress={refresh}
          style={sheet.action}
        >
          <SymbolView name="arrow.clockwise" size={17} tintColor={pending ? "#919b9d" : white} />
        </Pressable>
      </View>
    </View>
  );
}

export const green = "#65e89f";
export const muted = "#c4cbd3";
const white = "#f6f8f9";
const mono = { fontFamily: "Menlo", color: white, fontSize: 13 } as const;
export const sheet = StyleSheet.create({
  // iOS wraps the scroll view in a flex marker that needs a bounded parent.
  panel: {
    flex: 1,
    width: "100%",
    maxWidth: 452,
    maxHeight: 820,
    backgroundColor: "#292e32",
    borderRadius: 24,
    borderCurve: "continuous",
    overflow: "hidden",
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingLeft: 16,
    paddingRight: 6,
    paddingVertical: 6,
  },
  title: {
    flex: 1,
    minWidth: 0,
    fontSize: 17,
    fontWeight: "600",
    color: white,
    letterSpacing: -0.3,
  },
  sample: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "43%", flexShrink: 1 },
  dot: { width: 6, height: 6, borderRadius: 3 },
  mono: { ...mono, flexShrink: 1, fontWeight: "600" },
  tabs: {
    flexDirection: "row",
    marginHorizontal: 14,
    borderRadius: 12,
    backgroundColor: "#1e2226",
    padding: 3,
  },
  tab: { flex: 1, minHeight: 40, justifyContent: "center", alignItems: "center", borderRadius: 9 },
  selected: { backgroundColor: "#3e4849" },
  tabLabel: { ...mono, fontSize: 12, letterSpacing: 0.6, fontWeight: "600" },
  body: { flex: 1, minHeight: 0 },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderTopColor: "#434a50",
    borderTopWidth: 1,
  },
  action: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  link: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
    paddingHorizontal: 10,
  },
  linkLabel: { fontSize: 15, fontWeight: "500", color: white },
  card: { borderRadius: 16, backgroundColor: "#353b40", padding: 15, gap: 14 },
  row: { flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "space-between" },
  grow: { flex: 1, minWidth: 0 },
  heading: { ...mono, fontWeight: "600", fontSize: 12, letterSpacing: 0.65 },
  label: { color: white, fontWeight: "500", fontSize: 14 },
  sub: { color: muted, fontSize: 12, fontVariant: ["tabular-nums"] },
  value: { ...mono, fontWeight: "600", fontVariant: ["tabular-nums"] },
  track: { flex: 1, height: 5, backgroundColor: "#50595f", borderRadius: 3, overflow: "hidden" },
  content: { gap: 12, padding: 14 },
});
