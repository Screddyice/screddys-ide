import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { CHATGPT_USAGE_URL, collectExternalUsageLinks } from "@t3tools/shared/usageLimits";
import { Linking, Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { SymbolView } from "../../components/ui/AppSymbol";
import { ProviderIcon } from "../../components/ProviderIcon";
import { environmentPresentations } from "../../state/presentation";

export function ChatGptUsageSummary({
  selectedEnvironmentIds,
}: {
  selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
}) {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const selected =
    selectedEnvironmentIds === null
      ? presentations
      : new Map([...presentations].filter(([id]) => selectedEnvironmentIds.has(id)));
  const usage = collectExternalUsageLinks(selected).find((link) => link.url === CHATGPT_USAGE_URL);
  if (!usage) return null;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel="Manage ChatGPT shared usage"
      accessibilityHint={usage.accounts.join(", ")}
      className="flex-row items-center gap-3 rounded-2xl bg-grouped-card p-4 active:opacity-70"
      onPress={() => void Linking.openURL(usage.url).catch(() => undefined)}
    >
      <ProviderIcon provider="codex" size={19} />
      <View className="min-w-0 flex-1 gap-1">
        <Text className="font-t3-medium text-sm">Manage ChatGPT usage</Text>
        <Text className="text-xs text-foreground-muted" numberOfLines={2}>
          {usage.accounts.join(", ")}
        </Text>
      </View>
      <SymbolView name="arrow.up.right" size={15} tintColorClassName="accent-icon-muted" />
    </Pressable>
  );
}
