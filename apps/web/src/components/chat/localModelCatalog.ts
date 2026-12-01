import type { LocalModelCatalog } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import { PrimaryEnvironmentHttpClient } from "~/environments/primary/httpClient";
import { runPrimaryHttp } from "~/lib/runtime";

const unavailable: LocalModelCatalog = {
  status: "offline",
  message: "Local models could not be checked.",
  canStart: false,
  models: [],
};

function readCatalog(
  call: (
    client: Context.Service.Shape<typeof PrimaryEnvironmentHttpClient>,
  ) => Effect.Effect<LocalModelCatalog, unknown>,
): Promise<LocalModelCatalog> {
  return runPrimaryHttp(
    PrimaryEnvironmentHttpClient.pipe(
      Effect.flatMap(call),
      Effect.orElseSucceed(() => unavailable),
    ),
  ).catch(() => unavailable);
}

export function loadLocalModelCatalog(): Promise<LocalModelCatalog> {
  return readCatalog((client) => client.localModels.list({ headers: {} }));
}

export function startLocalModelServer(): Promise<LocalModelCatalog> {
  return readCatalog((client) => client.localModels.serve({ headers: {}, payload: {} }));
}
