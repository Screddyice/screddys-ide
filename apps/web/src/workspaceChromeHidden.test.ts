import * as Schema from "effect/Schema";
import { expect, it } from "vite-plus/test";

import { readLocalStorageValue, writeLocalStorageValue } from "./hooks/useLocalStorage";
import { WORKSPACE_CHROME_HIDDEN_STORAGE_KEY } from "./workspaceChromeHidden";

it("defaults to a visible toolbar and persists a hidden choice", () => {
  expect(readLocalStorageValue(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY, false, Schema.Boolean)).toBe(
    false,
  );

  writeLocalStorageValue(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY, true, false, Schema.Boolean);
  expect(readLocalStorageValue(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY, false, Schema.Boolean)).toBe(
    true,
  );

  writeLocalStorageValue(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY, false, false, Schema.Boolean);
  expect(readLocalStorageValue(WORKSPACE_CHROME_HIDDEN_STORAGE_KEY, false, Schema.Boolean)).toBe(
    false,
  );
});
