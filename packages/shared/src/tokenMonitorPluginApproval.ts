// @effect-diagnostics nodeBuiltinImport:off -- Recomputes Token Monitor's sha256 content revision.
import * as NodeCrypto from "node:crypto";
import * as NodePath from "node:path";

import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

/**
 * Token Monitor runs a plug-in only while the files on disk match the revision its user
 * approved, so a copy Screddy updates sits idle until it is approved again.
 */
export const SPEEDOMETER_PLUGIN_ID = "screddy-speedometer";
/** How often readers recheck approval; an older approved copy can keep writing meanwhile. */
export const SPEEDOMETER_APPROVAL_CHECK_MS = 30_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const safeFileName = (name: string) =>
  !name.includes("\\") &&
  name.split("/").every((part) => part !== "" && part !== "." && part !== "..");

const canonical = (value: unknown) =>
  JSON.stringify(value, (_key, inner: unknown) =>
    isRecord(inner)
      ? Object.fromEntries(
          Object.keys(inner)
            .sort()
            .map((key) => [key, inner[key]]),
        )
      : inner,
  );

/** Token Monitor's `contentDigest` (src/electron/plugins/package.js), the value it stores as `trustedRevision`. */
const pluginRevision = (manifest: unknown, files: ReadonlyMap<string, Uint8Array>) =>
  NodeCrypto.createHash("sha256")
    .update(
      canonical([
        "tmplugin-content-v2",
        manifest,
        [...files.keys()]
          .sort()
          .map((name) => [name, Buffer.from(files.get(name)!).toString("base64")]),
      ]),
    )
    .digest("hex");

/** Electron's `app.getPath("appData")` joined with Token Monitor's product name. */
export const tokenMonitorDirectory = (input: {
  readonly platform: NodeJS.Platform;
  readonly homeDirectory: string;
  readonly env: NodeJS.ProcessEnv;
}) => {
  if (input.platform === "win32") {
    const appData =
      input.env.APPDATA || NodePath.win32.join(input.homeDirectory, "AppData", "Roaming");
    return NodePath.win32.join(appData, "Token Monitor");
  }
  if (input.platform === "darwin") {
    return NodePath.posix.join(
      input.homeDirectory,
      "Library",
      "Application Support",
      "Token Monitor",
    );
  }
  const config = input.env.XDG_CONFIG_HOME || NodePath.posix.join(input.homeDirectory, ".config");
  return NodePath.posix.join(config, "Token Monitor");
};

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));

const readAwaitingApproval = Effect.fn("TokenMonitorPluginApproval.readAwaitingApproval")(
  function* (tokenMonitorDir: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const pluginDir = path.join(tokenMonitorDir, "plugins", SPEEDOMETER_PLUGIN_ID);
    if (!(yield* fs.exists(pluginDir))) return false;
    const settings = yield* decodeJson(
      yield* fs.readFileString(path.join(tokenMonitorDir, "settings.json")),
    );
    const states = isRecord(settings) ? settings.pluginStates : undefined;
    const state = isRecord(states) ? states[SPEEDOMETER_PLUGIN_ID] : undefined;
    // Switched off by the user: nothing to approve, and turning it on approves the files.
    if (isRecord(state) && state.enabled === false) return false;
    const manifest = yield* decodeJson(
      yield* fs.readFileString(path.join(pluginDir, "manifest.json")),
    );
    if (!isRecord(manifest) || !Array.isArray(manifest.files)) return false;
    const files = new Map<string, Uint8Array>();
    for (const name of manifest.files) {
      if (typeof name !== "string" || !safeFileName(name)) return false;
      files.set(name, yield* fs.readFile(path.join(pluginDir, name)));
    }
    const trusted = isRecord(state) ? state.trustedRevision : undefined;
    return trusted !== pluginRevision(manifest, files);
  },
);

/**
 * True when the installed speedometer's files are not the revision Token Monitor's user
 * approved. Anything unreadable answers false, which keeps the generic stopped message.
 */
export const speedometerAwaitingApproval = (tokenMonitorDir: string) =>
  readAwaitingApproval(tokenMonitorDir).pipe(Effect.catchCause(() => Effect.succeed(false)));
