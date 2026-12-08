import * as Schema from "effect/Schema";

const TelegramUserId = Schema.Int.check(Schema.isGreaterThan(0));

export const TelegramAllowedUser = Schema.Struct({
  userId: TelegramUserId,
  chatId: Schema.Int,
  label: Schema.optional(Schema.String),
});
export type TelegramAllowedUser = typeof TelegramAllowedUser.Type;

export const TelegramPendingPairing = Schema.Struct({
  userId: TelegramUserId,
  chatId: Schema.Int,
  code: Schema.String,
  expiresAt: Schema.Int,
  name: Schema.optional(Schema.String),
});
export type TelegramPendingPairing = typeof TelegramPendingPairing.Type;

/** What Settings shows. The bot token is never part of this. */
export const TelegramBridgeStatus = Schema.Struct({
  configured: Schema.Boolean,
  polling: Schema.Boolean,
  botUsername: Schema.NullOr(Schema.String),
  lastError: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  allowed: Schema.Array(TelegramAllowedUser),
  pendingPairings: Schema.Array(TelegramPendingPairing),
  blockedReason: Schema.NullOr(Schema.Literal("stock-t3-home")),
});
export type TelegramBridgeStatus = typeof TelegramBridgeStatus.Type;

export const TelegramTokenInput = Schema.Struct({
  token: Schema.String.check(Schema.isMaxLength(256)),
});
export type TelegramTokenInput = typeof TelegramTokenInput.Type;

export const TelegramPairingInput = Schema.Struct({
  code: Schema.String.check(Schema.isMaxLength(32)),
});
export type TelegramPairingInput = typeof TelegramPairingInput.Type;

export const TelegramAllowInput = Schema.Struct({
  userId: TelegramUserId,
  chatId: Schema.optional(Schema.Int),
  label: Schema.optional(Schema.String.check(Schema.isMaxLength(80))),
});
export type TelegramAllowInput = typeof TelegramAllowInput.Type;

export const TelegramRemoveInput = Schema.Struct({
  userId: TelegramUserId,
});
export type TelegramRemoveInput = typeof TelegramRemoveInput.Type;

/** The iMessage bridge (BlueBubbles) as Settings › Messages shows it. Never carries the password. */
export const ImessageBridgeStatus = Schema.Struct({
  configured: Schema.Boolean,
  configError: Schema.NullOr(Schema.String),
  blueBubblesUrl: Schema.NullOr(Schema.String),
  blueBubblesAnswering: Schema.Boolean,
  bridgeAnswering: Schema.Boolean,
  allowedSenders: Schema.Int,
  operator: Schema.Boolean,
  autopilot: Schema.Boolean,
  proactive: Schema.Boolean,
});
export type ImessageBridgeStatus = typeof ImessageBridgeStatus.Type;
