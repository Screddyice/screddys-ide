import type { Machine } from "@t3tools/client-runtime/state/device-routing";
import type { EnvironmentId } from "@t3tools/contracts";

import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { personalRouting } from "../../state/screddy-handoff-pair";
import { useMachineSwitch } from "../../state/use-machine-switch";
import { SettingsSection } from "./components/SettingsSection";

const roles: ReadonlyArray<{ machine: Machine; label: string; description: string }> = [
  {
    machine: "mac",
    label: "Use as my Mac",
    description: "Takes your messages whenever it is reachable.",
  },
  {
    machine: "cloud",
    label: "Use as my cloud server",
    description: "Takes over while the Mac is away.",
  },
];

/** Names the two machines that threads switch between. */
export function MachineSwitchSection(props: {
  readonly environmentId: EnvironmentId;
  /** False when the server is too old to save or take over work. */
  readonly supported: boolean;
}) {
  const { isLoaded, saved, update } = useMachineSwitch();
  const ready = saved?.mac !== undefined && saved.cloud !== undefined;
  const textOnly = ready && personalRouting(saved.mac, saved.cloud) !== undefined;
  return (
    <SettingsSection title="Automatic switching">
      {roles.map(({ machine, label, description }, index) => {
        const selected = saved?.[machine] === props.environmentId;
        return (
          <ListChoiceRow
            key={machine}
            label={label}
            description={description}
            selected={selected}
            separated={index > 0}
            disabled={!isLoaded}
            onPress={() =>
              update((current) => {
                const other = machine === "mac" ? "cloud" : "mac";
                return {
                  [machine]: selected ? undefined : props.environmentId,
                  ...(current[other] === props.environmentId ? { [other]: undefined } : {}),
                };
              })
            }
          />
        );
      })}
      <Text className="px-4 py-3 text-sm text-foreground-muted">
        {textOnly
          ? "Automatic checks your Mac before sending and uses Cloud if your Mac is offline. Only text moves between paired projects. Choose Always Mac or Always Cloud to keep a thread on one machine."
          : !props.supported
            ? "Update Screddy on this machine so it can save and take over unfinished files."
            : ready
              ? "Automatic checks the Mac before sending an eligible follow-up and uses Cloud if it stops responding. Turn on Back up unfinished work on both machines to move files too."
              : "Choose a Mac and a cloud server to turn this on."}
      </Text>
    </SettingsSection>
  );
}
