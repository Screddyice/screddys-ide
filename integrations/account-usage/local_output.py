"""Numeric fallback for a stalled Token Monitor archive. No message content is retained."""

from collections import deque
from datetime import datetime, timezone, timedelta
import json
import hashlib
import re
from pathlib import Path
import time

HOME = Path.home()
SYNC = HOME / ".screddys-ide/userdata/agent-sync"
ROOTS = [
    HOME / p
    for p in (".codex/sessions", ".claude/projects", "TeamNebula/team-context/projects")
]


def subagent_files(parent, now):
    """Subagents write beside their session, which stays silent while it waits for them."""
    found = {}
    for path in parent.with_suffix("").glob("subagents/**/agent-*.jsonl"):
        try:
            stat = path.stat()
            if now - 90 <= stat.st_mtime <= now + 2 and path.is_file():
                found[path] = stat.st_mtime
        except OSError:
            continue
    return found


def recent_files(now):
    recent = {}
    seen = set()
    for age in (0, 1):
        date = datetime.fromtimestamp(now, timezone.utc) - timedelta(days=age)
        try:
            with (SYNC / (date.strftime("%Y-%m-%d") + ".jsonl")).open("rb") as f:
                f.seek(max(0, f.seek(0, 2) - 524288))
                lines = f.read(524288).splitlines()
        except OSError:
            continue
        for line in reversed(lines):
            try:
                row = json.loads(line)
                if row.get("provider") not in ("codex", "claude"):
                    continue
                path = Path(row["transcriptPath"])
                if path.suffix != ".jsonl" or not any(p in path.parents for p in ROOTS):
                    continue
                if path in seen:
                    continue
                seen.add(path)
                if path.resolve() != path:
                    continue
                if row["provider"] == "claude":
                    recent.update(subagent_files(path, now))
                stat = path.stat()
                if now - 90 <= stat.st_mtime <= now + 2 and path.is_file():
                    recent[path] = stat.st_mtime
                if len(recent) >= 32:
                    break
            except (
                OSError,
                ValueError,
                TypeError,
                KeyError,
                AttributeError,
                RuntimeError,
            ):
                continue
    return sorted(recent, key=recent.get, reverse=True)[:32]


class LocalOutput:
    def __init__(self):
        self.offsets = {}
        self.totals = {}
        self.window = deque()
        self.previous = None

    def session_rates(self, now):
        keyed = {}
        for _, _, n, session in self.window:
            keyed[session] = keyed.get(session, 0) + n
        if not keyed:
            return [{"at": now, "rate": 0}]
        return [
            dict(at=now, rate=n / 30, **({"session": key} if key else {}))
            for key, n in keyed.items()
        ]

    def sample(self, paths, now):
        # Keep the offsets through a long gap. Each record's own timestamp limits the window.
        if self.previous is not None and now < self.previous:
            self.__init__()
        self.previous = now
        paths = set(paths)
        self.offsets = {p: v for p, v in self.offsets.items() if p in paths}
        self.totals = {p: v for p, v in self.totals.items() if p in paths}
        for path in paths:
            try:
                st = path.stat()
                inode, pos = self.offsets.get(path, (None, 0))
                initial = (
                    inode != st.st_ino or pos > st.st_size or st.st_size - pos > 4194304
                )
                if initial:
                    pos = max(0, st.st_size - 524288)
                    self.totals.pop(path, None)
                    # The tail is read again, so drop what it already counted.
                    self.window = deque(w for w in self.window if w[0] != path)
                if pos == st.st_size:
                    continue
                with path.open("rb") as f:
                    f.seek(pos)
                    raw = f.read(4194304)
                end = raw.rfind(b"\n") + 1
                self.offsets[path] = (st.st_ino, pos + end)
                for line in raw[:end].splitlines():
                    if b'"token_count"' not in line and b'"assistant"' not in line:
                        continue
                    try:
                        row = json.loads(line)
                        stamp = datetime.fromisoformat(
                            row["timestamp"].replace("Z", "+00:00")
                        ).timestamp()
                        payload = row.get("payload", {})
                        if payload.get("type") == "token_count":
                            key = "codex"
                            n = payload["info"]["total_token_usage"]["output_tokens"]
                            match = re.search(r"([0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12})$", path.stem)
                            session_id = match[1] if match else None
                            provider = "codex"
                        elif row.get("type") == "assistant":
                            key = row["message"]["id"]
                            n = row["message"]["usage"]["output_tokens"]
                            # A subagent may use its parent's sessionId; its file identity is distinct.
                            session_id = path.stem if path.stem.startswith("agent-") else row.get("sessionId")
                            provider = "claude"
                        else:
                            continue
                        if type(n) != int or n < 0 or not isinstance(key, str):
                            continue
                        counters = self.totals.setdefault(path, {})
                        before = counters.get(key, n if key == "codex" else 0)
                        counters[key] = n
                        if len(counters) > 512:
                            counters.pop(next(iter(counters)))
                        if (
                            0 < n - before <= 1000000
                            and -1 <= now - stamp < 30
                        ):
                            session = (
                                provider + ":" + hashlib.sha256(session_id.encode()).hexdigest()
                                if isinstance(session_id, str) and session_id else None
                            )
                            self.window.append((path, stamp, n - before, session))
                    except (
                        TypeError,
                        KeyError,
                        ValueError,
                        AttributeError,
                        OverflowError,
                    ):
                        continue
            except OSError:
                continue
        self.window = deque(w for w in self.window if now - w[1] < 30)
        return sum(n for _, _, n, _ in self.window) / 30


def follow(save):
    reader = LocalOutput()
    paths = []
    checked = 0
    while True:
        now = time.time()
        try:
            if not 0 <= now - checked < 8:
                paths = recent_files(now)
                checked = now
            reader.sample(paths, now)
            save("transcripts", now, reader.session_rates(now))
        except OSError:
            pass
        time.sleep(2)
