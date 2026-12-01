// @effect-diagnostics nodeBuiltinImport:off -- The token file mode and the single-poller lock are native file operations.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { EMPTY_TELEGRAM_CONFIG, parseTelegramConfig, type TelegramConfig } from "./logic.ts";

const TELEGRAM_CONFIG_NAME = "telegram.json";
const TELEGRAM_TOKEN_NAME = "telegram-token";
const TELEGRAM_LOCK_NAME = "telegram-poller.lock";

const KEYCHAIN_SERVICE = "com.screddy.screddys-ide.telegram";

const KEYCHAIN_SCRIPT = `
import ctypes, sys
from ctypes import c_uint32, c_void_p, c_char_p, c_int32, POINTER, byref
sec = ctypes.CDLL("/System/Library/Frameworks/Security.framework/Security")
sec.SecKeychainFindGenericPassword.argtypes = [c_void_p, c_uint32, c_char_p, c_uint32, c_char_p, POINTER(c_uint32), POINTER(c_void_p), POINTER(c_void_p)]
sec.SecKeychainFindGenericPassword.restype = c_int32
sec.SecKeychainAddGenericPassword.argtypes = [c_void_p, c_uint32, c_char_p, c_uint32, c_char_p, c_uint32, c_void_p, POINTER(c_void_p)]
sec.SecKeychainAddGenericPassword.restype = c_int32
sec.SecKeychainItemModifyContent.argtypes = [c_void_p, c_void_p, c_uint32, c_void_p]
sec.SecKeychainItemModifyContent.restype = c_int32
sec.SecKeychainItemDelete.argtypes = [c_void_p]
sec.SecKeychainItemDelete.restype = c_int32
sec.SecKeychainItemFreeContent.argtypes = [c_void_p, c_void_p]
sec.SecKeychainItemFreeContent.restype = c_int32
SERVICE = ${JSON.stringify(KEYCHAIN_SERVICE)}.encode()
ACCOUNT = b"bot-token"
action = sys.argv[1]
def find():
    length = c_uint32(0)
    data = c_void_p()
    item = c_void_p()
    status = sec.SecKeychainFindGenericPassword(None, len(SERVICE), SERVICE, len(ACCOUNT), ACCOUNT, byref(length), byref(data), byref(item))
    return status, length, data, item
if action == "get":
    status, length, data, item = find()
    if status != 0 or not data:
        sys.exit(1)
    sys.stdout.buffer.write(ctypes.string_at(data, length.value))
    sec.SecKeychainItemFreeContent(None, data)
elif action == "put":
    secret = sys.stdin.buffer.read()
    if secret.endswith(b"\\n"):
        secret = secret[:-1]
    if not secret:
        sys.exit(2)
    status, length, data, item = find()
    if data:
        sec.SecKeychainItemFreeContent(None, data)
    if status == 0 and item:
        sys.exit(0 if sec.SecKeychainItemModifyContent(item, None, len(secret), secret) == 0 else 1)
    item = c_void_p()
    status = sec.SecKeychainAddGenericPassword(None, len(SERVICE), SERVICE, len(ACCOUNT), ACCOUNT, len(secret), secret, byref(item))
    sys.exit(0 if status == 0 else 1)
elif action == "delete":
    status, length, data, item = find()
    if data:
        sec.SecKeychainItemFreeContent(None, data)
    if status == 0 and item:
        sec.SecKeychainItemDelete(item)
else:
    sys.exit(2)
`;

export function writePrivateFile(filePath: string, contents: string): void {
  NodeFS.mkdirSync(NodePath.dirname(filePath), { recursive: true, mode: 0o700 });
  NodeFS.writeFileSync(filePath, contents, { mode: 0o600 });
  NodeFS.chmodSync(filePath, 0o600);
}

function readPrivateFile(filePath: string): string | null {
  try {
    return NodeFS.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function configPath(baseDir: string): string {
  return NodePath.join(baseDir, TELEGRAM_CONFIG_NAME);
}

function tokenPath(baseDir: string): string {
  return NodePath.join(baseDir, TELEGRAM_TOKEN_NAME);
}

export function readTelegramFiles(
  baseDir: string,
  now: number,
): { readonly config: TelegramConfig; readonly embeddedToken: string | null } {
  const text = readPrivateFile(configPath(baseDir));
  if (text === null) return { config: EMPTY_TELEGRAM_CONFIG, embeddedToken: null };
  try {
    return parseTelegramConfig(JSON.parse(text) as unknown, now);
  } catch {
    return { config: EMPTY_TELEGRAM_CONFIG, embeddedToken: null };
  }
}

export function writeTelegramConfig(baseDir: string, config: TelegramConfig): void {
  writePrivateFile(configPath(baseDir), `${JSON.stringify(config, null, 2)}\n`);
}

function keychain(
  platform: string,
  action: "get" | "put" | "delete",
  token?: string,
): { readonly ok: boolean; readonly stdout: string } {
  if (platform !== "darwin") return { ok: false, stdout: "" };
  const result = NodeChildProcess.spawnSync("python3", ["-c", KEYCHAIN_SCRIPT, action], {
    input: token,
    encoding: "utf8",
    timeout: 5_000,
    windowsHide: true,
  });
  return { ok: result.status === 0, stdout: result.stdout ?? "" };
}

export interface TokenStore {
  read(): string | null;
  write(token: string): void;
  clear(): void;
}

/** Keychain on macOS, with the secret on stdin. A 0600 file is the fallback and is not logged. */
export function createTokenStore(baseDir: string, platform: string): TokenStore {
  const file = tokenPath(baseDir);
  return {
    read() {
      const saved = keychain(platform, "get");
      if (saved.ok && saved.stdout.trim()) return saved.stdout.trim();
      const fromFile = readPrivateFile(file)?.trim();
      return fromFile ? fromFile : null;
    },
    write(token: string) {
      if (keychain(platform, "put", token).ok) {
        NodeFS.rmSync(file, { force: true });
        return;
      }
      writePrivateFile(file, token);
    },
    clear() {
      keychain(platform, "delete");
      NodeFS.rmSync(file, { force: true });
    },
  };
}

export function stockHomeBlocked(baseDir: string): boolean {
  return NodePath.resolve(baseDir) === NodePath.resolve(NodeOS.homedir(), ".t3");
}

export function pollerLockPath(baseDir: string): string {
  return NodePath.join(baseDir, TELEGRAM_LOCK_NAME);
}

export function tokenFingerprint(token: string): string {
  return NodeCrypto.createHash("sha256").update(token).digest("hex").slice(0, 12);
}

export interface PollerLock {
  tryAcquire(): boolean;
  release(): void;
}

export function openPollerLock(
  filePath: string,
  pid: number = process.pid,
  alive: (candidate: number) => boolean = (candidate) => {
    if (candidate === pid) return true;
    try {
      process.kill(candidate, 0);
      return true;
    } catch {
      return false;
    }
  },
): PollerLock {
  return {
    tryAcquire() {
      try {
        const fd = NodeFS.openSync(filePath, "wx", 0o600);
        NodeFS.writeSync(fd, `${pid}\n`);
        NodeFS.closeSync(fd);
        NodeFS.chmodSync(filePath, 0o600);
        return true;
      } catch (error) {
        const code = error instanceof Error && "code" in error ? error.code : undefined;
        if (code !== "EEXIST") return false;
      }
      const current = Number.parseInt(readPrivateFile(filePath)?.trim() ?? "", 10);
      if (current === pid) return true;
      if (Number.isFinite(current) && alive(current)) return false;
      NodeFS.rmSync(filePath, { force: true });
      try {
        const fd = NodeFS.openSync(filePath, "wx", 0o600);
        NodeFS.writeSync(fd, `${pid}\n`);
        NodeFS.closeSync(fd);
        return true;
      } catch {
        return false;
      }
    },
    release() {
      const current = Number.parseInt(readPrivateFile(filePath)?.trim() ?? "", 10);
      if (current === pid) NodeFS.rmSync(filePath, { force: true });
    },
  };
}
