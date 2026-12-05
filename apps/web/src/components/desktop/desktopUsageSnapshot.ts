import {
  officialAcpRegistryIconUrlForAgentId,
  USAGE_CONTRACT_VERSION,
  type DesktopLimitAccount,
  type DesktopTokenUsagePeriod,
  type DesktopTokenUsageSummary,
  type UsageProviderKind,
} from "@t3tools/contracts";
import { makeWindow } from "@t3tools/shared/usageFormat";
import { isCompatibleUsageContractVersion, type MergedUsage } from "@t3tools/shared/usageMerge";

import { mergeAnsweredUsage, type EnvironmentUsageStatus } from "../../state/usage";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";

/** The window the menu bar reports; readers of the same window share one usage fetch. */
export function currentUsageRange() {
  const now = new Date();
  return { month: makeWindow(30, now), weekStart: makeWindow(7, now).sinceDay };
}

function period(usage: MergedUsage): DesktopTokenUsagePeriod {
  return {
    totalTokens: usage.totalTokens,
    uncachedInputTokens: usage.uncachedInputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    costUsd: usage.records === 0 || usage.costQuality.unpricedShare >= 1 ? null : usage.costUsd,
  };
}

const modelLabel = (model: string) => model.replace(/\p{C}/gu, " ").slice(0, 120);

/** "Claude Ultra Subscription" reads as "Ultra" beside the provider's own name; "Grok account" names no plan. */
function planName(authLabel: string): string | null {
  const name = authLabel
    .replace(/\s+subscription$/i, "")
    .replace(/^(claude|chatgpt|codex|cursor|devin|grok|supergrok)\s+/i, "")
    .trim();
  if (/^account$/i.test(name)) return null;
  return (name || authLabel).slice(0, 120);
}

/** Each usage provider's signed-in plan label, from the first environment that reports one. */
export function usagePlans(
  providersByEnvironment: ReadonlyMap<
    unknown,
    readonly { readonly driver: string; readonly auth: { readonly label?: string | undefined } }[]
  >,
): ReadonlyMap<UsageProviderKind, string> {
  const plans = new Map<UsageProviderKind, string>();
  for (const [kind, { driverKind }] of Object.entries(PROVIDER_PRESENTATION)) {
    for (const providers of providersByEnvironment.values()) {
      const label = providers.find((provider) => provider.driver === driverKind)?.auth.label;
      if (label && !plans.has(kind as UsageProviderKind))
        plans.set(kind as UsageProviderKind, label);
    }
  }
  return plans;
}

export function buildDesktopUsageSnapshot(
  environments: readonly EnvironmentUsageStatus[],
  today: string,
  firstDayOfWeek: string,
  plans: ReadonlyMap<UsageProviderKind, string> = new Map(),
): DesktopTokenUsageSummary | null {
  const month = mergeAnsweredUsage(environments);
  const hasReport = environments.some(
    ({ summary }) =>
      summary !== null &&
      isCompatibleUsageContractVersion(summary.contractVersion, USAGE_CONTRACT_VERSION),
  );
  if (!hasReport) return null;
  const dailyUsage = mergeAnsweredUsage(environments, (bucket) => bucket.day === today);
  const week = mergeAnsweredUsage(environments, (bucket) => bucket.day >= firstDayOfWeek);
  const topModel = month.models.toSorted((a, b) => b.totalTokens - a.totalTokens)[0];
  return {
    today: period(dailyUsage),
    week: period(week),
    month: period(month),
    records: month.records,
    sessions: month.sessions,
    isPartial:
      month.contractMismatches.length > 0 ||
      environments.some(
        ({ summary, error, isConnected, isPending }) =>
          !isConnected ||
          error !== null ||
          isPending ||
          summary?.sources.some(
            ({ status, malformedRecords, refreshing }) =>
              status === "partial" || status === "failed" || malformedRecords > 0 || refreshing,
          ),
      ),
    hasUnpricedUsage: month.costQuality.unpricedShare > 0,
    providers: month.providers
      .toSorted((a, b) => b.totalTokens - a.totalTokens)
      .map((provider) => {
        const authLabel = plans.get(provider.provider);
        const plan = authLabel ? planName(authLabel) : null;
        return {
          label: PROVIDER_PRESENTATION[provider.provider].label,
          ...(plan ? { plan } : {}),
          totalTokens: provider.totalTokens,
          models: month.models
            .filter((model) => model.provider === provider.provider)
            .toSorted((a, b) => b.totalTokens - a.totalTokens)
            .slice(0, 5)
            .map((model) => ({ label: modelLabel(model.model), totalTokens: model.totalTokens })),
        };
      }),
    ...(topModel
      ? { topModel: { label: modelLabel(topModel.model), totalTokens: topModel.totalTokens } }
      : {}),
  };
}

const LIMIT_ACCOUNT_PROVIDERS = ["claude", "codex", "cursor", "grok"] as const;
// Devin runs as an ACP registry agent; its official registry icon identifies it.
const DEVIN_ICON_URL = officialAcpRegistryIconUrlForAgentId("devin");

interface LimitAccountSource {
  readonly driver: string;
  readonly displayName?: string | undefined;
  readonly iconUrl?: string | undefined;
  readonly auth: {
    readonly status: string;
    readonly label?: string | undefined;
    readonly email?: string | undefined;
  };
  readonly usageLimits?:
    | {
        readonly windows: readonly {
          readonly kind: "session" | "weekly" | "monthly" | "other";
          readonly label: string;
          readonly usedPercent: number;
          readonly resetsAt?: string | undefined;
          readonly windowDurationMins?: number | undefined;
        }[];
        readonly unavailable?: unknown;
      }
    | undefined;
}

/**
 * Every signed-in account Screddy reads plan limits for, once each across environments, for
 * Token Monitor's "Screddy accounts" cards. Token Monitor drops the ones it already shows.
 */
export function limitAccounts(
  providersByEnvironment: ReadonlyMap<unknown, readonly LimitAccountSource[]>,
): DesktopLimitAccount[] {
  const accounts = new Map<string, DesktopLimitAccount>();
  for (const providers of providersByEnvironment.values()) {
    for (const source of providers) {
      const provider =
        source.driver === "acpRegistry" && source.iconUrl === DEVIN_ICON_URL
          ? "devin"
          : LIMIT_ACCOUNT_PROVIDERS.find(
              (kind) => PROVIDER_PRESENTATION[kind].driverKind === source.driver,
            );
      const windows = source.usageLimits?.unavailable ? [] : (source.usageLimits?.windows ?? []);
      if (!provider || source.auth.status !== "authenticated" || windows.length === 0) continue;
      const fallbackName = provider === "devin" ? "Devin" : PROVIDER_PRESENTATION[provider].label;
      const name = (source.displayName ?? fallbackName).slice(0, 120);
      const email = source.auth.email?.slice(0, 120) ?? null;
      const key = `${provider}\0${email ?? name}`;
      if (accounts.has(key)) continue;
      accounts.set(key, {
        provider,
        name,
        email,
        plan: source.auth.label ? planName(source.auth.label) : null,
        // Cursor's Overall often repeats a named pool; drop only that repeat.
        windows: windows
          .filter(
            (window) =>
              provider !== "cursor" ||
              window.label !== "Overall" ||
              !windows.some(
                (other) =>
                  other.label !== "Overall" &&
                  other.kind === window.kind &&
                  other.usedPercent === window.usedPercent &&
                  other.resetsAt === window.resetsAt,
              ),
          )
          .slice(0, 8)
          .map((window) => ({
            kind: window.windowDurationMins === 1440 ? ("daily" as const) : window.kind,
            label: window.label.slice(0, 120),
            usedPercent: window.usedPercent,
            resetsAt: window.resetsAt ?? null,
          })),
      });
    }
  }
  return [...accounts.values()];
}
