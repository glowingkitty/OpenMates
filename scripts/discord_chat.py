"""Resolve the chat identity used in the first line of Discord notifications."""

import os
from pathlib import Path
import re
import subprocess

import discord_summary
import notification_log


UNKNOWN_PROJECT = "Unknown project"


def _project(workspace: Path | None, projects: Path) -> str:
    if not workspace:
        return UNKNOWN_PROJECT
    for folder in (workspace, *workspace.parents):
        if folder.parent == projects or (folder / ".git").exists():
            marker = folder / ".git"
            if marker.is_file():
                from push_completion import git

                try:
                    common = git(folder, "rev-parse", "--path-format=absolute", "--git-common-dir")
                except (OSError, subprocess.SubprocessError):
                    return UNKNOWN_PROJECT
                if common.returncode == 0:
                    folder = Path(common.stdout.strip()).resolve().parent
            name = folder.name
            if re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}", name):
                return name
            break
    return UNKNOWN_PROJECT


PROJECT_ENV = "OPENMATES_PUSH_PROJECT"


def stated_project() -> str:
    """Project label a trusted host service states for a push about another project's chat (or about
    itself), when the pushing process runs in the OpenMates folder. Plain names only."""
    value = os.environ.get(PROJECT_ENV, "").strip()
    return value if re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 _.-]{0,62}", value) else ""


def identity(chat_id: str, title: str = "", *, root: Path | None = None) -> tuple[str, str]:
    """Find the repo and title from the target chat, including when a timer posts."""
    from chat_coordinator_observe import transcript
    from claude_idle_chats import load_registry, state_dir
    from codex_chats import UUID_RE, load
    from pending_work_gate import canonical_root

    record = (load(chat_id) or {}) if UUID_RE.fullmatch(chat_id) else {}
    rows = transcript(chat_id, {}, {chat_id: record} if record else {}) if UUID_RE.fullmatch(chat_id) else []
    registered = (load_registry(state_dir()).get(chat_id) or {}) if UUID_RE.fullmatch(chat_id) and not record else {}
    cwd = record.get("cwd") or next((row["cwd"] for row in reversed(rows) if row.get("cwd")), "") or registered.get("cwd")
    workspace = Path(cwd).resolve() if cwd and Path(cwd).is_absolute() else None
    local = chat_id == notification_log.current_chat_id()
    if not workspace and local:
        workspace = Path.cwd().resolve()
    custom = next((row.get("customTitle") for row in reversed(rows) if row.get("customTitle")), "")
    generated = next((row.get("aiTitle") for row in reversed(rows) if row.get("aiTitle")), "")
    title = custom or record.get("title") or title or registered.get("title") or (
        os.environ.get("CLAUDE_CHAT_TITLE", "") if local else "") or generated
    return stated_project() or _project(workspace, (root or canonical_root()).resolve().parent), title


def header(project: str, title: str) -> str:
    safe_title = re.sub(r"https?://\S+", "", notification_log.redact(title))
    safe_title = re.sub(r"\b[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}\b", "[removed]", safe_title)
    safe_title = re.sub(r"@(?=everyone\b|here\b|[!&]?\d+>)", "＠", safe_title)
    safe_title = safe_title.replace(" — ", " – ")
    return f"[{project}] {discord_summary.short_title(safe_title)} — "
