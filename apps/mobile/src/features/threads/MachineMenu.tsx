import type { RoutingMode } from "@t3tools/client-runtime/state/device-routing";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";
import { machineName, type MachineSwitchControl } from "../../state/use-machine-switch";

const choices: ReadonlyArray<{ readonly id: RoutingMode; readonly title: string }> = [
  { id: "auto", title: "Automatic: Mac first" },
  { id: "mac", title: "Always Mac" },
  { id: "cloud", title: "Always Cloud" },
];

/** Says which machine takes the next message, and lets the user pick another. */
export function MachineMenu(props: {
  readonly control: MachineSwitchControl;
  /** True while the thread's work is being brought over. */
  readonly moving: boolean;
}) {
  const { mode, route, select, checkingMac } = props.control;
  const machine = machineName(route.machine);
  const status = checkingMac
    ? "Checking Mac…"
    : props.moving
      ? `Moving to ${machine}…`
      : route.kind === "move"
        ? `Next message: ${machine}`
        : route.kind === "blocked"
          ? `Can't use ${machine}`
          : `On ${machine}`;
  const note = checkingMac || props.moving ? null : route.note;
  return (
    <Menu
      title="Where this thread runs"
      actions={choices.map((choice) => ({
        ...choice,
        state: choice.id === mode ? ("on" as const) : ("off" as const),
        attributes: { disabled: props.moving || checkingMac === true },
      }))}
      onPressAction={({ nativeEvent }) => {
        const choice = choices.find(({ id }) => id === nativeEvent.event);
        if (choice && !checkingMac && !props.moving) select(choice.id);
      }}
    >
      <View
        accessible
        accessibilityRole="button"
        accessibilityLabel={[status, note, "Choose where this thread runs"]
          .filter(Boolean)
          .join(". ")}
        className="min-h-9 flex-row items-center gap-1.5 px-3 py-1.5"
      >
        <SymbolView
          name={route.machine === "mac" ? "laptopcomputer" : "cloud"}
          size={13}
          tintColorClassName="accent-icon-muted"
        />
        <Text
          accessibilityLiveRegion="polite"
          className="shrink text-xs text-foreground-muted"
          numberOfLines={3}
        >
          <Text className="text-xs text-foreground">{status}</Text>
          {note === null ? "" : `  ${note}`}
        </Text>
        <SymbolView name="chevron.down" size={9} tintColorClassName="accent-icon-muted" />
      </View>
    </Menu>
  );
}
