/** The same list the `open-threads-memory` script writes, so either can refresh it. */
export const THREAD_NAMES_MEMORY_LIST = "screddy-ide-open-threads";
const LOW_BATTERY = 0.05;
const MAX_OPEN = 40;
const MAX_RECENT = 15;

/** Fires once per drain: at 5% or less while unplugged, then not again until charging or above 5%. */
export function batteryTrigger(
  armed: boolean,
  battery: { readonly level: number; readonly charging: boolean },
): { readonly fire: boolean; readonly armed: boolean } {
  const low = battery.level <= LOW_BATTERY && !battery.charging;
  if (!low) return { fire: false, armed: true };
  return { fire: armed, armed: false };
}

/** An ISO timestamp, as the app holds them. */
type Instant = string | null | undefined;

interface NamedThread {
  readonly title: string;
  readonly projectId: string;
  readonly lineage: { readonly parentThreadId?: string | null };
  readonly updatedAt: string;
  readonly settledAt: Instant;
  readonly unsettledAt?: Instant;
  readonly snoozedUntil?: Instant;
  readonly lastVisitedAt?: Instant;
}

const millis = (instant: Instant) => (instant ? Date.parse(instant) : null);

/** Names and projects only: the open threads, and the ones used most recently, settled or not. */
export function threadNameFields(
  threads: ReadonlyArray<NamedThread>,
  projectTitleById: ReadonlyMap<string, string>,
  context: { readonly hub: string; readonly now: string },
) {
  const now = Date.parse(context.now);
  const topLevel = threads
    .filter((thread) => !thread.lineage.parentThreadId)
    .map((thread) => ({
      thread,
      lastActive: Math.max(millis(thread.updatedAt) ?? 0, millis(thread.lastVisitedAt) ?? 0),
    }))
    .toSorted((a, b) => b.lastActive - a.lastActive)
    .map(({ thread }) => thread);
  const open = topLevel.filter((thread) => {
    if ((millis(thread.snoozedUntil) ?? 0) > now) return false;
    const settled = millis(thread.settledAt);
    return settled === null || (millis(thread.unsettledAt) ?? 0) > settled;
  });
  const names = (list: ReadonlyArray<NamedThread>) =>
    list
      .map((thread) => {
        const project = projectTitleById.get(thread.projectId);
        return project ? `${thread.title} (${project})` : thread.title;
      })
      .join("\n");
  return {
    hub: context.hub,
    read_at: context.now,
    reason: "battery at 5% or less",
    open_thread_count: open.length,
    open_threads: names(open.slice(0, MAX_OPEN)),
    recent_threads: names(topLevel.slice(0, MAX_RECENT)),
  };
}

/** ClaudeMem files notes by folder; the home folder keeps these with the machine's other notes. */
export function memoryCwd(config: {
  readonly keybindingsConfigPath: string;
  readonly cwd: string;
}): string {
  const dataFolder = config.keybindingsConfigPath.indexOf("/.screddys-ide/");
  return dataFolder > 0 ? config.keybindingsConfigPath.slice(0, dataFolder) : config.cwd;
}
