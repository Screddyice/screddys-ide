/** A machine's own settings for which work may continue on another machine. */
export interface CrossMachinePolicy {
  /** GitHub accounts whose repositories may move. */
  readonly owners: ReadonlyArray<string>;
  /** Names whose work never moves; null until someone answered. */
  readonly excluded: ReadonlyArray<string> | null;
}

/** "Acme-1", "acme 1" and "ACME_1" are the same name. */
const comparable = (value: string) => value.toLowerCase().replace(/[-_\s]/g, "");

/**
 * Why work must stay on its machine, or null when it may move. `names` holds every place an
 * excluded name may show: the repository, its folder, the project and the thread title.
 */
export function whyWorkStays(
  policy: CrossMachinePolicy,
  work: { readonly owner: string | null; readonly names: ReadonlyArray<string> },
): string | null {
  if (policy.excluded === null) {
    return "This machine's settings do not say which work must stay on it.";
  }
  const owner = work.owner?.toLowerCase();
  if (!owner || !policy.owners.some((allowed) => allowed.toLowerCase() === owner)) {
    return "The repository's owner is not on this machine's allowed list.";
  }
  const names = work.names.map(comparable);
  const excluded = policy.excluded.map(comparable).filter((name) => name !== "");
  return excluded.some((name) => names.some((value) => value.includes(name)))
    ? "This work is on the machine's excluded list."
    : null;
}
