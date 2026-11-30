import * as Effect from "effect/Effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { deriveAuthClientMetadata } from "../auth/utils.ts";
import {
  BROWSING_FALLBACK_RESULT_PATH,
  browsingFallbackResultHandler,
  callbackRemoteAddress,
} from "./browsingFallbackCallback.ts";

export const layerBrowsingFallbackResultRoute = HttpRouter.add(
  "POST",
  BROWSING_FALLBACK_RESULT_PATH,
  Effect.gen(function* () {
    const request = yield* HttpServerRequest.HttpServerRequest;
    const ip = deriveAuthClientMetadata({ request }).ipAddress;
    const remote = callbackRemoteAddress(ip, request.headers.host ?? "");
    const raw = yield* request.text;
    const result = browsingFallbackResultHandler(remote, raw);
    return yield* HttpServerResponse.json(result.body, { status: result.status });
  }),
);
