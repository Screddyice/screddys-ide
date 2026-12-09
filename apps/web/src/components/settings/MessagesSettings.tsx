import type { ImessageBridgeStatus } from "@t3tools/contracts";
import { useLocation } from "@tanstack/react-router";
import * as Effect from "effect/Effect";
import { useEffect, useState } from "react";

import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { runPrimaryHttp } from "~/lib/runtime";

import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import { TelegramSettingsSection } from "./TelegramSettings";

const CHANNELS = [
  { id: "imessage", label: "iMessage" },
  { id: "whatsapp", label: "WhatsApp" },
  { id: "slack", label: "Slack" },
  { id: "telegram", label: "Telegram" },
] as const;
type Channel = (typeof CHANNELS)[number]["id"];

/** Search results and old Telegram links land on `#telegram…`; open that app's section. */
export function channelFromHash(hash: string): Channel | null {
  const target = hash.replace(/^#/, "");
  return CHANNELS.find((option) => target.startsWith(option.id))?.id ?? null;
}

/** Null when the local server could not be asked, as opposed to a bridge that is not set up. */
function loadImessageBridge(): Promise<ImessageBridgeStatus | null> {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) => client.telegram.imessageStatus({ headers: {} })),
      Effect.orElseSucceed(() => null),
    ),
  ).catch(() => null);
}

const BLUEBUBBLES_DOWNLOAD = "https://bluebubbles.app/downloads/";

function openLink(url: string) {
  if (window.desktopBridge) void window.desktopBridge.openExternal(url);
  else window.open(url, "_blank", "noopener,noreferrer");
}

function imessageLabel(status: ImessageBridgeStatus | null | undefined): string {
  if (status === undefined) return "Checking…";
  if (status === null) return "Could not ask this Mac";
  if (!status.configured) return status.configError ?? "Not set up";
  if (status.blueBubblesAnswering && status.bridgeAnswering) return "Connected through BlueBubbles";
  if (!status.blueBubblesAnswering) return "BlueBubbles is not answering";
  return "Screddy's bridge is not running";
}

function ImessageSection() {
  const [status, setStatus] = useState<ImessageBridgeStatus | null | undefined>(undefined);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the local server for the bridge's state when this section opens
  useEffect(() => {
    void loadImessageBridge().then(setStatus);
  }, []);
  const modes = status?.configured
    ? [
        status.operator && "assistant chat",
        status.autopilot && "autopilot",
        status.proactive && "proactive updates",
      ].filter(Boolean)
    : [];
  return (
    <SettingsSection id="imessage" title="iMessage">
      <SettingsRow
        title="Text Screddy on iMessage"
        description="BlueBubbles runs Messages on this Mac; Screddy's bridge turns texts into threads."
        status={imessageLabel(status)}
      >
        {status?.configured ? (
          <ul className="mt-3 flex max-w-xl flex-col gap-1 text-sm text-muted-foreground">
            <li>
              BlueBubbles server{status.blueBubblesUrl ? ` at ${status.blueBubblesUrl}` : ""}:{" "}
              {status.blueBubblesAnswering ? "answering" : "not answering"}
            </li>
            <li>Screddy's bridge: {status.bridgeAnswering ? "running" : "not running"}</li>
            <li>
              {status.allowedSenders} {status.allowedSenders === 1 ? "address" : "addresses"}{" "}
              allowed to text it
            </li>
            {modes.length > 0 ? <li>On: {modes.join(", ")}</li> : null}
          </ul>
        ) : (
          <p className="mt-3 max-w-xl text-sm text-muted-foreground">
            Install BlueBubbles Server on this Mac, then follow the README's "Text Screddy over
            iMessage" steps to start the bridge.
          </p>
        )}
        <div className="mt-3 flex gap-2">
          {status?.configured ? null : (
            <Button type="button" size="sm" onClick={() => openLink(BLUEBUBBLES_DOWNLOAD)}>
              Download BlueBubbles
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => {
              setStatus(undefined);
              void loadImessageBridge().then(setStatus);
            }}
          >
            Refresh
          </Button>
        </div>
      </SettingsRow>
    </SettingsSection>
  );
}

function ComingSection({ channel, how }: { channel: string; how: string }) {
  return (
    <SettingsSection id={channel.toLowerCase()} title={channel}>
      <SettingsRow
        title={`Text Screddy on ${channel}`}
        description={how}
        status="Not available yet"
      />
    </SettingsSection>
  );
}

/** Settings › Messages: pick how you text Screddy from your phone. */
export function MessagesSettingsPanel() {
  const hash = useLocation({ select: (location) => location.hash });
  const fromHash = channelFromHash(hash);
  const [choice, setChoice] = useState({ hash, channel: fromHash ?? ("imessage" as Channel) });
  // A new hash (a search result clicked while here) wins over the last pick.
  const channel = choice.hash === hash ? choice.channel : (fromHash ?? choice.channel);
  return (
    <SettingsPageContainer>
      <SettingsSection id="messages" title="Messages">
        <SettingsRow
          {...searchableSetting("messages-channel")}
          description="Control threads from your phone by texting Screddy. Choose the app you want to use."
        >
          <div className="mt-3">
            <ToggleGroup
              aria-label="Messaging app"
              variant="segmented"
              value={[channel]}
              onValueChange={(next) => {
                const picked = CHANNELS.find((option) => option.id === next[0]);
                if (picked) setChoice({ hash, channel: picked.id });
              }}
            >
              {CHANNELS.map((option) => (
                <Toggle key={option.id} value={option.id}>
                  {option.label}
                </Toggle>
              ))}
            </ToggleGroup>
          </div>
        </SettingsRow>
      </SettingsSection>
      {channel === "imessage" ? <ImessageSection /> : null}
      {channel === "whatsapp" ? (
        <ComingSection
          channel="WhatsApp"
          how="Link a spare WhatsApp number by scanning a QR code."
        />
      ) : null}
      {channel === "slack" ? (
        <ComingSection
          channel="Slack"
          how="Install a Screddy app in your Slack workspace and message it."
        />
      ) : null}
      {channel === "telegram" ? <TelegramSettingsSection /> : null}
    </SettingsPageContainer>
  );
}
