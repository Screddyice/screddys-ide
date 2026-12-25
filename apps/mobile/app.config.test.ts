import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

// Keep config parsing independent of local env files and build credentials.
vi.mock("../../scripts/lib/public-config.ts", () => ({
  loadRepoEnv: () => ({
    APP_VARIANT: process.env.APP_VARIANT,
    T3CODE_IOS_PERSONAL_TEAM: process.env.T3CODE_IOS_PERSONAL_TEAM ?? "",
    T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID: process.env.T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID ?? "",
    SCREDDY_CONNECT_ACCOUNT_SHA256: process.env.SCREDDY_CONNECT_ACCOUNT_SHA256 ?? "",
    SCREDDY_HANDOFF_MAC_ID: process.env.SCREDDY_HANDOFF_MAC_ID ?? "",
    SCREDDY_HANDOFF_SRC_ID: process.env.SCREDDY_HANDOFF_SRC_ID ?? "",
  }),
}));

beforeEach(() => {
  vi.stubEnv("SCREDDY_HANDOFF_MAC_ID", "");
  vi.stubEnv("SCREDDY_HANDOFF_SRC_ID", "");
  vi.stubEnv("SCREDDY_CONNECT_ACCOUNT_SHA256", "");
  vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM", "");
  vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID", "");
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function loadConfig(variant: string | undefined) {
  vi.resetModules();
  vi.stubEnv("APP_VARIANT", variant);
  return (await import("./app.config.ts")).default;
}

it.each(["prod", ""])("rejects APP_VARIANT=%j before selecting production IDs", async (value) => {
  await expect(loadConfig(value)).rejects.toThrow(
    "APP_VARIANT must be development, preview, or production.",
  );
});

it.each([
  [undefined, "com.screddy.ide.mobile"],
  ["development", "com.screddy.ide.mobile.dev"],
  ["preview", "com.screddy.ide.mobile.preview"],
  ["production", "com.screddy.ide.mobile"],
])(
  "isolates the Screddy iOS and Android identifiers for APP_VARIANT=%j",
  async (value, identifier) => {
    const config = await loadConfig(value);
    expect(config.ios?.bundleIdentifier).toBe(identifier);
    expect(config.android?.package).toBe(identifier);
    expect(config.name).toMatch(/^Screddy/);
    expect(config.scheme).toMatch(/^screddy-mobile/);
    expect(config.ios?.appleTeamId).toBeUndefined();
    expect(config.extra?.eas?.projectId).toBeUndefined();
    expect(config.updates?.enabled).toBe(false);
    expect(config.ios?.associatedDomains).toBeUndefined();
    expect(config.android?.intentFilters).toBeUndefined();
  },
);

it("pins only a complete pair of distinct environment IDs for a personal build", async () => {
  const mac = "c981e1a9-5bdf-41b8-abd6-6154bfe6308e";
  const src = "d5cbad7f-5729-48c9-ae74-b7d32b9eb1df";
  vi.stubEnv("SCREDDY_HANDOFF_MAC_ID", mac);
  vi.stubEnv("SCREDDY_HANDOFF_SRC_ID", src);
  expect((await loadConfig("production")).extra?.screddyHandoff).toEqual({ mac, src });
  for (const invalid of [mac, "https://example.test", undefined]) {
    vi.stubEnv("SCREDDY_HANDOFF_SRC_ID", invalid);
    await expect(loadConfig("production")).rejects.toThrow("two distinct environment IDs");
  }
  vi.stubEnv("SCREDDY_HANDOFF_MAC_ID", undefined);
  expect((await loadConfig("production")).extra?.screddyHandoff).toBeUndefined();
});

it("keeps the notification plugin from re-adding push entitlements to Personal Team builds", async () => {
  vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM", "1");
  vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID", "com.example.screddy.duo");
  const personal = await loadConfig("production");
  expect(personal.ios?.bundleIdentifier).toBe("com.example.screddy.duo");
  expect(personal.plugins).toContainEqual([
    "expo-notifications",
    expect.objectContaining({ enableRemoteNotifications: false }),
  ]);
  vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM", "0");
  expect((await loadConfig("production")).plugins).toContainEqual([
    "expo-notifications",
    expect.objectContaining({ enableRemoteNotifications: true }),
  ]);
});

it("enables automatic sign-in setup only for an account fingerprint with both hosts", async () => {
  vi.stubEnv("SCREDDY_CONNECT_ACCOUNT_SHA256", "a".repeat(64));
  await expect(loadConfig("production")).rejects.toThrow("account fingerprint");
  vi.stubEnv("SCREDDY_HANDOFF_MAC_ID", "c981e1a9-5bdf-41b8-abd6-6154bfe6308e");
  vi.stubEnv("SCREDDY_HANDOFF_SRC_ID", "d5cbad7f-5729-48c9-ae74-b7d32b9eb1df");
  expect((await loadConfig("production")).extra?.screddyAccountHash).toBe("a".repeat(64));
  vi.stubEnv("SCREDDY_CONNECT_ACCOUNT_SHA256", "user_example");
  await expect(loadConfig("production")).rejects.toThrow("account fingerprint");
});
