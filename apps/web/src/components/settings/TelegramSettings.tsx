import type { TelegramBridgeStatus } from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";
import { searchableSetting } from "./settingsSearch";
import {
  allowTelegramUser,
  confirmTelegramPairing,
  loadTelegramBridge,
  removeTelegramUser,
  saveTelegramToken,
} from "./telegramBridge";

function connectionLabel(status: TelegramBridgeStatus | null): string {
  if (status === null) return "Checking…";
  if (status.blockedReason === "stock-t3-home") return "Off for the stock T3 Code home";
  if (!status.configured) return "Off until a bot token is saved";
  if (status.polling && status.botUsername) return `Connected as @${status.botUsername}`;
  if (status.polling) return "Connected";
  return "Saved, waiting to connect";
}

export function TelegramSettingsPanel() {
  const [status, setStatus] = useState<TelegramBridgeStatus | null>(null);
  const [token, setToken] = useState("");
  const [code, setCode] = useState("");
  const [userId, setUserId] = useState("");
  const [chatId, setChatId] = useState("");
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the bridge status from the local server when this settings page opens
  useEffect(() => {
    void loadTelegramBridge().then(setStatus);
  }, []);

  const run = (action: () => Promise<TelegramBridgeStatus>) => {
    if (busy) return;
    setBusy(true);
    void action()
      .then(setStatus)
      .finally(() => setBusy(false));
  };

  return (
    <SettingsPageContainer>
      <SettingsSection id="telegram" title="Telegram">
        <SettingsRow
          {...searchableSetting("telegram-bridge")}
          description="Control threads from your phone. The bridge runs in the background service, so it stays on when this window closes. It is off until a token is saved, and it does not listen for inbound connections."
          status={connectionLabel(status)}
        >
          <div className="mt-3 flex max-w-xl flex-col gap-2">
            <Input
              type="password"
              name="telegram-bot-token"
              autoComplete="off"
              placeholder={status?.configured ? "Token saved" : "Bot token from BotFather"}
              value={token}
              onChange={(event) => setToken(event.target.value)}
              aria-label="Telegram bot token"
            />
            <div className="flex gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => {
                  const next = token;
                  setToken("");
                  run(() => saveTelegramToken(next));
                }}
              >
                Save token
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy || status?.configured !== true}
                onClick={() => run(() => saveTelegramToken(""))}
              >
                Remove token
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  void loadTelegramBridge().then(setStatus);
                }}
              >
                Refresh
              </Button>
            </div>
            {status?.lastError ? (
              <p className="text-sm text-destructive">{status.lastError}</p>
            ) : null}
            {status?.note ? <p className="text-sm text-muted-foreground">{status.note}</p> : null}
          </div>
        </SettingsRow>
        <SettingsRow
          {...searchableSetting("telegram-pairing")}
          description="The first /start from a new Telegram user replies with a code. Confirm it here, or add the user id directly. Anyone else is ignored."
        >
          <div className="mt-3 flex max-w-xl flex-col gap-3">
            <div className="flex gap-2">
              <Input
                name="telegram-pairing-code"
                autoComplete="off"
                placeholder="Pairing code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
                aria-label="Telegram pairing code"
              />
              <Button
                type="button"
                size="sm"
                disabled={busy || code.trim() === ""}
                onClick={() => {
                  const next = code;
                  setCode("");
                  run(() => confirmTelegramPairing(next));
                }}
              >
                Confirm
              </Button>
            </div>
            {status?.pendingPairings.length ? (
              <ul className="text-sm text-muted-foreground">
                {status.pendingPairings.map((pending) => (
                  <li key={pending.code}>
                    {pending.name ?? "Telegram user"} {pending.userId} - {pending.code}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted-foreground">No pairing codes waiting.</p>
            )}
            <div className="flex flex-wrap gap-2">
              <Input
                name="telegram-user-id"
                inputMode="numeric"
                placeholder="User id"
                value={userId}
                onChange={(event) => setUserId(event.target.value)}
                aria-label="Telegram user id"
              />
              <Input
                name="telegram-chat-id"
                inputMode="numeric"
                placeholder="Chat id, if different"
                value={chatId}
                onChange={(event) => setChatId(event.target.value)}
                aria-label="Telegram chat id"
              />
              <Input
                name="telegram-user-label"
                placeholder="Name"
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                aria-label="Telegram user name"
              />
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy || !/^\d+$/.test(userId.trim())}
              onClick={() => {
                const parsedUser = Number(userId.trim());
                const parsedChat = chatId.trim() === "" ? undefined : Number(chatId.trim());
                if (!Number.isSafeInteger(parsedUser)) return;
                if (parsedChat !== undefined && !Number.isSafeInteger(parsedChat)) return;
                run(() =>
                  allowTelegramUser({
                    userId: parsedUser,
                    ...(parsedChat === undefined ? {} : { chatId: parsedChat }),
                    ...(label.trim() ? { label: label.trim() } : {}),
                  }),
                );
                setUserId("");
                setChatId("");
                setLabel("");
              }}
            >
              Allow user
            </Button>
            {status?.allowed.length ? (
              <ul className="flex flex-col gap-2">
                {status.allowed.map((user) => (
                  <li
                    key={`${user.userId}:${user.chatId}`}
                    className="flex items-center gap-2 text-sm"
                  >
                    <span>
                      {user.label ?? "Allowed"} - user {user.userId}, chat {user.chatId}
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => run(() => removeTelegramUser(user.userId))}
                    >
                      Remove
                    </Button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </SettingsRow>
      </SettingsSection>
    </SettingsPageContainer>
  );
}
