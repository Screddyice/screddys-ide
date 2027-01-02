import type { ReactNode } from "react";
import { Modal, Pressable, Text } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

export const muted = { color: "#bccbdd", fontSize: 14 };
export const bright = { color: "white", fontSize: 17, lineHeight: 25 };
export const panel = {
  padding: 16,
  borderRadius: 20,
  gap: 10,
  backgroundColor: "#112337",
  borderWidth: 1,
  borderColor: "#ffffff18",
};
export const title = { ...bright, fontSize: 22, lineHeight: 28, fontWeight: "600" } as const;
export function Button({
  label,
  press,
  disabled = false,
}: {
  label: string;
  press: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={press}
      style={{
        minHeight: 48,
        paddingHorizontal: 16,
        borderRadius: 22,
        backgroundColor: "#183449",
        opacity: disabled ? 0.5 : 1,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ color: "#92f4cf", fontWeight: "600" }}>{label}</Text>
    </Pressable>
  );
}

export function ScreemVoiceSheet(props: { close: () => void; children: ReactNode }) {
  return (
    <Modal visible presentationStyle="fullScreen" onRequestClose={props.close}>
      <SafeAreaView style={{ flex: 1, backgroundColor: "#081425" }}>{props.children}</SafeAreaView>
    </Modal>
  );
}
