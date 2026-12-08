import {
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import * as ServerConfig from "../config.ts";
import { readImessageStatus } from "./imessageStatus.ts";
import * as TelegramBridge from "./TelegramBridge.ts";

export const telegramHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "telegram",
  Effect.fnUntraced(function* (handlers) {
    const bridge = yield* TelegramBridge.TelegramBridge;
    const config = yield* ServerConfig.ServerConfig;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const guard = <A, E>(effect: Effect.Effect<A, E>) =>
      effect.pipe(Effect.catchCause((cause) => failEnvironmentInternal("internal_error", cause)));
    return handlers
      .handle(
        "imessageStatus",
        Effect.fn("environment.telegram.imessageStatus")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* guard(
            readImessageStatus(config.baseDir).pipe(
              Effect.provideService(FileSystem.FileSystem, fileSystem),
              Effect.provideService(Path.Path, path),
            ),
          );
        }),
      )
      .handle(
        "status",
        Effect.fn("environment.telegram.status")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* guard(bridge.status);
        }),
      )
      .handle(
        "saveToken",
        Effect.fn("environment.telegram.saveToken")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthSettingsWriteScope);
          return yield* guard(bridge.saveToken(args.payload.token));
        }),
      )
      .handle(
        "confirmPairing",
        Effect.fn("environment.telegram.confirmPairing")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthSettingsWriteScope);
          return yield* guard(bridge.confirmPairingCode(args.payload.code));
        }),
      )
      .handle(
        "allow",
        Effect.fn("environment.telegram.allow")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthSettingsWriteScope);
          return yield* guard(bridge.allow(args.payload));
        }),
      )
      .handle(
        "remove",
        Effect.fn("environment.telegram.remove")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthSettingsWriteScope);
          return yield* guard(bridge.removeAllowedUser(args.payload.userId));
        }),
      );
  }),
);
