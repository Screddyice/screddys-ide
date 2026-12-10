const RETIRED_MODEL_PICKER_DRIVER = "grok";

export function isRetiredModelPickerDriver(driver: string | null | undefined): boolean {
  return driver === RETIRED_MODEL_PICKER_DRIVER;
}

export interface ModelPickerProvider {
  readonly driver: string;
  readonly instanceId: string;
  readonly enabled: boolean;
  readonly installed?: boolean;
  readonly status?: string;
  readonly availability?: string;
  /** A usage limit is spent, so another account takes the swap. */
  readonly outOfUsage?: boolean | undefined;
  readonly models: ReadonlyArray<{
    readonly slug: string;
    readonly isDefault?: boolean | undefined;
  }>;
}

function canReplaceWith(provider: ModelPickerProvider): boolean {
  return (
    provider.enabled &&
    provider.installed !== false &&
    provider.availability !== "unavailable" &&
    provider.status !== "error" &&
    provider.status !== "disabled" &&
    provider.outOfUsage !== true &&
    !isRetiredModelPickerDriver(provider.driver)
  );
}

/** Cursor Auto when Cursor is ready, otherwise the first other ready provider. */
export function retiredModelReplacement<T extends ModelPickerProvider>(
  providers: ReadonlyArray<T>,
): { readonly instanceId: T["instanceId"]; readonly model: string } | null {
  const usable = (provider: T) =>
    canReplaceWith(provider) && (provider.status === undefined || provider.status === "ready");
  const chosen =
    providers.find((provider) => provider.driver === "cursor" && usable(provider)) ??
    providers.find(usable);
  if (!chosen) return null;
  const model =
    chosen.models.find((entry) => entry.isDefault)?.slug ??
    chosen.models.find((entry) => entry.slug === "auto")?.slug ??
    chosen.models[0]?.slug ??
    (chosen.driver === "cursor" ? "auto" : undefined);
  return model === undefined ? null : { instanceId: chosen.instanceId, model };
}

export function replaceRetiredModelSelection<
  S extends { readonly instanceId: string; readonly model: string },
  T extends ModelPickerProvider,
>(
  selection: S | null | undefined,
  providers: ReadonlyArray<T> | null | undefined,
):
  | S
  | {
      readonly instanceId: T["instanceId"];
      readonly model: string;
    }
  | null {
  if (!selection) return null;
  const current = providers?.find((provider) => provider.instanceId === selection.instanceId);
  const retired = current
    ? isRetiredModelPickerDriver(current.driver)
    : selection.instanceId === RETIRED_MODEL_PICKER_DRIVER;
  if (!retired) return selection;
  const replacement = retiredModelReplacement(providers ?? []);
  if (!replacement) return selection;
  const target = providers?.find((provider) => provider.instanceId === replacement.instanceId);
  return target?.models.some((entry) => entry.slug === selection.model)
    ? { instanceId: replacement.instanceId, model: selection.model }
    : replacement;
}
