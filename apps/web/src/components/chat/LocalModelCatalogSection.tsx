import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  LocalChatModel,
  LocalModelCatalog,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { useEffect, useState } from "react";

import { usePersistEnvironmentProviderInstanceMutation } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import { loadLocalModelCatalog, startLocalModelServer } from "./localModelCatalog";
import { localModelInstance, localModelSelectionSlug } from "./localModel";

export function LocalModelCatalogSection(props: {
  readonly environmentId: EnvironmentId;
  readonly onSelected: (instanceId: ProviderInstanceId, model: string) => void;
  readonly loadCatalog?: () => Promise<LocalModelCatalog>;
  readonly startServer?: () => Promise<LocalModelCatalog>;
}) {
  const persist = usePersistEnvironmentProviderInstanceMutation(props.environmentId);
  const loadCatalog = props.loadCatalog ?? loadLocalModelCatalog;
  const startServer = props.startServer ?? startLocalModelServer;
  const [catalog, setCatalog] = useState<LocalModelCatalog | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the picker reads Ollama on the machine running this environment
  useEffect(() => {
    let cancelled = false;
    void loadCatalog().then((next) => {
      if (!cancelled) setCatalog(next);
    });
    return () => {
      cancelled = true;
    };
  }, [loadCatalog]);

  const select = (model: LocalChatModel) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    void localModelInstance({
      baseUrl: "http://127.0.0.1:11434",
      modelId: model.id,
      label: model.name,
      toolCalling: model.toolCalling,
      ...(model.context ? { context: model.context } : {}),
    })
      .then(async (registration) => {
        const result = await persist({ operation: "upsert", ...registration });
        if (result._tag === "Failure") throw squashAtomCommandFailure(result);
        props.onSelected(registration.instanceId, localModelSelectionSlug(model.id));
      })
      .then(
        () => setBusy(false),
        (cause: unknown) => {
          setBusy(false);
          setError(cause instanceof Error ? cause.message : "Could not use that local model.");
        },
      );
  };

  const start = () => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    void startServer().then(
      (next) => {
        setCatalog(next);
        setBusy(false);
      },
      (cause: unknown) => {
        setBusy(false);
        setError(cause instanceof Error ? cause.message : "Could not start Ollama.");
      },
    );
  };

  return (
    <div className="border-t border-border/70 px-2 py-2">
      <p className="px-2 pb-1 text-xs text-muted-foreground">Local · No quota</p>
      {catalog === null ? (
        <p className="px-2 text-sm text-muted-foreground">Checking Ollama…</p>
      ) : (
        <>
          {catalog.message ? <p className="px-2 pb-1 text-sm">{catalog.message}</p> : null}
          {catalog.models.map((model) => (
            <Button
              key={model.id}
              type="button"
              size="sm"
              variant="ghost"
              className="w-full justify-start"
              disabled={busy}
              onClick={() => select(model)}
            >
              {model.name}
              <span className="text-muted-foreground">
                {model.toolCalling ? "Tools" : "Chat only"}
              </span>
            </Button>
          ))}
          {catalog.status === "offline" && catalog.canStart ? (
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={start}>
              {busy ? "Starting Ollama…" : "Start Ollama"}
            </Button>
          ) : null}
        </>
      )}
      {error ? (
        <p className="px-2 pt-1 text-sm text-error-foreground" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
