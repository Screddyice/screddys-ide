// @effect-diagnostics nodeBuiltinImport:off -- macOS browser startup runs outside Electron's main thread.
import * as NodeChildProcess from "node:child_process";

// Dia can select a restored tab over a URL delivered in its launch event.
// Launch without a URL and wait for its normal windows to settle before handing off.
const prepareBrowser = `
ObjC.import("AppKit");
ObjC.import("CoreGraphics");
function run(argv) {
  const workspace = $.NSWorkspace.sharedWorkspace;
  const app = workspace.URLForApplicationToOpenURL($.NSURL.URLWithString(argv[0] + "//example.org/"));
  const id = "company.thebrowser.dia";
  if (ObjC.unwrap($.NSBundle.bundleWithURL(app).bundleIdentifier) !== id) return;
  if ($.NSRunningApplication.runningApplicationsWithBundleIdentifier(id).count > 0) return;
  const browser = workspace.launchApplicationAtURLOptionsConfigurationError(
    app, $.NSWorkspaceLaunchWithoutActivation, $.NSDictionary.dictionary, null
  );
  const deadline = Date.now() + 6500;
  let previous = "";
  let stable = 0;
  while (Date.now() < deadline && !browser.terminated) {
    delay(0.15);
    const info = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, 0);
    const ids = ObjC.deepUnwrap(ObjC.castRefToObject(info))
      .filter(w => w.kCGWindowOwnerPID === browser.processIdentifier && w.kCGWindowLayer === 0)
      .map(w => w.kCGWindowNumber).sort().join(",");
    stable = ids && ids === previous ? stable + 1 : 0;
    if (stable >= 10) break;
    previous = ids;
  }
  if (!browser.terminated) browser.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);
}
`;

function prepare(protocol: string): Promise<void> {
  return new Promise((resolve) => {
    NodeChildProcess.execFile(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", prepareBrowser, protocol],
      { timeout: 9000 },
      () => resolve(),
    );
  });
}

export function createExternalOpener(
  open: (url: string) => Promise<void>,
  prepareLaunch = prepare,
) {
  let pending = Promise.resolve();
  return (platform: NodeJS.Platform, url: string) => {
    const protocol = new URL(url).protocol;
    if (platform !== "darwin" || (protocol !== "https:" && protocol !== "http:")) return open(url);
    const next = pending.then(async () => {
      await prepareLaunch(protocol).catch(() => undefined);
      await open(url);
    });
    pending = next.catch(() => undefined);
    return next;
  };
}
