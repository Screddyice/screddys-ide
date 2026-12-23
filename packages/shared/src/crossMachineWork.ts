/** A machine's own settings for which work may continue on another machine. */
export interface CrossMachinePolicy {
  /** GitHub accounts whose repositories may move. */
  readonly owners: ReadonlyArray<string>;
  /** Names whose work never moves; null until someone answered. */
  readonly excluded: ReadonlyArray<string> | null;
}

/** Nobody said what must stay, the account is not allowed, or an excluded name was found. */
export type WorkStaysReason = "undecided" | "owner" | "excluded";

/** "Acme-1", "acme 1" and "ACME_1" are the same name. */
const comparable = (value: string) => value.toLowerCase().replace(/[-_\s]/g, "");

/** Whether a name whose work never moves appears in any of the texts. */
export function hasExcludedName(
  excluded: ReadonlyArray<string>,
  texts: ReadonlyArray<string>,
): boolean {
  const names = excluded.map(comparable).filter((name) => name !== "");
  return texts.map(comparable).some((text) => names.some((name) => text.includes(name)));
}

/**
 * Why work must stay on its machine, or null when it may move. `names` holds every place an
 * excluded name may show: the repository, its folder, the project and the thread title.
 */
export function whyWorkStays(
  policy: CrossMachinePolicy,
  work: { readonly owner: string | null; readonly names: ReadonlyArray<string> },
): WorkStaysReason | null {
  if (policy.excluded === null) return "undecided";
  const owner = work.owner?.toLowerCase();
  if (!owner || !policy.owners.some((allowed) => allowed.toLowerCase() === owner)) {
    return "owner";
  }
  return hasExcludedName(policy.excluded, work.names) ? "excluded" : null;
}
