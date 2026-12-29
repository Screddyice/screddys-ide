# Screddy Mobile

This is a separate iOS and Android client with its own app identifier and URL scheme. See [Screddy mobile](../../README.md#screddy-mobile) for the Mac and SRC pairing steps. The upstream T3 store apps do not include these changes.

## Quickstart

> [!NOTE]
> Uses native modules so using Expo Go is not supported. You need to use the Expo Dev Client.

Choose an app variant for your build.

- `development` installs the Expo dev client as **Screddy Dev**.
- `preview` installs **Screddy Preview** alongside the other builds.
- `production` builds **Screddy** with the identifier `com.screddy.ide.mobile`.

Run commands from `apps/mobile`.

T3 Connect is optional and disabled in a fresh clone. Public configuration belongs in the
repository-root `.env` or `.env.local`, not an `apps/mobile/.env` file. See
[`../../.env.example`](../../.env.example).

## Personal handoff defaults

Set `SCREDDY_HANDOFF_MAC_ID` and `SCREDDY_HANDOFF_SRC_ID` in the ignored repository-root `.env.local` before building. Each value is the matching host's public `environmentId` from its `/.well-known/t3/environment` descriptor. These two UUIDs are visible in the app bundle. Leave both unset for a generic build. Never put a pairing link or credential in these fields.

A fresh installation uses the two roles once both hosts have been paired. A saved role change or deselection on the phone overrides the defaults. Open **Settings → Environments** and choose a host to see whether the other host is reachable. Each eligible send also checks the matching project, selected model and destination permissions.

### Automatic setup with T3 Connect

For a personal build, configure the repository's public T3 Connect values, both environment IDs and `SCREDDY_CONNECT_ACCOUNT_SHA256` in the ignored root `.env.local`. The latter is the lowercase SHA-256 hex digest of the exact T3 Connect user ID linked to both machines. The digest only selects defaults. The relay authenticates the device and authorizes access. Keep personal builds private.

On first launch, choose **Sign in to T3 Connect**. Screddy checks the signed-in account and adds only the two pinned managed hosts returned by that account. Existing routes and disabled connections are preserved. Removing a default host or setting a role manually stops automatic registration. With no current or remembered project, a new thread selects the unique connected checkout of `github.com/Screddyice/screddys-ide`, preferring the Mac. Turning off the last-project preference keeps the project picker.

## Development

For simulator, emulator, or Android phone development, boot or connect a device, then install the
native client that matches this checkout before starting Metro:

```bash
vp run mobile:install ios [simulator-udid]
# Or: vp run mobile:install android [emulator-or-phone-serial]
vp run dev:client
```

The device argument can be omitted when exactly one device is booted or connected. The helper
compares this checkout's Expo fingerprint and the installed binary with its last install record,
and reuses a matching client. Otherwise it installs the build for that fingerprint from
`~/.cache/t3code/native-clients/artifacts`, then the shared task cache, and builds only when
neither has it. A build runs in the `Mobile Dev Client` workflow (Blacksmith runners with warm
Gradle and ccache state, and a macOS runner for iOS) when `gh` may dispatch workflows on
`Screddyice/screddys-ide` and HEAD is pushed; the helper waits for the client in the shared cache.
Otherwise, or when HEAD lacks your native edits or `T3_NATIVE_CLIENT_BUILD=local` is set, it builds
on this machine. Main's client is built there on every native change, so most checkouts hit. One iOS simulator build serves every iPhone and iPad simulator, and one APK per
ABI (x86_64 or arm64-v8a) serves every emulator and phone of that ABI. Build output goes to the
log file it prints (`T3_NATIVE_CLIENT_VERBOSE=1` streams it instead). Builds are shared back when
your task-cache login (`bash infra/task-cache/install.sh`) can write. `T3_NATIVE_CLIENT_CACHE=read`
skips the upload and `off` skips the shared cache. Physical iPhones still use `vp run ios:dev`.

`--session <name>` installs into an agent-device session opened elsewhere, such as a device pool
or a cloud simulator, instead of a local device: `vp run mobile:install android --session pool-1
--metro http://<this-machine>:8081`. It uses only the cached build (x86_64 by default; `--abi`
for ARM) and fails with the next step when no machine has built this fingerprint yet.

For a read-only decision, run `node ../../scripts/mobile-native-client.ts check <ios|android>
[device]`: exit 0 means compatible, 2 means an install is needed, and 1 means an operational error.
An externally installed client is unverified until the helper installs it once.

Start Metro for an already verified dev client:

```bash
vp run dev:client
```

Metro keeps its transform cache between ordinary starts. If the cache itself is causing stale or
invalid output, clear it for one development-client start:

```bash
vp run dev:client:reset
```

Run that reset once after installing or changing the Uniwind dependency patch. Cached transforms
can otherwise reference its previous pnpm package path. Ordinary Metro starts still keep the cache.

Component edits use Fast Refresh. See [mobile development lifecycle](../../docs/internals/mobile-development.md)
before changing runtime ownership or refresh behavior.

Build and run the local iOS dev client:

```bash
vp run ios:dev
```

After changing a native dependency patch, rerun CocoaPods before rebuilding an existing iOS
project. pnpm gives each patch hash a new package path; Pods can otherwise keep compiling the
previous directory.

If your Xcode account only has a Personal Team, use a bundle identifier you control and opt into the
reduced-capability local build. Personal Team builds omit the widget and share extensions, push
entitlement, and native Sign in with Apple entitlement; builds without this opt-in are unchanged.

```bash
T3CODE_IOS_PERSONAL_TEAM=1 \
T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.example.screddy.dev \
vp run ios:dev
```

Build and install a self-contained Release app that does not need Metro:

```bash
vp run ios:release
```

The Personal Team equivalent also needs a unique bundle identifier:

```bash
T3CODE_IOS_PERSONAL_TEAM=1 \
T3CODE_IOS_PERSONAL_TEAM_BUNDLE_ID=com.example.screddy \
vp run ios:release
```

Build and run the local iOS preview app:

```bash
vp run ios:preview
```

Inspect the resolved Expo config for a variant:

```bash
vp run config:dev
vp run config:preview
```

Run static checks for mobile native code:

```bash
node ../../scripts/mobile-native-static-check.ts
```

The native lint task runs SwiftLint for Swift plus ktlint and detekt for Kotlin. Missing native tools are reported as warnings and skipped locally. CI installs the default toolset from `apps/mobile/Brewfile` before running the native checks.

## EAS Builds

Screddy ships with over-the-air updates disabled. Its build profiles have no upstream Expo project or App Store submission ID. Before distributing a signed build, configure a dedicated Screddy project, signing team, and store entry. Direct pairing works without a hosted relay.

For preview or production EAS environments, set `T3CODE_CLERK_PUBLISHABLE_KEY`,
`T3CODE_CLERK_JWT_TEMPLATE`, and `T3CODE_RELAY_URL`
as EAS environment variables. Expo config maps the canonical values into the mobile build.

Create a PR preview dev-client build manually:

```bash
vp run eas:ios:preview:dev
```

Create a cloud dev-client build:

```bash
vp run eas:ios:dev
```

Create a persistent preview build:

```bash
vp run eas:ios:preview
```

Android equivalents:

```bash
vp run eas:android:dev
vp run eas:android:preview:dev
vp run eas:android:preview
```

## Paired Mission Control on the personal iPhone

The home graph uses connected project groups and their recent, non-archived threads. On the
personal Duo build the Mac can also transfer a snapshot directly to the paired app container.
This is independent of the relay. The device must be reachable through Xcode for updates.
The app checks its cache in the foreground, accepts only the configured Mac environment ID,
and hides snapshots after 30 minutes. It displays the last sync time. Health details start closed.

The Mac helper in `scripts/sync-mobile-context.mjs` reads the running desktop priorities socket,
the desktop's configured physical health reader, and the desktop Connections adapter's
`personal_tasks` tool. Supply the absolute path of the desktop release's
`packages/shared/src/connectionReads.ts` as the second argument. For a source-only check use
`--check` as the first argument. For a transfer use the paired device identifier instead.
The target is limited to `com.screddy.ide.mobile.duo`. The helper checks the copied bytes,
prints only aggregate counts, and removes temporary files. It leaves the general MCP health
filter unchanged. The phone's layout receipt contains only the snapshot timestamp.

On the paired Mac, the user LaunchAgent `com.screddy.mobile-context` runs the bundled helper
every five minutes. To stop transfers, run
`launchctl bootout gui/$(id -u)/com.screddy.mobile-context` and move its plist out of
`~/Library/LaunchAgents`. The most recent snapshot remains in the phone's purgeable cache until
overwritten or cleared.

Drag horizontally on the globe to spin it, then move vertically to tilt it. Hold the
center to reset. Tap a project to open a recent thread or narrow the list. Tap the
Screem icon to record a question. Review the transcript and destination before sending.
Screem uses the newest connected Texting assistant in the selected scope and keeps
that destination for the session. It uses the assistant's existing tools and approval
settings. Only the spoken request goes into the thread. The local read commands use
the paired snapshot after transcription. Transcription uses your configured voice
route. Spoken replies use iOS speech synthesis.
