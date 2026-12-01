import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import {
  annotateEnvironmentRequest,
  failEnvironmentInternal,
  requireEnvironmentScope,
} from "../auth/http.ts";
import { liveOllamaProbe, readOllamaCatalog, startOllama } from "./catalog.ts";

class LocalModelCatalogError extends Schema.TaggedError<LocalModelCatalogError>()(
  "LocalModelCatalogError",
  { cause: Schema.Defect() },
) {}

export const localModelsHttpApiLayer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "localModels",
  // oxlint-disable-next-line require-yield -- the yields live in each handler; the group builder itself only returns them
  Effect.fnUntraced(function* (handlers) {
    return handlers
      .handle(
        "list",
        Effect.fn("environment.localModels.list")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* Effect.tryPromise({
            try: () => readOllamaCatalog(liveOllamaProbe()),
            catch: (cause) => new LocalModelCatalogError({ cause }),
          }).pipe(Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)));
        }),
      )
      .handle(
        "serve",
        Effect.fn("environment.localModels.serve")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.name);
          yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
          return yield* Effect.tryPromise({
            try: () => startOllama(liveOllamaProbe()),
            catch: (cause) => new LocalModelCatalogError({ cause }),
          }).pipe(Effect.catch((cause) => failEnvironmentInternal("internal_error", cause)));
        }),
      );
  }),
);
