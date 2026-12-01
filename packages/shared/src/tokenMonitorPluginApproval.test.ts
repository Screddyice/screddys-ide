import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  SPEEDOMETER_PLUGIN_ID,
  speedometerAwaitingApproval,
  tokenMonitorDirectory,
} from "./tokenMonitorPluginApproval.ts";

// Token Monitor 1.x `contentDigest` (src/electron/plugins/package.js) of the fixture below.
const FIXTURE_REVISION = "650dd227992e14e56f1ba9ea061ce07757af1e128cb9ce778783e527c796ce10";

const setup = (pluginState: Record<string, unknown> | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-token-monitor-" });
    const plugin = path.join(root, "plugins", SPEEDOMETER_PLUGIN_ID);
    yield* fs.makeDirectory(path.join(plugin, "nested"), { recursive: true });
    yield* fs.writeFileString(
      path.join(plugin, "manifest.json"),
      JSON.stringify({
        version: "1.0.0",
        tmApi: 1,
        name: "Fixture",
        id: SPEEDOMETER_PLUGIN_ID,
        backend: "activity.cjs",
        background: true,
        files: ["activity.cjs", "nested/view.mjs"],
      }),
    );
    yield* fs.writeFileString(path.join(plugin, "activity.cjs"), "exports.activate = () => {};\n");
    yield* fs.writeFileString(path.join(plugin, "nested", "view.mjs"), "export default {};\n");
    yield* fs.writeFileString(
      path.join(root, "settings.json"),
      JSON.stringify({
        pluginStates: pluginState === undefined ? {} : { [SPEEDOMETER_PLUGIN_ID]: pluginState },
      }),
    );
    return root;
  });

it.layer(NodeServices.layer)("speedometerAwaitingApproval", (it) => {
  it.effect.each([
    [
      "the approved revision is installed",
      { enabled: true, trustedRevision: FIXTURE_REVISION },
      false,
    ],
    ["a different revision was approved", { enabled: true, trustedRevision: "a".repeat(64) }, true],
    ["the plug-in was never approved", undefined, true],
    ["the user turned the plug-in off", { enabled: false, trustedRevision: "a".repeat(64) }, false],
  ] as const)("when %s", ([, state, expected]) =>
    Effect.gen(function* () {
      const root = yield* setup(state);
      assert.strictEqual(yield* speedometerAwaitingApproval(root), expected);
    }).pipe(Effect.scoped),
  );

  it.effect("is false when Token Monitor has no speedometer installed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const root = yield* fs.makeTempDirectoryScoped({ prefix: "t3-token-monitor-" });
      assert.strictEqual(yield* speedometerAwaitingApproval(root), false);
    }).pipe(Effect.scoped),
  );
});

it("finds Token Monitor's folder where Electron keeps its app data", () => {
  assert.strictEqual(
    tokenMonitorDirectory({ platform: "darwin", homeDirectory: "/fake-home", env: {} }),
    "/fake-home/Library/Application Support/Token Monitor",
  );
  assert.strictEqual(
    tokenMonitorDirectory({
      platform: "win32",
      homeDirectory: "C:\\fake-home",
      env: { APPDATA: "C:\\fake-home\\AppData\\Roaming" },
    }),
    "C:\\fake-home\\AppData\\Roaming\\Token Monitor",
  );
  assert.strictEqual(
    tokenMonitorDirectory({ platform: "linux", homeDirectory: "/fake-home", env: {} }),
    "/fake-home/.config/Token Monitor",
  );
  assert.strictEqual(
    tokenMonitorDirectory({
      platform: "linux",
      homeDirectory: "/fake-home",
      env: { XDG_CONFIG_HOME: "/xdg" },
    }),
    "/xdg/Token Monitor",
  );
});
