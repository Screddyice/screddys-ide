import { useEffect, useState } from "react";
import { AppState, Pressable, Text, View } from "react-native";
import Constants from "expo-constants";
import { File, Paths } from "expo-file-system";
import { keepSnapshot, readSnapshot, type DesktopSnapshot } from "./desktopSnapshot";

const mac: unknown = Constants.expoConfig?.extra?.screddyHandoff?.mac;
export function useDesktopContext(selected: string | null) {
  const [data, setData] = useState<DesktopSnapshot | null>(null);
  const enabled =
    typeof mac === "string" &&
    (selected === null || selected === mac) &&
    Constants.expoConfig?.extra?.iosPersonalTeamBuild === true;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Watch transfers into the native cache and suspend reads in the background.
  useEffect(() => {
    if (!enabled || typeof mac !== "string") return;
    return watchSnapshot(mac, setData);
  }, [enabled]);
  return enabled ? data : null;
}
export function DesktopContext({
  data,
  section,
}: {
  data: DesktopSnapshot;
  section: "health" | "priorities";
}) {
  const [limit, setLimit] = useState(5);

  const items = [...(data.priorities ?? []), ...(data.tasks ?? [])];
  const muted = { color: "#afd0d6", fontSize: 12 };
  return (
    <View
      key={data.synced}
      onLayout={() => {
        try {
          const receipt = new File(Paths.cache, "mission-context-rendered.txt");
          receipt.write(String(data.synced));
        } catch {
          /* A full cache must not prevent rendering. */
        }
      }}
      style={{
        marginTop: 12,
        marginHorizontal: 10,
        padding: 14,
        borderRadius: 16,
        backgroundColor: "#081425de",
        gap: 8,
      }}
    >
      <Text style={muted}>Mac · Synced {new Date(data.synced).toLocaleString()}</Text>
      {section === "priorities" ? (
        <>
          <Text style={{ color: "white", fontWeight: "600" }}>Priorities</Text>
          <Text style={muted}>
            {data.priorities === null
              ? "Desktop feed unavailable"
              : data.priorities.length + " desktop priorities"}{" "}
            · {data.tasks === null ? "CMEM unavailable" : data.tasks.length + " CMEM tasks"}
          </Text>
          {data.unavailable.length > 0 ? (
            <Text style={muted}>Limited sources · {data.unavailable.join(", ")}</Text>
          ) : null}
          {items.slice(0, limit).map((item, index) => (
            <View key={item.source + ":" + item.title + ":" + String(index)}>
              <Text style={muted}>{item.source}</Text>
              <Text style={{ color: "white", fontSize: 14 }}>{item.title}</Text>
            </View>
          ))}
          {items.length > 5 ? (
            <Pressable
              accessibilityRole="button"
              onPress={() => setLimit(limit >= items.length ? 5 : limit + 5)}
              style={{ paddingVertical: 10 }}
            >
              <Text style={{ color: "#73e8a4" }}>
                {limit >= items.length
                  ? "Show less"
                  : "Show " + Math.min(5, items.length - limit) + " more"}
              </Text>
            </Pressable>
          ) : null}
        </>
      ) : (
        <>
          <Text style={muted}>
            {data.health === null ? "Health unavailable" : data.health.length + " days"}
          </Text>
          {data.health?.map((day, index) => (
            <View key={day.source + String(index)}>
              <Text style={muted}>{day.source}</Text>
              <Text style={{ color: "white" }}>{day.title}</Text>
            </View>
          ))}
        </>
      )}
    </View>
  );
}

function watchSnapshot(
  mac: string,
  setData: import("react").Dispatch<import("react").SetStateAction<DesktopSnapshot | null>>,
) {
  const file = new File(Paths.cache, "mission-context.json");
  let version = 0;
  const refresh = async () => {
    const current = ++version;
    if (AppState.currentState !== "active") return;
    let next = null;
    try {
      if (file.exists && file.size < 200000)
        next = readSnapshot(await file.text(), mac, Date.now());
    } catch {
      /* A transfer can be in progress. */
    }
    if (version !== current) return;
    const now = Date.now();
    setData((previous) => keepSnapshot(previous, next, mac, now));
  };
  void refresh();
  const listener = AppState.addEventListener("change", () => void refresh());
  const timer = setInterval(() => void refresh(), 15000);
  return () => {
    version++;
    listener.remove();
    clearInterval(timer);
  };
}
