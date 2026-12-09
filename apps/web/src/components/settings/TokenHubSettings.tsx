import type { EnvironmentId, UnifiedSettings } from "@t3tools/contracts";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { ensureLocalApi } from "../../localApi";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { PairTokenHubDialog } from "./PairTokenHubDialog";
import { searchableSetting } from "./settingsSearch";
import { SettingsRow, SettingsSection } from "./settingsLayout";

export function TokenHubSettings({
  environmentId,
  environmentLabel,
  tokenHub,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly tokenHub: UnifiedSettings["tokenHub"];
  readonly readOnly: boolean;
}) {
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [pairing, setPairing] = useState(false);

  const unpair = async () => {
    const confirmed = await ensureLocalApi()
      .dialogs.confirm(
        `Unpair ${tokenHub?.url ?? "the token hub"}?\nThis environment stops reading live token stats from the hub. Devices keep reporting to it; only this pairing is removed.`,
        { variant: "destructive" },
      )
      .catch(() => false);
    if (confirmed) updateSettings({ tokenHub: null });
  };

  return (
    <>
      <SettingsSection
        {...searchableSetting("token-hub")}
        headerAction={
          !readOnly && tokenHub === null ? (
            <Button size="xs" variant="outline" onClick={() => setPairing(true)}>
              Pair hub
            </Button>
          ) : null
        }
      >
        {tokenHub === null ? (
          <SettingsRow
            title="No token hub paired."
            description="Pair a Token Monitor hub to show live token usage and limits from every device that reports to it: the Mac, the SRC box, and any cloud environment running the agent."
          />
        ) : (
          <SettingsRow
            title={tokenHub.url}
            description={tokenHub.enabled ? "Reading live device stats." : "Paired but disabled."}
            control={
              !readOnly ? (
                <span className="flex items-center gap-2">
                  <Switch
                    aria-label="Read the token hub"
                    checked={tokenHub.enabled}
                    onCheckedChange={(checked) =>
                      updateSettings({
                        tokenHub: { ...tokenHub, enabled: Boolean(checked) },
                      })
                    }
                  />
                  <Button size="xs" variant="ghost" onClick={() => void unpair()}>
                    Unpair
                  </Button>
                </span>
              ) : null
            }
          />
        )}
      </SettingsSection>
      {pairing && !readOnly ? (
        <PairTokenHubDialog
          open
          onOpenChange={setPairing}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          tokenHub={tokenHub}
        />
      ) : null}
    </>
  );
}
