export function parseNames(text: string): string[] {
  const names = text.split(",").map((name) => name.trim());
  return [...new Set(names.filter((name) => name !== ""))];
}

/** An empty box is undecided (null) and blocks every upload, so excluding nothing has to be typed. */
export function parseExcludedNames(text: string): string[] | null {
  const names = parseNames(text);
  if (names.length === 0) return null;
  return names.length === 1 && names[0]!.toLowerCase() === "none" ? [] : names;
}

export function formatExcludedNames(names: ReadonlyArray<string> | null): string {
  if (names === null) return "";
  return names.length === 0 ? "none" : names.join(", ");
}
