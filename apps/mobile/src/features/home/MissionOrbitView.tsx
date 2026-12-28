import { useState } from "react";
import { Image, Pressable, Text, View } from "react-native";
import Svg, { Circle, G, Line, Path } from "react-native-svg";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { SCREEM_MARK_SOURCE } from "../../components/brandAssets";
import { dragView, homeView, project, position } from "./missionOrbit";

function grid(view: typeof homeView) {
  let path = "";
  for (let axis = 0; axis < 2; axis++) {
    for (let line = 0; line < 8; line++) {
      let drawing = false;
      for (let i = 0; i <= 32; i++) {
        const latitude = (axis ? i / 32 : (line + 1) / 9) - 0.5;
        const p = project(2 * Math.PI * (axis ? line / 8 : i / 32), latitude * Math.PI, view);
        if (p.depth >= 0) path += (drawing ? "L" : "M") + p.x.toFixed(2) + " " + p.y.toFixed(2);
        drawing = p.depth >= 0;
      }
    }
  }
  return path;
}
type Point = { id: string; title: string; caption: string; color: string };
export function MissionOrbitView({
  shown,
  selected,
  onFocus,
  onScreem,
}: {
  shown: readonly Point[];
  selected: Point | undefined;
  onScreem: () => void;
  onFocus: (id: string | null) => void;
}) {
  const [view, setView] = useState(homeView);
  const [controls] = useState(() => makeControls(setView));
  return (
    <GestureDetector gesture={controls.pan}>
      <View
        collapsable={false}
        onLayout={(e) => {
          controls.resize(e.nativeEvent.layout.width);
        }}
        style={{ width: "100%", maxWidth: 420, height: 300, alignSelf: "center" }}
      >
        <Svg
          width="100%"
          height="100%"
          viewBox="0 0 100 100"
          preserveAspectRatio="none"
          pointerEvents="none"
        >
          <Circle
            cx={50}
            cy={50}
            r={24}
            fill="#102648"
            fillOpacity={0.68}
            stroke="#9ccff0"
            strokeOpacity={0.6}
            strokeWidth={0.35}
          />
          <Path
            d={grid(view)}
            stroke="#9ccff0"
            strokeOpacity={0.32}
            strokeWidth={0.24}
            fill="none"
          />
          {shown.map((node, i) => {
            const rim = position(i, shown.length, view.yaw);
            const hub = project((i * 2 * Math.PI) / shown.length, ((i % 3) - 1) * 0.65, view);
            const active = selected === node;
            return (
              <G key={node.id}>
                <Line
                  x1={hub.x}
                  y1={hub.y}
                  x2={rim.x}
                  y2={rim.y}
                  stroke={node.color}
                  strokeWidth={active ? 0.7 : 0.36}
                  strokeOpacity={active ? 1 : 0.74}
                />
                <Circle
                  cx={hub.x}
                  cy={hub.y}
                  r={active ? 3 : 2.2}
                  fill={node.color}
                  fillOpacity={0.22}
                />
                <Circle cx={hub.x} cy={hub.y} r={1.2 + hub.depth * 0.4} fill={node.color} />
              </G>
            );
          })}
        </Svg>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Open Screem voice mode"
          accessibilityHint="Hold to reset the globe"
          onLongPress={controls.reset}
          onPress={onScreem}
          style={{
            position: "absolute",
            top: 126,
            left: "50%",
            marginLeft: -24,
            padding: 5,
            borderRadius: 24,
            backgroundColor: "#0d1b31",
            borderColor: "#ffffff60",
            borderWidth: 1,
          }}
        >
          <Image source={SCREEM_MARK_SOURCE} style={{ width: 36, height: 36 }} />
        </Pressable>
        {shown.map((node, i) => {
          const { x, y } = position(i, shown.length, view.yaw);
          const active = node === selected;
          return (
            <Pressable
              key={node.id}
              accessibilityRole="button"
              accessibilityLabel={node.title + ", " + node.caption}
              accessibilityState={{ expanded: active }}
              onPress={() => onFocus(active ? null : node.id)}
              style={{
                position: "absolute",
                left: `${x - 14}%`,
                top: `${y}%`,
                width: "28%",
                height: 50,
                marginTop: -25,
                borderRadius: 17,
                paddingHorizontal: 5,
                alignItems: "center",
                justifyContent: "center",
                gap: 2,
                backgroundColor: active ? "#243951" : "#081425eb",
                borderWidth: active ? 2 : 1,
                borderColor: active ? node.color : "#ffffff42",
              }}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.25}
                style={{ color: "white", fontSize: 13, fontWeight: "600" }}
              >
                {node.title}
              </Text>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.25}
                style={{ color: node.color, fontSize: 11 }}
              >
                {node.caption}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </GestureDetector>
  );
}

function makeControls(update: (view: typeof homeView) => void) {
  let width = 300;
  let start = homeView;
  let current = homeView;
  const pan = Gesture.Pan()
    .runOnJS(true)
    .activeOffsetX([-8, 8])
    .failOffsetY([-12, 12])
    .onStart(() => {
      start = current;
    })
    .onUpdate(({ translationX, translationY }) => {
      current = dragView(start, translationX, translationY, width);
      update(current);
    });
  return {
    pan,
    resize: (value: number) => {
      width = value;
    },
    reset: () => {
      current = homeView;
      update(current);
    },
  };
}
