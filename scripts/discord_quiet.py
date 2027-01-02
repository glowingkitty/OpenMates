#!/usr/bin/env python3
"""Quiet hours for Discord pushes: hold them instead of sending.

Between the connector's quiet-hours start and end (``quiet_hours.py`` in the dev connector checkout,
Berlin time; the one place the hours are set) every Discord webhook post from a host script is
stored in the private notification log with ``held=True`` and *not* sent. The one morning message of the
owner-message service (``devhost summary morning``) tells what matters of them. There is no override.

Senders need no change: ``install()`` wraps ``urllib.request.urlopen`` (called when
``notification_log`` is imported) so a Discord webhook request inside quiet hours is stored and answered
with a confirmation that carries ``held-`` ids, which every sender treats as "Discord accepted it".
If the quiet-hours policy cannot be loaded the push is sent (a notification is never lost) and a
warning goes to stderr.
"""

from __future__ import annotations

import importlib.util
import io
import json
import os
import subprocess
import sys
import urllib.request
from pathlib import Path
from types import ModuleType

DEVMCP_DIR = Path(os.environ.get("OPENMATES_DEV_MCP_DIR", "/home/superdev/projects/openmates-dev-mcp"))
HELD_PREFIX = "held-"
_policy: ModuleType | None = None
_warned = False


class PolicyUnavailable(RuntimeError):
    """The connector's quiet-hours module could not be loaded."""


def policy() -> ModuleType:
    """The connector's ``quiet_hours`` module, loaded from its checkout (reused, never copied)."""
    global _policy
    if _policy is None:
        path = DEVMCP_DIR / "quiet_hours.py"
        spec = importlib.util.spec_from_file_location("devmcp_quiet_hours", path)
        if spec is None or spec.loader is None or not path.is_file():
            raise PolicyUnavailable(f"quiet-hours policy missing at {path}")
        module = importlib.util.module_from_spec(spec)
        try:
            spec.loader.exec_module(module)
        except (OSError, SyntaxError, ImportError) as error:
            raise PolicyUnavailable(f"quiet-hours policy unreadable: {error}") from error
        _policy = module
    return _policy


def is_quiet(now: float | None = None) -> bool:
    return bool(policy().active(now))


def _quiet_or_send(now: float | None) -> bool:
    global _warned
    try:
        return is_quiet(now)
    except PolicyUnavailable as error:
        if not _warned:
            print(f"[discord_quiet] {error}; sending without quiet hours", file=sys.stderr)
            _warned = True
        return False


def hold_message(text: str, files: list[tuple[str, bytes]] | None, source: str = "", *,
                 now: float | None = None) -> str:
    """Store one notification as held when quiet hours are active; returns its id, or "" to send it now."""
    import notification_log

    if not _quiet_or_send(now):
        return ""
    return notification_log.record(source or notification_log._source_from_argv(), text, attachments=files,
                                   destination="discord", delivered=False, held=True)


class HeldResponse(io.BytesIO):
    """Stands in for Discord's confirmation of a held message."""

    status = 200
    headers: dict = {}

    def __enter__(self):
        return self

    def __exit__(self, *_):
        return False


def hold_request(request: urllib.request.Request, source: str = "", *, now: float | None = None) -> HeldResponse | None:
    """A confirmation if ``request`` is a Discord webhook post held for the briefing, else None."""
    import notification_log

    parsed = notification_log.parse_request(request)
    if parsed is None:
        return None
    text, files = parsed
    entry_id = hold_message(text, files, source, now=now)
    if not entry_id:
        return None
    request._quiet_held = True  # record_request and the senders must not log it as delivered
    body = {"id": HELD_PREFIX + entry_id, "held": True,
            "attachments": [{"id": f"{HELD_PREFIX}{entry_id}-{n}"} for n in range(len(files))]}
    return HeldResponse(json.dumps(body).encode())


DEVHOST = Path(os.environ.get("DEVHOST_BIN", "/home/superdev/.local/bin/devhost"))
SERVICE_SECONDS = 15


def kept_back(request: urllib.request.Request, source: str = "") -> HeldResponse | None:
    """A confirmation if the owner-message service keeps this notice back, else None.

    Every host script that posts to the owner's channel passes ``devhost notify outgoing``: no notice
    about a finished Task or a chat that is gone, and the same notice at most once in 6 hours.
    Production alarms and the helpers the service already decided for always pass. Without the
    service the notice is sent (never lost).
    """
    import notification_log

    parsed = notification_log.parse_request(request)
    if parsed is None or os.environ.get("DEVHOST_NOTIFY_SERVICE") == "1" or not DEVHOST.is_file():
        return None
    payload = json.dumps({"source": source or notification_log._source_from_argv(), "text": parsed[0]})
    try:
        answer = subprocess.run([str(DEVHOST), "notify", "outgoing"], input=payload, capture_output=True,
                                text=True, timeout=SERVICE_SECONDS, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        print(f"[discord_quiet] service unavailable ({error}); sending", file=sys.stderr)
        return None
    if answer.returncode != 1:
        return None
    request._quiet_held = True  # not delivered: the senders must not log it as sent
    return HeldResponse(json.dumps({"id": HELD_PREFIX + "kept-back", "held": True, "attachments": []}).encode())


def install() -> None:
    """Wrap ``urllib.request.urlopen`` once so Discord webhook posts obey the service and quiet hours."""
    original = urllib.request.urlopen
    if getattr(original, "_quiet_gate", False):
        return

    def gated(url, *args, **kwargs):
        if isinstance(url, urllib.request.Request):
            if (kept := kept_back(url)) is not None:
                return kept
            if (held := hold_request(url)) is not None:
                return held
        return original(url, *args, **kwargs)

    gated._quiet_gate = True
    urllib.request.urlopen = gated
