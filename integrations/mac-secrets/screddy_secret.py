#!/usr/bin/env python3
"""Keychain helpers for Screddy's IDE.

Stores and uses the Mac administrator password, the 1Password account
password, and Bitwarden unlock secrets. Master passwords and API keys are
never logged, never written to a file, and never placed on a process
command line. A Bitwarden session token may be cached in a 0600 file
under $T3CODE_HOME/caches so later CLI calls can reuse an unlock.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ACCOUNT = "screddy"
SERVICES = {
    "admin-password": "screddys-ide.admin-password",
    "1password-password": "screddys-ide.1password-password",
    "bitwarden-password": "screddys-ide.bitwarden-password",
    "bitwarden-client-id": "screddys-ide.bitwarden-client-id",
    "bitwarden-client-secret": "screddys-ide.bitwarden-client-secret",
}
IDE_HOME = Path(os.environ.get("T3CODE_HOME") or (Path.home() / ".screddys-ide"))
LOG_PATH = IDE_HOME / "logs" / "secret-usage.log"
BW_SESSION_FILE = IDE_HOME / "caches" / "bw-session"
BW_LOGIN_TYPE = 1
BRIDGE_CONFIG = IDE_HOME / "imessage-bridge.json"
NOTIFY_SOURCE = "mac-secrets"
MAX_NOTIFY_CHARS = 480

# Frontmost dialogs we will type a password into. Anything else is refused.
ADMIN_BUNDLE_IDS = {
    "com.apple.securityagent",
    "com.apple.SecurityAgent",
    "com.apple.localauthentication.uiagent",
    "com.apple.LocalAuthentication.UIAgent",
    "com.apple.authorizationhost",
}
ADMIN_TITLE_BUNDLES = {
    "com.apple.installer",
    "com.apple.systempreferences",
    "com.apple.systemsettings",
    "com.apple.SystemSettings",
    "com.apple.SoftwareUpdate.ConfigData",
}
ADMIN_TITLE_HINTS = (
    "password",
    "touch id",
    "administrator",
    "authentication",
    "wants to make changes",
    "wants to unlock",
    "required to install",
    "required to modify",
    "authorization",
    "enter your pin",
)
ONEPASSWORD_BUNDLE_IDS = {
    "com.agilebits.onepassword7",
    "com.agilebits.onepassword",
    "com.1password.1password",
    "com.1password.browser-support",
    "2bua8c4s2c.com.1password",
    "com.agilebits.onepassword-osx",
}
ONEPASSWORD_TITLE_HINTS = (
    "unlock",
    "1password",
    "master password",
    "account password",
    "enter your password",
    "sign in",
    "locked",
)


def service_name(key: str) -> str:
    if key in SERVICES:
        return SERVICES[key]
    raise SystemExit(f"unknown secret: {key}")


def redact(text: str) -> str:
    text = re.sub(
        r"https?://127\.0\.0\.1:\d+/bluebubbles/[^/\s]+",
        "http://127.0.0.1:*/bluebubbles/<redacted>",
        text,
    )
    text = re.sub(
        r"(webhookToken|Authorization|Bearer|token|api[_-]?key|password)[\"']?\s*[:=]\s*[\"']?[^\s\"']+",
        r"\1=<redacted>",
        text,
        flags=re.I,
    )
    return text


def usage_command_label(raw: str | None) -> str:
    """Keep only the command name from SUDO_COMMAND. No arguments."""
    if not raw:
        return "sudo"
    parts = raw.strip().split()
    if not parts:
        return "sudo"
    name = Path(parts[0]).name
    return name or "sudo"


def is_admin_auth_dialog(bundle_id: str, title: str) -> bool:
    bid = (bundle_id or "").strip()
    title_l = (title or "").lower()
    if bid in ADMIN_BUNDLE_IDS or bid.lower() in {b.lower() for b in ADMIN_BUNDLE_IDS}:
        return True
    allowed = bid in ADMIN_TITLE_BUNDLES or bid.lower() in {b.lower() for b in ADMIN_TITLE_BUNDLES}
    if not allowed:
        return False
    return any(hint in title_l for hint in ADMIN_TITLE_HINTS)


def is_onepassword_unlock_dialog(bundle_id: str, title: str) -> bool:
    bid = (bundle_id or "").strip()
    title_l = (title or "").lower()
    known = bid in ONEPASSWORD_BUNDLE_IDS or bid.lower() in {b.lower() for b in ONEPASSWORD_BUNDLE_IDS}
    if not known:
        # Some builds use a team-id prefix on the bundle id.
        if "onepassword" not in bid.lower() and "1password" not in bid.lower():
            return False
    if not title:
        return known
    return any(hint in title_l for hint in ONEPASSWORD_TITLE_HINTS) or "1password" in title_l


def write_log(line: str) -> None:
    LOG_PATH.parent.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().astimezone().isoformat(timespec="seconds")
    with LOG_PATH.open("a", encoding="utf-8") as handle:
        handle.write(f"{stamp} {line}\n")


def notify_url() -> str | None:
    if not BRIDGE_CONFIG.is_file():
        return None
    try:
        cfg = json.loads(BRIDGE_CONFIG.read_text())
    except (OSError, json.JSONDecodeError):
        return None
    token = cfg.get("webhookToken")
    if not isinstance(token, str) or not token:
        return None
    host = cfg.get("listenHost") or "127.0.0.1"
    port = cfg.get("listenPort") or 4319
    if host not in {"127.0.0.1", "localhost", "::1"}:
        return None
    return f"http://{host}:{port}/bluebubbles/{token}/notify"


def send_notify(text: str, urgent: bool = True) -> str:
    text = text.strip()
    if len(text) > MAX_NOTIFY_CHARS:
        text = text[: MAX_NOTIFY_CHARS - 1].rsplit(" ", 1)[0] + "…"
    url = notify_url()
    if not url:
        return "notify skipped: bridge config missing"
    body = json.dumps({"text": text, "source": NOTIFY_SOURCE, "urgent": urgent}).encode()
    req = urllib.request.Request(
        url, data=body, method="POST", headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return f"sent ({resp.status})"
    except urllib.error.HTTPError as error:
        detail = redact(error.read().decode("utf-8", "replace")[:200])
        return f"notify failed: HTTP {error.code} {detail}"
    except Exception:
        return "notify failed"


# --- Keychain (Security.framework; secret never appears in argv) ---

def _security():
    import ctypes
    from ctypes import c_char_p, c_int32, c_uint32, c_void_p, POINTER

    sec = ctypes.CDLL("/System/Library/Frameworks/Security.framework/Security")
    sec.SecKeychainFindGenericPassword.argtypes = [
        c_void_p,
        c_uint32,
        c_char_p,
        c_uint32,
        c_char_p,
        POINTER(c_uint32),
        POINTER(c_void_p),
        POINTER(c_void_p),
    ]
    sec.SecKeychainFindGenericPassword.restype = c_int32
    sec.SecKeychainAddGenericPassword.argtypes = [
        c_void_p,
        c_uint32,
        c_char_p,
        c_uint32,
        c_char_p,
        c_uint32,
        c_void_p,
        POINTER(c_void_p),
    ]
    sec.SecKeychainAddGenericPassword.restype = c_int32
    sec.SecKeychainItemDelete.argtypes = [c_void_p]
    sec.SecKeychainItemDelete.restype = c_int32
    sec.SecKeychainItemFreeContent.argtypes = [c_void_p, c_void_p]
    sec.SecKeychainItemFreeContent.restype = c_int32
    sec.SecKeychainItemModifyContent.argtypes = [c_void_p, c_void_p, c_uint32, c_void_p]
    sec.SecKeychainItemModifyContent.restype = c_int32
    return sec


ERR_SUCCESS = 0
ERR_DUP = -25299
ERR_NOT_FOUND = -25300


def keychain_exists(service: str) -> bool:
    import ctypes
    from ctypes import c_uint32, c_void_p, byref

    sec = _security()
    length = c_uint32(0)
    data = c_void_p()
    item = c_void_p()
    status = sec.SecKeychainFindGenericPassword(
        None,
        len(service.encode()),
        service.encode(),
        len(ACCOUNT.encode()),
        ACCOUNT.encode(),
        byref(length),
        byref(data),
        byref(item),
    )
    if data:
        sec.SecKeychainItemFreeContent(None, data)
    return status == ERR_SUCCESS


def keychain_get(service: str) -> str:
    import ctypes
    from ctypes import c_uint32, c_void_p, byref, string_at

    sec = _security()
    length = c_uint32(0)
    data = c_void_p()
    item = c_void_p()
    status = sec.SecKeychainFindGenericPassword(
        None,
        len(service.encode()),
        service.encode(),
        len(ACCOUNT.encode()),
        ACCOUNT.encode(),
        byref(length),
        byref(data),
        byref(item),
    )
    if status != ERR_SUCCESS or not data:
        raise SystemExit(f"keychain item missing or not readable: {service}")
    try:
        return string_at(data, length.value).decode("utf-8")
    finally:
        sec.SecKeychainItemFreeContent(None, data)


def _trusted_paths() -> list[str]:
    paths = []
    for raw in (
        sys.executable,
        "/usr/bin/python3",
        str(Path(__file__).resolve()),
        str(IDE_HOME / "bin" / "screddy-secret"),
        str(IDE_HOME / "bin" / "screddy-askpass"),
        "/Applications/Screddy.app",
    ):
        path = Path(raw)
        if path.exists():
            paths.append(str(path.resolve() if path.is_file() else path))
    # Unique, stable order
    seen: set[str] = set()
    out: list[str] = []
    for path in paths:
        if path not in seen:
            seen.add(path)
            out.append(path)
    return out


def _set_access(sec, item, service: str) -> str:
    """Limit the item to the IDE helper and Python, best effort."""
    import ctypes
    from ctypes import c_void_p, c_char_p, c_int32, POINTER, byref

    try:
        cf = ctypes.CDLL("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation")
        cf.CFStringCreateWithCString.argtypes = [c_void_p, c_char_p, c_int32]
        cf.CFStringCreateWithCString.restype = c_void_p
        cf.CFArrayCreateMutable.argtypes = [c_void_p, ctypes.c_long, c_void_p]
        cf.CFArrayCreateMutable.restype = c_void_p
        cf.CFArrayAppendValue.argtypes = [c_void_p, c_void_p]
        cf.CFArrayAppendValue.restype = None
        cf.CFRelease.argtypes = [c_void_p]
        cf.CFRelease.restype = None
        sec.SecTrustedApplicationCreateFromPath.argtypes = [c_char_p, POINTER(c_void_p)]
        sec.SecTrustedApplicationCreateFromPath.restype = c_int32
        sec.SecAccessCreate.argtypes = [c_void_p, c_void_p, POINTER(c_void_p)]
        sec.SecAccessCreate.restype = c_int32
        sec.SecKeychainItemSetAccess.argtypes = [c_void_p, c_void_p]
        sec.SecKeychainItemSetAccess.restype = c_int32

        kCFStringEncodingUTF8 = 0x08000100
        apps = []
        array = cf.CFArrayCreateMutable(None, 0, None)
        if not array:
            return "acl skipped"
        try:
            for path in _trusted_paths():
                app = c_void_p()
                status = sec.SecTrustedApplicationCreateFromPath(path.encode(), byref(app))
                if status == 0 and app:
                    cf.CFArrayAppendValue(array, app)
                    apps.append(app)
            desc = cf.CFStringCreateWithCString(None, service.encode(), kCFStringEncodingUTF8)
            access = c_void_p()
            status = sec.SecAccessCreate(desc, array, byref(access))
            if desc:
                cf.CFRelease(desc)
            if status != 0 or not access:
                return "acl not set"
            status = sec.SecKeychainItemSetAccess(item, access)
            cf.CFRelease(access)
            if status != 0:
                return "acl not set"
            return "acl limited to helper"
        finally:
            for app in apps:
                cf.CFRelease(app)
            cf.CFRelease(array)
    except Exception:
        return "acl not set"


def keychain_put(service: str, password: str) -> str:
    import ctypes
    from ctypes import c_uint32, c_void_p, byref

    if not password:
        raise SystemExit("password is empty")
    if password.endswith("\n"):
        password = password[:-1]
    if password.endswith("\r"):
        password = password[:-1]
    secret = password.encode("utf-8")
    sec = _security()
    length = c_uint32(0)
    data = c_void_p()
    item = c_void_p()
    status = sec.SecKeychainFindGenericPassword(
        None,
        len(service.encode()),
        service.encode(),
        len(ACCOUNT.encode()),
        ACCOUNT.encode(),
        byref(length),
        byref(data),
        byref(item),
    )
    if data:
        sec.SecKeychainItemFreeContent(None, data)
        data = None
    # Do not call SecKeychainItemSetAccess here: it blocks on a Keychain
    # authorization dialog and can hang unattended. The creating helper can
    # still read the item; other apps get an Allow / Always Allow prompt.
    if status == ERR_SUCCESS and item:
        status = sec.SecKeychainItemModifyContent(item, None, len(secret), secret)
        if status != ERR_SUCCESS:
            raise SystemExit(f"could not update keychain item ({status})")
        return "updated (default keychain ACL; first use may ask Always Allow)"
    item = c_void_p()
    status = sec.SecKeychainAddGenericPassword(
        None,
        len(service.encode()),
        service.encode(),
        len(ACCOUNT.encode()),
        ACCOUNT.encode(),
        len(secret),
        secret,
        byref(item),
    )
    if status != ERR_SUCCESS:
        raise SystemExit(f"could not add keychain item ({status})")
    return "added (default keychain ACL; first use may ask Always Allow)"


# --- Frontmost dialog + secure typing ---

def frontmost_dialog() -> tuple[str, str]:
    script = (
        'tell application "System Events"\n'
        "set p to first application process whose frontmost is true\n"
        'set bid to ""\n'
        "try\n"
        "set bid to bundle identifier of p\n"
        "end try\n"
        'if bid is "" then set bid to name of p\n'
        'set wn to ""\n'
        "try\n"
        "set wn to name of window 1 of p\n"
        "end try\n"
        'return bid & linefeed & wn\n'
        "end tell\n"
    )
    result = subprocess.run(
        ["osascript", "-e", script],
        capture_output=True,
        text=True,
        timeout=8,
        check=False,
    )
    if result.returncode != 0:
        raise SystemExit("could not read the frontmost dialog")
    parts = result.stdout.splitlines()
    bundle = parts[0].strip() if parts else ""
    title = parts[1].strip() if len(parts) > 1 else ""
    return bundle, title


def type_secret(text: str) -> None:
    """Type Unicode into the focused field via CoreGraphics. Not placed in argv."""
    import ctypes
    from ctypes import c_void_p, c_uint32, c_bool, c_ubyte, POINTER, byref

    quartz = ctypes.CDLL(
        "/System/Library/Frameworks/ApplicationServices.framework/Frameworks/CoreGraphics.framework/CoreGraphics"
    )
    quartz.CGEventCreateKeyboardEvent.argtypes = [c_void_p, ctypes.c_uint16, c_bool]
    quartz.CGEventCreateKeyboardEvent.restype = c_void_p
    quartz.CGEventKeyboardSetUnicodeString.argtypes = [c_void_p, c_uint32, c_void_p]
    quartz.CGEventKeyboardSetUnicodeString.restype = None
    quartz.CGEventPost.argtypes = [c_uint32, c_void_p]
    quartz.CGEventPost.restype = None
    quartz.CFRelease.argtypes = [c_void_p]
    quartz.CFRelease.restype = None

    kCGHIDEventTap = 0
    encoded = text.encode("utf-16-le")
    # CoreGraphics wants UniChar (uint16) array, length in UniChars.
    buf = ctypes.create_string_buffer(encoded)
    nchars = len(encoded) // 2
    down = quartz.CGEventCreateKeyboardEvent(None, 0, True)
    if not down:
        raise SystemExit("could not create a keyboard event")
    try:
        quartz.CGEventKeyboardSetUnicodeString(down, nchars, buf)
        quartz.CGEventPost(kCGHIDEventTap, down)
    finally:
        quartz.CFRelease(down)
    up = quartz.CGEventCreateKeyboardEvent(None, 0, False)
    if up:
        quartz.CGEventPost(kCGHIDEventTap, up)
        quartz.CFRelease(up)


def type_return() -> None:
    import ctypes
    from ctypes import c_void_p, c_uint32, c_bool

    quartz = ctypes.CDLL(
        "/System/Library/Frameworks/ApplicationServices.framework/Frameworks/CoreGraphics.framework/CoreGraphics"
    )
    quartz.CGEventCreateKeyboardEvent.argtypes = [c_void_p, ctypes.c_uint16, c_bool]
    quartz.CGEventCreateKeyboardEvent.restype = c_void_p
    quartz.CGEventPost.argtypes = [c_uint32, c_void_p]
    quartz.CGEventPost.restype = None
    quartz.CFRelease.argtypes = [c_void_p]
    quartz.CFRelease.restype = None
    kCGHIDEventTap = 0
    key_return = 36
    down = quartz.CGEventCreateKeyboardEvent(None, key_return, True)
    if down:
        quartz.CGEventPost(kCGHIDEventTap, down)
        quartz.CFRelease(down)
    up = quartz.CGEventCreateKeyboardEvent(None, key_return, False)
    if up:
        quartz.CGEventPost(kCGHIDEventTap, up)
        quartz.CFRelease(up)


# --- 1Password CLI ---

def op_binary() -> str | None:
    return shutil.which("op")


def op_status() -> dict:
    info: dict = {
        "op_installed": False,
        "op_path": None,
        "op_version": None,
        "signed_in": False,
        "desktop_app": None,
        "app_integration": False,
        "notes": [],
    }
    path = op_binary()
    if path:
        info["op_installed"] = True
        info["op_path"] = path
        ver = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=10)
        info["op_version"] = (ver.stdout or ver.stderr).strip().splitlines()[0] if (ver.stdout or ver.stderr) else None
        who = subprocess.run([path, "whoami"], capture_output=True, text=True, timeout=15)
        info["signed_in"] = who.returncode == 0
        if who.returncode != 0:
            err = redact((who.stderr or who.stdout or "").strip().splitlines()[0] if (who.stderr or who.stdout) else "not signed in")
            # Do not include emails or account hints beyond a short status.
            info["notes"].append("CLI is not signed in")
    else:
        info["notes"].append("1Password CLI (op) is not installed")

    apps = {
        "1Password 8": Path("/Applications/1Password.app"),
        "1Password 7": Path("/Applications/1Password 7.app"),
    }
    present = [name for name, loc in apps.items() if loc.exists()]
    info["desktop_app"] = ", ".join(present) if present else "not found"
    if Path("/Applications/1Password.app").exists():
        info["notes"].append(
            "Desktop app integration is available in 1Password 8. Enable Settings → Developer → Integrate with 1Password CLI."
        )
    elif Path("/Applications/1Password 7.app").exists():
        info["notes"].append(
            "1Password 7 is installed. CLI app integration and passkeys need 1Password 8. "
            "op signin also needs the account Secret Key, not just the account password."
        )
        info["notes"].append(
            "Passkeys cannot be exported by the CLI. After an upgrade, the 1Password browser extension or app should handle passkey prompts once the app is unlocked."
        )
    return info


def bw_binary() -> str | None:
    return shutil.which("bw")


def bw_session_path() -> Path:
    return BW_SESSION_FILE


def load_bw_session() -> str | None:
    path = bw_session_path()
    if not path.is_file():
        return None
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass
    token = path.read_text().strip()
    return token or None


def save_bw_session(token: str) -> None:
    path = bw_session_path()
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if path.parent.stat().st_mode & 0o777 != 0o700:
        try:
            os.chmod(path.parent, 0o700)
        except OSError:
            pass
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as handle:
        handle.write(token)
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def session_token_from_unlock_output(raw: str) -> str:
    """Keep the last non-empty line from `bw unlock --raw`. Never log this."""
    lines = [line.strip() for line in (raw or "").splitlines() if line.strip()]
    return lines[-1] if lines else ""


def public_bw_server(server_url: str | None) -> str:
    if not server_url:
        return "bitwarden.com"
    lowered = server_url.lower()
    if "bitwarden.eu" in lowered:
        return "bitwarden.eu"
    if "bitwarden.com" in lowered or "bitwarden.pw" in lowered:
        return "bitwarden.com"
    # Self-hosted: hostname only, no path or credentials.
    try:
        from urllib.parse import urlparse

        host = urlparse(server_url).hostname
        return host or "self-hosted"
    except Exception:
        return "self-hosted"


def keychain_presence(key: str) -> str:
    return "EXISTS" if keychain_exists(service_name(key)) else "MISSING"


def parse_bw_status_json(raw: str) -> dict:
    text = (raw or "").strip()
    if not text:
        return {}
    try:
        data = json.loads(text)
        return data if isinstance(data, dict) else {}
    except json.JSONDecodeError:
        # bw may prefix warnings; take the last JSON object.
        start = text.rfind("{")
        end = text.rfind("}")
        if start >= 0 and end > start:
            try:
                data = json.loads(text[start : end + 1])
                return data if isinstance(data, dict) else {}
            except json.JSONDecodeError:
                return {}
        return {}


def run_bw(args: list[str], *, session: str | None = None, extra_env: dict[str, str] | None = None, timeout: int = 30) -> subprocess.CompletedProcess[str]:
    path = bw_binary()
    if not path:
        raise SystemExit("Bitwarden CLI (bw) is not installed. Install it with: brew install bitwarden-cli")
    env = os.environ.copy()
    if extra_env:
        env.update(extra_env)
    if session:
        env["BW_SESSION"] = session
        cmd = [path, *args]
        if "--session" not in args:
            cmd.extend(["--session", session])
    else:
        cmd = [path, *args]
    return subprocess.run(cmd, capture_output=True, text=True, timeout=timeout, env=env)


def raw_bw_status(session: str | None = None) -> dict:
    if not bw_binary():
        return {"status": "missing"}
    proc = run_bw(["status"], session=session, timeout=20)
    data = parse_bw_status_json(proc.stdout or proc.stderr or "")
    if data:
        return data
    return {"status": "unknown"}


def bw_status() -> dict:
    notes: list[str] = []
    path = bw_binary()
    info: dict = {
        "bw_installed": bool(path),
        "bw_path": path,
        "bw_version": None,
        "status": "missing",
        "server": None,
        "session_cached": False,
        "keychain": {
            "bitwarden-password": keychain_presence("bitwarden-password"),
            "bitwarden-client-id": keychain_presence("bitwarden-client-id"),
            "bitwarden-client-secret": keychain_presence("bitwarden-client-secret"),
        },
        "desktop_app": "Bitwarden" if Path("/Applications/Bitwarden.app").exists() else "not found",
        "notes": notes,
    }
    if not path:
        notes.append("Bitwarden CLI (bw) is not installed. Install it with: brew install bitwarden-cli")
        return info
    ver = subprocess.run([path, "--version"], capture_output=True, text=True, timeout=10)
    version = (ver.stdout or ver.stderr).strip().splitlines()
    info["bw_version"] = version[0] if version else None
    session = load_bw_session()
    info["session_cached"] = bool(session)
    raw = raw_bw_status(session)
    info["status"] = raw.get("status") or "unknown"
    info["server"] = public_bw_server(raw.get("serverUrl"))
    if info["status"] == "unauthenticated":
        if info["keychain"]["bitwarden-client-id"] == "MISSING" or info["keychain"]["bitwarden-client-secret"] == "MISSING":
            notes.append(
                "Vault is signed out. Store the personal API key with "
                "`screddy-secret put bitwarden-client-id` and `screddy-secret put bitwarden-client-secret`, "
                "then run `screddy-secret bw-unlock`."
            )
        else:
            notes.append("Vault is signed out. Run `screddy-secret bw-unlock` to log in with the stored API key.")
    elif info["status"] == "locked":
        if info["keychain"]["bitwarden-password"] == "MISSING":
            notes.append(
                "Vault is locked. Store the master password with `screddy-secret put bitwarden-password`, "
                "then run `screddy-secret bw-unlock`."
            )
        else:
            notes.append("Vault is locked. Run `screddy-secret bw-unlock` to unlock it from the Keychain.")
    return info


def _bw_login_with_api_key() -> None:
    if keychain_presence("bitwarden-client-id") == "MISSING" or keychain_presence("bitwarden-client-secret") == "MISSING":
        raise SystemExit(
            "Bitwarden is signed out. Store the personal API key with "
            "`screddy-secret put bitwarden-client-id` and `screddy-secret put bitwarden-client-secret`. "
            "Get it from the Bitwarden web vault under Settings → Security → Keys → View API key. "
            "Do not paste the values into chat."
        )
    extra = {
        "BW_CLIENTID": keychain_get(service_name("bitwarden-client-id")),
        "BW_CLIENTSECRET": keychain_get(service_name("bitwarden-client-secret")),
    }
    try:
        proc = run_bw(["login", "--apikey"], extra_env=extra, timeout=45)
    finally:
        extra.clear()
    if proc.returncode != 0:
        err = redact((proc.stderr or proc.stdout or "bw login --apikey failed").strip().splitlines()[0] if (proc.stderr or proc.stdout) else "bw login --apikey failed")
        raise SystemExit(err)


def bw_unlock(*, notify: bool = True) -> str:
    """Log in if needed, unlock from the Keychain, and return a session token."""
    session = load_bw_session()
    status = raw_bw_status(session)
    if status.get("status") == "unlocked" and session:
        return session
    if status.get("status") == "unauthenticated" or (not session and status.get("status") not in {"locked", "unlocked"} and raw_bw_status(None).get("status") == "unauthenticated"):
        _bw_login_with_api_key()
        status = raw_bw_status(None)
    if status.get("status") == "unlocked":
        # Unlocked in this environment without a cached token; still require a fresh unlock to capture a session.
        pass
    if keychain_presence("bitwarden-password") == "MISSING":
        raise SystemExit(
            "Bitwarden master password is not in the Keychain. "
            "Store it with `screddy-secret put bitwarden-password`. Do not paste the value into chat."
        )
    extra = {"BW_PASSWORD": keychain_get(service_name("bitwarden-password"))}
    try:
        proc = run_bw(["unlock", "--passwordenv", "BW_PASSWORD", "--raw"], extra_env=extra, timeout=45)
    finally:
        extra.clear()
    if proc.returncode != 0:
        err = redact((proc.stderr or "bw unlock failed").strip().splitlines()[0] if proc.stderr else "bw unlock failed")
        raise SystemExit(err)
    token = session_token_from_unlock_output(proc.stdout or "")
    if not token:
        raise SystemExit("bw unlock returned no session token")
    save_bw_session(token)
    write_log("Bitwarden vault unlocked")
    if notify:
        send_notify("Screddy's IDE just unlocked your Bitwarden vault.")
    confirm = raw_bw_status(token)
    if confirm.get("status") != "unlocked":
        raise SystemExit(f"Bitwarden vault is still {confirm.get('status') or 'unknown'} after unlock")
    return token


def bitwarden_login_items(items: list) -> list:
    logins = []
    for item in items or []:
        if not isinstance(item, dict):
            continue
        try:
            item_type = int(item.get("type") or 0)
        except (TypeError, ValueError):
            continue
        if item_type == BW_LOGIN_TYPE:
            logins.append(item)
    return logins


def match_bitwarden_items(items: list, query: str) -> list:
    logins = bitwarden_login_items(items)
    if not query:
        return logins
    needle = query.lower()

    def title(item: dict) -> str:
        return str(item.get("name") or item.get("title") or "")

    exact = [item for item in logins if title(item).lower() == needle]
    if exact:
        return exact
    partial = [item for item in logins if needle in title(item).lower()]
    if partial:
        return partial
    hits = []
    for item in logins:
        login = item.get("login") or {}
        for entry in login.get("uris") or []:
            uri = entry.get("uri") if isinstance(entry, dict) else str(entry or "")
            if uri and needle in uri.lower():
                hits.append(item)
                break
    return hits


def bitwarden_login_payload(item: dict) -> dict:
    login = item.get("login") or {}
    urls: list[str] = []
    for entry in login.get("uris") or []:
        uri = entry.get("uri") if isinstance(entry, dict) else str(entry or "")
        if uri:
            urls.append(uri)
    return {
        "title": item.get("name") or "(untitled)",
        "username": login.get("username") or "",
        "urls": urls,
        "password": login.get("password") or "",
        "provider": "bitwarden",
    }


def get_bitwarden_login(query: str, *, title_only: bool = False, as_json: bool = False) -> int:
    if not bw_binary():
        print("Bitwarden CLI is not installed. Install it with: brew install bitwarden-cli", file=sys.stderr)
        return 1
    try:
        session = bw_unlock()
    except SystemExit as error:
        print(str(error), file=sys.stderr)
        return 1
    args = ["list", "items"]
    if query:
        args.extend(["--search", query])
    proc = run_bw(args, session=session, timeout=45)
    if proc.returncode != 0:
        print(redact((proc.stderr or "bw list items failed").strip()), file=sys.stderr)
        return proc.returncode
    try:
        items = json.loads(proc.stdout or "[]")
        if not isinstance(items, list):
            raise json.JSONDecodeError("not a list", proc.stdout or "", 0)
    except json.JSONDecodeError:
        print("could not parse Bitwarden list", file=sys.stderr)
        return 1
    hits = match_bitwarden_items(items, query)
    if not hits:
        print("no login items found", file=sys.stderr)
        return 1
    if title_only:
        title = hits[0].get("name") or "(untitled)"
        print(title)
        write_log(f"Bitwarden login title read for {title}")
        return 0
    if len(hits) > 1:
        titles = [str(item.get("name") or "(untitled)") for item in hits[:10]]
        print("several logins match. Be more specific:", file=sys.stderr)
        for title in titles:
            print(f"  {title}", file=sys.stderr)
        return 2
    payload = bitwarden_login_payload(hits[0])
    title = payload["title"]
    write_log(f"Bitwarden login read for {title}")
    send_notify(f"Screddy's IDE just read a Bitwarden login named {title}.")
    if as_json:
        json.dump(payload, sys.stdout)
        sys.stdout.write("\n")
    else:
        print(f"title: {title}")
        print(f"username: {payload['username']}")
        print(f"urls: {', '.join(payload['urls'])}")
        print(f"password: {payload['password']}")
    return 0


def get_login(query: str, *, title_only: bool = False, as_json: bool = False, provider: str = "1password") -> int:
    if provider == "bitwarden":
        return get_bitwarden_login(query, title_only=title_only, as_json=as_json)
    if provider != "1password":
        print("provider must be 1password or bitwarden", file=sys.stderr)
        return 2
    path = op_binary()
    if not path:
        print("1Password CLI is not installed. Install it with: brew install --cask 1password-cli", file=sys.stderr)
        return 1
    status = op_status()
    if not status["signed_in"]:
        print(
            "1Password CLI is not signed in. If 1Password 8 is installed, enable CLI integration in Settings → Developer. "
            "Otherwise `op signin` needs the account Secret Key in addition to the account password stored in Keychain.",
            file=sys.stderr,
        )
        for note in status["notes"]:
            print(note, file=sys.stderr)
        return 1
    # List or get. Never print a password when title_only is set.
    if title_only:
        proc = subprocess.run(
            [path, "item", "list", "--categories", "Login", "--format", "json"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        if proc.returncode != 0:
            print(redact((proc.stderr or "op item list failed").strip()), file=sys.stderr)
            return proc.returncode
        try:
            items = json.loads(proc.stdout or "[]")
        except json.JSONDecodeError:
            print("could not parse 1Password list", file=sys.stderr)
            return 1
        if query:
            items = [item for item in items if query.lower() in str(item.get("title", "")).lower()]
        if not items:
            print("no login items found", file=sys.stderr)
            return 1
        title = items[0].get("title") or "(untitled)"
        print(title)
        return 0

    proc = subprocess.run(
        [path, "item", "get", query, "--format", "json"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    if proc.returncode != 0:
        # Try a search by title first so a short name works.
        listed = subprocess.run(
            [path, "item", "list", "--categories", "Login", "--format", "json"],
            capture_output=True,
            text=True,
            timeout=30,
        )
        match_id = None
        if listed.returncode == 0:
            try:
                items = json.loads(listed.stdout or "[]")
            except json.JSONDecodeError:
                items = []
            hits = [item for item in items if query.lower() == str(item.get("title", "")).lower()]
            if not hits:
                hits = [item for item in items if query.lower() in str(item.get("title", "")).lower()]
            if len(hits) == 1:
                match_id = hits[0].get("id")
            elif len(hits) > 1:
                titles = [str(item.get("title") or "(untitled)") for item in hits[:10]]
                print("several logins match. Be more specific:", file=sys.stderr)
                for title in titles:
                    print(f"  {title}", file=sys.stderr)
                return 2
        if match_id:
            proc = subprocess.run(
                [path, "item", "get", match_id, "--format", "json"],
                capture_output=True,
                text=True,
                timeout=30,
            )
        if proc.returncode != 0:
            print(redact((proc.stderr or "op item get failed").strip()), file=sys.stderr)
            return proc.returncode
    try:
        item = json.loads(proc.stdout or "{}")
    except json.JSONDecodeError:
        print("could not parse 1Password item", file=sys.stderr)
        return 1
    title = item.get("title") or "(untitled)"
    username = ""
    password = ""
    urls: list[str] = []
    for field in item.get("fields") or []:
        purpose = (field.get("purpose") or field.get("id") or field.get("label") or "").lower()
        if purpose in {"username", "concealed"} and field.get("purpose") == "USERNAME":
            username = field.get("value") or username
        elif field.get("purpose") == "USERNAME":
            username = field.get("value") or username
        elif field.get("purpose") == "PASSWORD":
            password = field.get("value") or password
    for url in item.get("urls") or []:
        href = url.get("href") if isinstance(url, dict) else None
        if href:
            urls.append(href)
    payload = {"title": title, "username": username, "urls": urls, "password": password}
    if as_json:
        json.dump(payload, sys.stdout)
        sys.stdout.write("\n")
    else:
        print(f"title: {title}")
        print(f"username: {username}")
        print(f"urls: {', '.join(urls)}")
        print(f"password: {password}")
    return 0


# --- Commands ---

def cmd_put(key: str) -> int:
    service = service_name(key)
    if sys.stdin.isatty():
        # Interactive: do not echo. getpass still keeps the value in this process only.
        import getpass

        password = getpass.getpass(f"Password for {key} (input hidden): ")
    else:
        password = sys.stdin.readline()
        if password.endswith("\n"):
            password = password[:-1]
        if password.endswith("\r"):
            password = password[:-1]
    result = keychain_put(service, password)
    print(f"{key}: {result}")
    return 0


def cmd_exists(key: str) -> int:
    service = service_name(key)
    if keychain_exists(service):
        print(f"EXISTS {key}")
        return 0
    print(f"MISSING {key}")
    return 1


def cmd_askpass() -> int:
    service = SERVICES["admin-password"]
    try:
        password = keychain_get(service)
    except SystemExit as error:
        print(str(error), file=sys.stderr)
        return 1
    label = usage_command_label(os.environ.get("SUDO_COMMAND"))
    line = f"admin password used for {label}"
    write_log(line)
    # Plain iMessage; no paths, ids, or secret values.
    send_notify(f"Screddy's IDE just used your Mac administrator password for the command {label}.")
    # sudo reads the password from stdout. Nothing else goes there.
    sys.stdout.write(password)
    if not password.endswith("\n"):
        sys.stdout.write("\n")
    return 0


def cmd_type_secure(kind: str, submit: bool) -> int:
    bundle, title = frontmost_dialog()
    if kind == "admin":
        ok = is_admin_auth_dialog(bundle, title)
        service = SERVICES["admin-password"]
        used = f"admin password used for macOS authorization dialog"
        message = "Screddy's IDE just typed your Mac administrator password into a system permission dialog."
    elif kind == "1password":
        ok = is_onepassword_unlock_dialog(bundle, title)
        service = SERVICES["1password-password"]
        used = "1Password account password used for 1Password unlock dialog"
        message = "Screddy's IDE just typed your 1Password account password into the 1Password unlock screen."
    else:
        print("kind must be admin or 1password", file=sys.stderr)
        return 2
    if not ok:
        write_log(f"refused to type password; frontmost was not a recognized {kind} dialog")
        print(
            f"refused: the frontmost window is not a recognized {kind} password dialog "
            f"({bundle or 'unknown app'})",
            file=sys.stderr,
        )
        return 3
    try:
        password = keychain_get(service)
    except SystemExit as error:
        print(str(error), file=sys.stderr)
        return 1
    type_secret(password)
    if submit:
        time.sleep(0.05)
        type_return()
    write_log(used)
    send_notify(message)
    print(f"typed into recognized {kind} dialog")
    return 0


def cmd_inspect_dialog() -> int:
    bundle, title = frontmost_dialog()
    print(f"bundle: {bundle}")
    print(f"title: {title}")
    print(f"admin_ok: {is_admin_auth_dialog(bundle, title)}")
    print(f"onepassword_ok: {is_onepassword_unlock_dialog(bundle, title)}")
    return 0


def cmd_op_status() -> int:
    info = op_status()
    json.dump(info, sys.stdout, indent=2)
    sys.stdout.write("\n")
    return 0 if info["op_installed"] else 1


def cmd_bw_status() -> int:
    info = bw_status()
    json.dump(info, sys.stdout, indent=2)
    sys.stdout.write("\n")
    if not info["bw_installed"]:
        return 1
    return 0


def cmd_bw_unlock() -> int:
    try:
        bw_unlock()
    except SystemExit as error:
        print(str(error), file=sys.stderr)
        return 1
    print("unlocked")
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="screddy-secret",
        description="Use Keychain-backed admin, 1Password, and Bitwarden secrets for Screddy's IDE.",
    )
    sub = parser.add_subparsers(dest="cmd", required=True)
    put = sub.add_parser("put", help="read a password from stdin (or a hidden prompt) and store it in Keychain")
    put.add_argument("name", choices=list(SERVICES))
    exists = sub.add_parser("exists", help="check that a Keychain entry exists, without reading its value")
    exists.add_argument("name", choices=list(SERVICES))
    sub.add_parser("askpass", help="SUDO_ASKPASS helper; prints the admin password to stdout")
    typ = sub.add_parser("type-secure", help="type a Keychain password into a recognized system or 1Password dialog")
    typ.add_argument("--kind", choices=("admin", "1password"), required=True)
    typ.add_argument("--submit", action="store_true", help="press Return after typing (SecurityAgent and 1Password unlock)")
    sub.add_parser("inspect-dialog", help="print the frontmost app id and window title, no secrets")
    login = sub.add_parser("get-login", help="fetch a 1Password or Bitwarden login with the CLI")
    login.add_argument("query", nargs="?", default="", help="item title, service name, or id")
    login.add_argument("--provider", choices=("1password", "bitwarden"), default="1password")
    login.add_argument("--title-only", action="store_true", help="print only a matching item title, never a password")
    login.add_argument("--json", action="store_true", dest="as_json")
    sub.add_parser("op-status", help="report whether op is installed and signed in, with no secrets")
    sub.add_parser("bw-status", help="report Bitwarden CLI status and Keychain presence, with no secrets")
    sub.add_parser("bw-unlock", help="unlock Bitwarden from the Keychain and cache a session")
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    if args.cmd == "put":
        return cmd_put(args.name)
    if args.cmd == "exists":
        return cmd_exists(args.name)
    if args.cmd == "askpass":
        return cmd_askpass()
    if args.cmd == "type-secure":
        return cmd_type_secure(args.kind, args.submit)
    if args.cmd == "inspect-dialog":
        return cmd_inspect_dialog()
    if args.cmd == "get-login":
        if not args.title_only and not args.query:
            print("get-login needs a service or item name, or --title-only", file=sys.stderr)
            return 2
        return get_login(args.query, title_only=args.title_only, as_json=args.as_json, provider=args.provider)
    if args.cmd == "op-status":
        return cmd_op_status()
    if args.cmd == "bw-status":
        return cmd_bw_status()
    if args.cmd == "bw-unlock":
        return cmd_bw_unlock()
    parser.print_help()
    return 2


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(130)
