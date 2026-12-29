import { File, Paths } from "expo-file-system";
import { Image } from "expo-image";
import storage from "expo-sqlite/kv-store";
import { useState } from "react";
import { StyleSheet } from "react-native";

const covers: readonly [number, number, number, number] = [
  require("../../../../web/src/components/missionControlCovers/starlight.webp"),
  require("../../../../web/src/components/missionControlCovers/still-lake.webp"),
  require("../../../../web/src/components/missionControlCovers/spiral-galaxy.webp"),
  require("../../../../web/src/components/missionControlCovers/double-horizon.webp"),
] as const;
let launchCover: number | undefined;
function selectCover(): number {
  if (launchCover !== undefined) return launchCover;
  const key = "screddy:mission-control-cover";
  let index = 0;
  try {
    const previous = Number(storage.getItemSync(key) ?? -1);
    if (Number.isInteger(previous) && previous >= 0 && previous < covers.length)
      index = (previous + 1) % covers.length;
    storage.setItemSync(key, String(index));
  } catch {
    // Keep the cover visible even when preferences are unavailable.
  }
  launchCover = covers[index] ?? covers[0];
  return launchCover;
}

export function MissionBackdrop({ opacity = 1 }: { opacity?: number }) {
  const [source] = useState(selectCover);
  return (
    <Image
      accessible={false}
      pointerEvents="none"
      source={source}
      style={[StyleSheet.absoluteFill, { opacity }]}
      contentFit="cover"
      onDisplay={() => {
        const layer = opacity === 0.68 ? "panel" : "home";
        try {
          new File(Paths.cache, "mission-cover-" + layer + ".txt").write(
            String(covers.indexOf(source)),
          );
        } catch {
          // Rendering never depends on the optional local display receipt.
        }
      }}
    />
  );
}
