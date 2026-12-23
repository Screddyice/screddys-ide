import { expect, it } from "vite-plus/test";

import { formatExcludedNames, parseExcludedNames, parseNames } from "./crossMachineNames";

it("splits, trims and de-duplicates names", () => {
  expect(parseNames(" acme, other-org ,,acme")).toEqual(["acme", "other-org"]);
});

it.each([
  ["", null, ""],
  [" , ", null, ""],
  ["None", [], "none"],
  ["client9, none", ["client9", "none"], "client9, none"],
])("reads %j as an exclusion list", (text, names, shown) => {
  expect(parseExcludedNames(text)).toEqual(names);
  expect(formatExcludedNames(names)).toBe(shown);
});
