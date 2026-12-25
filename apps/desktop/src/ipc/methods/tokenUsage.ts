// @effect-diagnostics nodeBuiltinImport:off -- Opens the same user's Token Monitor app by bundle id.
import * as NodeChildProcess from "node:child_process";

import {
  DesktopLimitAccount,
  DesktopTokenUsageMenuState,
  type DesktopTokenUsagePeriod,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { activeThroughputLabel } from "@t3tools/shared/agentSwarm";
import {
  SPEEDOMETER_APPROVAL_CHECK_MS,
  speedometerAwaitingApproval,
} from "@t3tools/shared/tokenMonitorPluginApproval";
import {
  ACTIVE_THROUGHPUT_REFRESH_MS,
  presentTokenMonitorRate,
  holdLiveRateThroughIdle,
  type PresentedTokenRate,
  type TokenMonitorLiveRateMemory,
} from "@t3tools/shared/tokenMonitorSnapshot";
import { formatCount, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { Menu, nativeImage, Tray, webContents, type MenuItemConstructorOptions } from "electron";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";

import * as DesktopAssets from "../../app/DesktopAssets.ts";
import * as DesktopEnvironment from "../../app/DesktopEnvironment.ts";
import * as DesktopTokenMonitorPlugin from "../../app/DesktopTokenMonitorPlugin.ts";
import * as DesktopWindow from "../../window/DesktopWindow.ts";
import * as DesktopIpc from "../DesktopIpc.ts";
import {
  SET_TOKEN_USAGE_MENU_CHANNEL,
  TOKEN_USAGE_MENU_OPEN_ACTION,
  TOKEN_USAGE_MENU_REFRESH_ACTION,
} from "../channels.ts";
import {
  ACCOUNTS_RELATIVE_PATH,
  SNAPSHOT_RELATIVE_PATH,
  TOKEN_MONITOR_BUNDLE_ID,
  parseTokenMonitorSnapshot,
  srLogoClickAction,
  tokenMonitorMenuItems,
  type TokenMonitorMenuState,
} from "./tokenMonitorSection.ts";
import { macTokenMonitorPanelDeps, makeTokenMonitorPanel } from "./tokenMonitorPanel.ts";

interface UsageMenuActions {
  readonly open: () => void;
  readonly refresh: () => void;
}

const SNAPSHOT_POLL = ACTIVE_THROUGHPUT_REFRESH_MS;
/** The Account Usage app rewrites this at least every 5 seconds while its own meter is up. */
const ACCOUNT_USAGE_READING_PATH = [".local", "state", "account-usage", "token-monitor.json"];
const ACCOUNT_USAGE_FRESH_MS = 30_000;

/** Both apps draw the SR logo with a tok/s, so Screddy leaves the menu bar to Account Usage. */
export const accountUsageShowsMeter = (writtenAt: number | null, now: number) =>
  writtenAt !== null && Math.abs(now - writtenAt) < ACCOUNT_USAGE_FRESH_MS;

const LimitAccountsFile = Schema.Struct({
  writtenAt: Schema.Number,
  accounts: Schema.Array(DesktopLimitAccount),
});

/**
 * Token Monitor's tray mode ignores plain activation (`open -b`), so the SR logo relaunches it
 * with --show-popover: the running copy opens its popover and the new process exits at once.
 */
export const TOKEN_MONITOR_OPEN_ARGS = [
  "-n",
  "-b",
  TOKEN_MONITOR_BUNDLE_ID,
  "--args",
  "--show-popover",
] as const;

function openTokenMonitor() {
  NodeChildProcess.execFile(
    "/usr/bin/open",
    [...TOKEN_MONITOR_OPEN_ARGS],
    { timeout: 5_000 },
    () => {},
  );
}

class TokenUsageTrayInitError extends Schema.TaggedError<TokenUsageTrayInitError>()(
  "TokenUsageTrayInitError",
  { cause: Schema.Defect() },
) {}

const EMPTY_MENU: DesktopTokenUsageMenuState = { loading: true, summary: null };

const info = (label: string): MenuItemConstructorOptions => ({ label, enabled: false });

function periodMenu(label: string, usage: DesktopTokenUsagePeriod): MenuItemConstructorOptions {
  return {
    label: `${label} · ${formatTokens(usage.totalTokens)} tokens`,
    submenu: [
      info(`Total tokens  ${formatCount(usage.totalTokens)}`),
      info(`Uncached input  ${formatCount(usage.uncachedInputTokens)}`),
      info(`Cached input  ${formatCount(usage.cachedInputTokens)}`),
      info(`Cache writes  ${formatCount(usage.cacheCreationTokens)}`),
      info(`Output  ${formatCount(usage.outputTokens)}`),
      info(`Reasoning within output  ${formatCount(usage.reasoningTokens)}`),
      ...(usage.costUsd === null ? [] : [info(`Estimated cost  ${formatUsd(usage.costUsd)}`)]),
    ],
  };
}

const COMPACT_UNITS = [
  ["", 1],
  ["K", 1e3],
  ["M", 1e6],
  ["B", 1e9],
  ["T", 1e12],
] as const;

/** At most two significant digits and one unit letter: 4.4M, 12M, 950K, 0. */
export function compactCount(value: number): string {
  if (!Number.isFinite(value)) return "0";
  let unit = 0;
  while (unit < COMPACT_UNITS.length - 1 && Math.abs(value) >= COMPACT_UNITS[unit + 1]![1]) unit++;
  const render = (index: number) => {
    const scaled = value / COMPACT_UNITS[index]![1];
    const text =
      index > 0 && Math.abs(scaled) < 10
        ? scaled.toFixed(1).replace(/\.0$/, "")
        : String(Math.round(scaled));
    return { text, rounded: Math.abs(Number(text)) };
  };
  let out = render(unit);
  // 999.6K rounds to "1000K"; say 1M instead.
  if (out.rounded >= 1000 && unit < COMPACT_UNITS.length - 1) out = render(++unit);
  return `${out.text}${COMPACT_UNITS[unit]![0]}`;
}

/** The text beside the menu bar logo. Same string as the Agent Swarm sidebar rate. */
export function usageTrayTitle(rate: PresentedTokenRate): string {
  return activeThroughputLabel(
    rate.status,
    rate.status === "measured" ? rate.tokensPerSecond : null,
  );
}

/** The menu bar icon's tooltip: today's tokens, then the same active throughput as the title. */
export function usageTrayTooltip(
  { summary }: DesktopTokenUsageMenuState,
  rate: PresentedTokenRate,
): string {
  const today =
    summary === null ? "Screddy Token Usage" : `${formatTokens(summary.today.totalTokens)} tokens`;
  return `${today} · ${usageTrayTitle(rate)}`;
}

export function usageMenuTemplate(
  { loading, summary }: DesktopTokenUsageMenuState,
  actions: UsageMenuActions,
  tokenMonitor: readonly MenuItemConstructorOptions[] = [],
): MenuItemConstructorOptions[] {
  const template = [info("Screddy Token Usage"), { type: "separator" as const }];
  if (summary === null) {
    template.push(info(loading ? "Checking usage…" : "Usage unavailable"));
  } else {
    if (summary.topModel) {
      template.push(
        info(
          `Most used · ${summary.topModel.label} · ${formatTokens(summary.topModel.totalTokens)} tokens in 30 days`,
        ),
      );
    }
    template.push(
      periodMenu("Today", summary.today),
      periodMenu("Last 7 days", summary.week),
      periodMenu("Last 30 days", summary.month),
      info(
        `${formatCount(summary.sessions)} sessions · ${formatCount(summary.records)} usage records in 30 days`,
      ),
    );
    if (summary.providers.length > 0) {
      template.push({
        label: "Providers and top models · 30 days",
        submenu: summary.providers.map((provider) => ({
          label: `${provider.label}${provider.plan ? ` · ${provider.plan}` : ""} · ${formatTokens(provider.totalTokens)} tokens`,
          ...(provider.models.length > 0
            ? {
                submenu: provider.models.map((model) =>
                  info(`${model.label} · ${formatTokens(model.totalTokens)} tokens`),
                ),
              }
            : { enabled: false }),
        })),
      });
    }
    if (summary.isPartial) template.push(info("Some usage sources are unavailable or refreshing"));
    if (summary.hasUnpricedUsage) template.push(info("Cost excludes usage without pricing"));
  }
  template.push(
    ...tokenMonitor,
    { type: "separator" },
    { label: "Refresh", click: actions.refresh },
    { label: "Open Usage in Screddy…", click: actions.open },
  );
  return template;
}

export function startTokenUsageTray(iconPath: string, actions: UsageMenuActions, visible: boolean) {
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  if (icon.isEmpty()) return null;
  let tray: Tray | null = null;
  let usage = EMPTY_MENU;
  let monitor: MenuItemConstructorOptions[] = [];
  let tokenMonitorInstalled = false;
  let rate: PresentedTokenRate = { status: "unavailable", detail: null };
  let shown = { title: "", tooltip: "" };
  // The rate changes every few seconds, so only the title and tooltip follow it. The native
  // menu is built when it opens, not on every rate change.
  function render() {
    if (tray === null) return;
    const next = { title: usageTrayTitle(rate), tooltip: usageTrayTooltip(usage, rate) };
    // Only the compact tok/s sits beside the logo; today's total and the breakdown stay in
    // the tooltip and menu. Fixed-width digits keep the item from shifting as the count changes.
    if (next.title !== shown.title) tray.setTitle(next.title, { fontType: "monospacedDigit" });
    if (next.tooltip !== shown.tooltip) tray.setToolTip(next.tooltip);
    shown = next;
  }
  // Clicking the logo again closes the panel it opened.
  const panel = makeTokenMonitorPanel(macTokenMonitorPanelDeps(openTokenMonitor));
  // No setContextMenu: it would take over the left click that opens Token Monitor's panel.
  const onClick = (button: "left" | "right") => () => {
    if (srLogoClickAction(tokenMonitorInstalled, button) === "open-token-monitor") {
      panel.click();
    } else {
      tray?.popUpContextMenu(Menu.buildFromTemplate(usageMenuTemplate(usage, actions, monitor)));
    }
  };
  // Electron cannot hide a macOS menu bar item, only remove it.
  function setVisible(next: boolean) {
    if (next === (tray !== null)) return;
    if (!next) {
      panel.dispose();
      tray?.destroy();
      tray = null;
      return;
    }
    tray = new Tray(icon);
    tray.on("click", onClick("left"));
    tray.on("right-click", onClick("right"));
    shown = { title: "", tooltip: "" };
    render();
  }
  setVisible(visible);
  return {
    setVisible,
    update(state: DesktopTokenUsageMenuState) {
      usage = state;
      render();
    },
    setTokenMonitor(state: TokenMonitorMenuState, now: number) {
      tokenMonitorInstalled = state.installed;
      rate = presentTokenMonitorRate(state.installed ? state.snapshot : null, now, {
        awaitingApproval: state.awaitingApproval,
      });
      monitor = tokenMonitorMenuItems(state, now, openTokenMonitor);
      render();
    },
    destroy: () => setVisible(false),
  };
}

export const installTokenUsageMenu = Effect.fn("desktop.ipc.installTokenUsageMenu")(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return;
  const assets = yield* DesktopAssets.DesktopAssets;
  const window = yield* DesktopWindow.DesktopWindow;
  const png = (yield* assets.iconPaths).png;
  if (Option.isNone(png)) return;

  const environment = yield* DesktopEnvironment.DesktopEnvironment;
  const fs = yield* FileSystem.FileSystem;
  const accountUsagePath = environment.path.join(
    environment.homeDirectory,
    ...ACCOUNT_USAGE_READING_PATH,
  );
  const readTrayVisible = Effect.gen(function* () {
    const file = yield* fs.stat(accountUsagePath).pipe(Effect.option);
    const writtenAt = Option.flatMap(file, (stat) => stat.mtime);
    const now = yield* Clock.currentTimeMillis;
    return !accountUsageShowsMeter(
      Option.getOrNull(Option.map(writtenAt, (time) => time.getTime())),
      now,
    );
  });
  const visibleAtStart = yield* readTrayVisible;

  let owner: Electron.WebContents | undefined;
  const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
  const tray = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        startTokenUsageTray(
          png.value,
          {
            open: () => {
              void runPromise(
                window.dispatchMenuAction(TOKEN_USAGE_MENU_OPEN_ACTION).pipe(Effect.ignoreCause),
              );
            },
            refresh: () => {
              void runPromise(
                window
                  .dispatchMenuAction(TOKEN_USAGE_MENU_REFRESH_ACTION, {
                    reveal: owner === undefined,
                  })
                  .pipe(Effect.ignoreCause),
              );
            },
          },
          visibleAtStart,
        ),
      catch: (cause) => new TokenUsageTrayInitError({ cause }),
    }).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not create the desktop token usage menu", cause).pipe(
          Effect.as(null),
        ),
      ),
    ),
    (entry) => Effect.sync(() => entry?.destroy()),
  );
  if (tray === null) return;

  // Token Monitor's numbers, from the snapshot its Token Speedometer plug-in writes.
  const snapshotPath = environment.path.join(environment.stateDir, ...SNAPSHOT_RELATIVE_PATH);
  const tokenMonitorDir = DesktopTokenMonitorPlugin.tokenMonitorDirectory(environment);
  // The speedometer plug-in reads this to show the accounts Token Monitor cannot see itself.
  const accountsPath = environment.path.join(environment.stateDir, ...ACCOUNTS_RELATIVE_PATH);
  const encodeAccountsFile = Schema.encodeEffect(Schema.fromJsonString(LimitAccountsFile));
  const writeLimitAccounts = Effect.fn("desktop.tokenUsage.writeLimitAccounts")(
    function* (accounts: readonly DesktopLimitAccount[]) {
      const staging = `${accountsPath}.${process.pid}.tmp`;
      const writtenAt = yield* Clock.currentTimeMillis;
      const text = yield* encodeAccountsFile({ writtenAt, accounts });
      yield* fs.makeDirectory(environment.path.dirname(accountsPath), { recursive: true });
      yield* fs.writeFileString(staging, text, { mode: 0o600 });
      yield* fs.rename(staging, accountsPath);
    },
    Effect.catch((cause) =>
      Effect.logWarning("Could not share Screddy's accounts with Token Monitor", cause),
    ),
  );
  let liveRateMemory: TokenMonitorLiveRateMemory | null = null;
  let approval = { checkedAt: Number.NEGATIVE_INFINITY, waiting: false };
  const readLock = yield* Semaphore.make(1);
  const readSnapshot = Effect.gen(function* () {
    const installed = yield* fs.exists(tokenMonitorDir).pipe(Effect.orElseSucceed(() => false));
    const text = installed
      ? yield* fs.readFileString(snapshotPath).pipe(Effect.option)
      : Option.none<string>();
    const held = holdLiveRateThroughIdle(
      Option.match(text, { onNone: () => null, onSome: parseTokenMonitorSnapshot }),
      liveRateMemory,
    );
    liveRateMemory = held.memory;
    const snapshot = held.snapshot;
    const now = yield* Clock.currentTimeMillis;
    if (!installed) approval = { checkedAt: Number.NEGATIVE_INFINITY, waiting: false };
    else if (now - approval.checkedAt >= SPEEDOMETER_APPROVAL_CHECK_MS) {
      approval = { checkedAt: now, waiting: yield* speedometerAwaitingApproval(tokenMonitorDir) };
    }
    tray.setTokenMonitor({ installed, snapshot, awaitingApproval: approval.waiting }, now);
    tray.setVisible(yield* readTrayVisible);
  }).pipe(readLock.withPermit);
  // The poll also ages a rate that stopped arriving; the watch shows a new one as it is written.
  yield* readSnapshot.pipe(Effect.repeat(Schedule.spaced(SNAPSHOT_POLL)), Effect.forkScoped);
  yield* fs.watch(environment.path.dirname(snapshotPath)).pipe(
    Stream.debounce(Duration.millis(50)),
    Stream.runForEach(() => readSnapshot),
    // The folder appears only once Token Monitor starts sharing.
    Effect.retry(Schedule.spaced(Duration.seconds(30))),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );

  function clear() {
    unbind();
    tray?.update(EMPTY_MENU);
  }
  const clearOnNavigation = ({
    isSameDocument,
    isMainFrame,
  }: Electron.WebContentsDidStartNavigationEventParams) => {
    if (isMainFrame && !isSameDocument) clear();
  };
  function unbind() {
    owner?.off("destroyed", clear);
    owner?.off("render-process-gone", clear);
    owner?.off("did-start-navigation", clearOnNavigation);
    owner = undefined;
  }
  yield* Effect.addFinalizer(() => Effect.sync(unbind));

  const ipc = yield* DesktopIpc.DesktopIpc;
  yield* ipc.handle(
    DesktopIpc.makeIpcMethod({
      channel: SET_TOKEN_USAGE_MENU_CHANNEL,
      payload: DesktopTokenUsageMenuState,
      result: Schema.Void,
      handler: (state, event) =>
        Effect.sync(() => {
          if (event === undefined) return;
          const sender = webContents.fromId(event.sender.id);
          if (sender === undefined || sender.isDestroyed()) return;
          if (sender !== owner) {
            unbind();
            owner = sender;
            owner.on("destroyed", clear);
            owner.on("render-process-gone", clear);
            owner.on("did-start-navigation", clearOnNavigation);
          }
          tray.update(state);
        }).pipe(
          Effect.andThen(
            state.accounts === undefined ? Effect.void : writeLimitAccounts(state.accounts),
          ),
        ),
    }),
  );
});
