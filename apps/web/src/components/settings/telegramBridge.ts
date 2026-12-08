import type {
  ImessageBridgeStatus,
  TelegramAllowInput,
  TelegramBridgeStatus,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { runPrimaryHttp } from "~/lib/runtime";

const unavailable: TelegramBridgeStatus = {
  configured: false,
  polling: false,
  botUsername: null,
  lastError: "Telegram bridge could not be reached.",
  note: null,
  allowed: [],
  pendingPairings: [],
  blockedReason: null,
};

function call(
  use: (
    client: Context.Service.Shape<typeof PrimaryEnvironmentHttpClient>,
  ) => Effect.Effect<TelegramBridgeStatus, unknown>,
): Promise<TelegramBridgeStatus> {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap(use),
      Effect.orElseSucceed(() => unavailable),
    ),
  ).catch(() => unavailable);
}

export function loadTelegramBridge(): Promise<TelegramBridgeStatus> {
  return call((client) => client.telegram.status({ headers: {} }));
}

export function saveTelegramToken(token: string): Promise<TelegramBridgeStatus> {
  return call((client) => client.telegram.saveToken({ headers: {}, payload: { token } }));
}

export function confirmTelegramPairing(code: string): Promise<TelegramBridgeStatus> {
  return call((client) => client.telegram.confirmPairing({ headers: {}, payload: { code } }));
}

export function allowTelegramUser(payload: TelegramAllowInput): Promise<TelegramBridgeStatus> {
  return call((client) => client.telegram.allow({ headers: {}, payload }));
}

export function removeTelegramUser(userId: number): Promise<TelegramBridgeStatus> {
  return call((client) => client.telegram.remove({ headers: {}, payload: { userId } }));
}

/** Null when the local server could not be asked, as opposed to a bridge that is not set up. */
export function loadImessageBridge(): Promise<ImessageBridgeStatus | null> {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap((client) => client.telegram.imessageStatus({ headers: {} })),
      Effect.orElseSucceed(() => null),
    ),
  ).catch(() => null);
}
