// @effect-diagnostics nodeBuiltinImport:off -- Temp files check the 0600 mode and the poller lock.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { openPollerLock, writePrivateFile, writeTelegramConfig } from "./store.ts";
import { EMPTY_TELEGRAM_CONFIG } from "./logic.ts";

describe("telegram files", () => {
  it("writes the config as owner-read-write only", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "telegram-store-"));
    const file = NodePath.join(dir, "secret.txt");
    writePrivateFile(file, "not-a-real-token\n");
    expect(NodeFS.statSync(file).mode & 0o777).toBe(0o600);
    writeTelegramConfig(dir, { ...EMPTY_TELEGRAM_CONFIG, updateOffset: 3 });
    const config = NodePath.join(dir, "telegram.json");
    expect(NodeFS.statSync(config).mode & 0o777).toBe(0o600);
    expect(NodeFS.readFileSync(config, "utf8")).not.toContain("not-a-real-token");
  });

  it("lets one poller hold the lock until it exits", () => {
    const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "telegram-lock-"));
    const file = NodePath.join(dir, "telegram-poller.lock");
    const alive = new Set([11]);
    const first = openPollerLock(file, 11, (pid) => alive.has(pid));
    const second = openPollerLock(file, 22, (pid) => alive.has(pid));
    expect(first.tryAcquire()).toBe(true);
    expect(second.tryAcquire()).toBe(false);
    first.release();
    expect(second.tryAcquire()).toBe(true);
    second.release();
    alive.delete(11);
    const crashed = openPollerLock(file, 11, (pid) => alive.has(pid));
    expect(crashed.tryAcquire()).toBe(true);
    crashed.release();
    const taken = openPollerLock(file, 33, (pid) => pid === 11 || alive.has(pid));
    NodeFS.writeFileSync(file, "11\n");
    expect(taken.tryAcquire()).toBe(false);
  });
});
