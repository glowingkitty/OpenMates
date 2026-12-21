"""Eligibility for an agent's completion push, checked before each delivery."""

from __future__ import annotations

import json
import os
import re
import subprocess
from pathlib import Path

import claude_chat_waiters
import push_proof
from pending_work_gate import chat_sessions


class Incomplete(RuntimeError):
    """The chat cannot yet report completion."""


def linked_tasks(chat_id: str) -> list[dict]:
    from codex_chats import UUID_RE, load

    record = (load(chat_id) or {}) if UUID_RE.fullmatch(chat_id) else {}
    refs = [f"claude:{chat_id}"]
    if thread := record.get("thread_id"):
        refs.append(f"codex:{thread}")
    tasks = {}
    for ref in refs:
        result = subprocess.run(["openmates", "tasks", "list", "--external-chat", ref, "--json"],
                                capture_output=True, text=True, timeout=8, check=True)
        data = json.loads(result.stdout)
        if data.get("complete") is not True:
            raise Incomplete("The Task list was incomplete. Check Tasks and try again.")
        for task in data["tasks"]:
            tasks[task["task_id"]] = task
    return list(tasks.values())


def pending_waits(root: Path, chat_id: str, now: float) -> list[str]:
    state = Path(os.environ.get("OPENMATES_CHAT_LIFECYCLE_DIR") or root / "logs/claude-chat-lifecycle")
    source = claude_chat_waiters.Sources(root=root, state=state, sessions={chat_id: chat_sessions(root, chat_id)})
    return [waiter.detail for waiter in claude_chat_waiters.collect(source, now, settle=False).get(chat_id, [])]


def check_workspace(root: Path, chat_id: str) -> None:
    for session in push_proof.chat_sessions(root, chat_id).values():
        worktree = session.get("worktree") or {}
        path = worktree.get("path")
        if session.get("workspace_state") in {"changes_pending", "saved_unmerged"}:
            raise Incomplete("This chat has changes waiting to be deployed.")
        if path and Path(path).is_dir():
            result = subprocess.run(["git", "-C", path, "status", "--porcelain"],
                                    text=True, capture_output=True, timeout=5, check=True)
            if result.stdout.strip():
                raise Incomplete("This chat still has unsaved or undeployed workspace changes.")
            upstream = worktree.get("merged_commit") or worktree.get("base_commit")
            if upstream:
                commits = subprocess.run(["git", "-C", path, "rev-list", "--count", f"{upstream}..HEAD"],
                                         text=True, capture_output=True, timeout=5, check=True)
                if int(commits.stdout):
                    raise Incomplete("This chat still has commits waiting to be deployed.")


# Commands Claude Code itself runs under the chat while it is idle: the status line
# refreshes every few seconds and used to refuse a finished chat's push at random.
HARNESS_HELPERS = ("claude_usage_statusline.py",)


def other_commands(pid: int) -> bool:
    """Ignore the push command and its ancestors, plus chat and tool servers."""
    from claude_idle_chats import CODEX_HOST, TOOL_SERVER_MARKER, _cmdline_args

    ancestor = os.getpid()
    own = set()
    while ancestor > 1:
        own.add(ancestor)
        try:
            ancestor = int(Path(f"/proc/{ancestor}/stat").read_text().rsplit(")", 1)[1].split()[1])
        except (OSError, ValueError, IndexError):
            break

    parents = [pid]
    while parents:
        parent = parents.pop()
        try:
            children = Path(f"/proc/{parent}/task/{parent}/children").read_text().split()
        except FileNotFoundError:
            continue
        for child in map(int, children):
            args = _cmdline_args(child)
            if not args:
                continue
            command = Path(args[0]).name
            if child in own or command == CODEX_HOST or "app-server" in args[:4]:
                parents.append(child)
            elif not any(marker in " ".join(args).lower() for marker in (TOOL_SERVER_MARKER, *HARNESS_HELPERS)):
                return True
    return False


def check_background(chat_id: str, now: float) -> None:
    import claude_idle_chats as lifecycle
    import codex_chats

    home = Path.home() / ".claude"
    if lifecycle.transcript_pending(home, chat_id).undelivered:
        raise Incomplete("A background result still needs to reach this chat.")
    codex = codex_chats.live().get(chat_id)
    if codex and other_commands(codex["pid"]):
        raise Incomplete("A background command is still running.")
    for path in (home / "sessions").glob("*.json"):
        try:
            record = json.loads(path.read_text())
        except FileNotFoundError:
            continue  # chat stopped while being inspected
        if record.get("sessionId") != chat_id or record.get("spare"):
            continue
        pid = record.get("pid")
        if not isinstance(pid, int) or not record.get("procStart") or (
            lifecycle._proc_start(pid) != str(record["procStart"])
        ):
            continue
        if other_commands(pid):
            raise Incomplete("A background command is still running.")
        started = float(record.get("startedAt") or 0) / 1000
        if any(lifecycle.claude_chat_continue.running_agents(transcript, started, now)
               for transcript in (home / "projects").glob(f"*/{chat_id}.jsonl")):
            raise Incomplete("A background agent is still working.")


PROJECTS = Path("logs/agent-questions/project-completion.json")


def chat_workspace(chat_id: str) -> Path | None:
    """Resolve the launch workspace independently of the caller's current directory."""
    from chat_coordinator_observe import transcript
    from codex_chats import UUID_RE, load

    if not UUID_RE.fullmatch(chat_id):
        return None
    record = load(chat_id) or {}
    cwd = record.get("cwd")
    if not cwd:
        cwd = next((row["cwd"] for row in reversed(transcript(chat_id, {}, {})) if row.get("cwd")), "")
    return Path(cwd).resolve() if cwd and Path(cwd).is_absolute() else None


def git(repo: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=5)


def project_workspace(root: Path, chat_id: str) -> tuple[Path, Path, str] | None:
    """Only locally configured repositories may use branch-based completion."""
    try:
        config = json.loads((root / PROJECTS).read_text())
    except FileNotFoundError:
        return None
    if not config or not (workspace := chat_workspace(chat_id)):
        return None
    paths = {Path(path).resolve(): ref for path, ref in config.items()}
    for project, ref in paths.items():
        if workspace.is_relative_to(project):
            return project, workspace, ref
    if workspace.is_dir():
        common = git(workspace, "rev-parse", "--path-format=absolute", "--git-common-dir")
        if common.returncode == 0:
            project = Path(common.stdout.strip()).resolve().parent
            if project in paths:
                return project, workspace, paths[project]
    return None


def check_merged_project(project: Path, workspace: Path, ref: str, revision: str) -> None:
    if not re.fullmatch(r"[a-fA-F0-9]{7,40}", revision):
        raise Incomplete("Use --merged-revision with the commit that contains the finished work.")
    if git(project, "merge-base", "--is-ancestor", revision, ref).returncode:
        raise Incomplete(f"The supplied commit is not on {ref}. Check the merged revision and refresh the remote branch.")
    # Shared checkouts can contain other people's changes. Check only this chat's own worktree.
    if workspace != project and workspace.is_dir():
        status = git(workspace, "status", "--porcelain")
        status.check_returncode()
        if status.stdout.strip():
            raise Incomplete("This chat still has unsaved or undeployed workspace changes.")
        unmerged = git(workspace, "cherry", ref, "HEAD")
        unmerged.check_returncode()
        if any(line.startswith("+ ") for line in unmerged.stdout.splitlines()):
            raise Incomplete("This chat still has commits waiting to be merged.")


def check_platform_evidence(chat_id: str, root: Path, merged_revision: str = "") -> None:
    """Consult the installed dev connector when it owns host-side CI evidence."""
    connector = Path.home() / "projects/openmates-dev-mcp/chat_completion.py"
    if not connector.is_file():
        return
    command = ["python3", str(connector), "check-repo", str(root)]
    if merged_revision:
        command.append(merged_revision)
    result = subprocess.run(
        command,
        env=dict(os.environ, OPENMATES_CHAT_ID=chat_id),
        capture_output=True, text=True, timeout=55, check=False,
    )
    if result.returncode:
        raise Incomplete(result.stderr.strip() or "The dev connector could not check platform verification.")


def require_done(root: Path, chat_id: str, now: float, task_id: str, verification: str,
                 merged_revision: str = "") -> None:
    """Check current lifecycle state and the project’s completion signal."""
    if not chat_id:
        raise Incomplete("This push has no chat identity.")
    try:
        if waits := pending_waits(root, chat_id, now):
            raise Incomplete(f"This chat still has a registered wait or active check ({waits[0]}).")
        check_background(chat_id, now)
        if not verification.strip():
            raise Incomplete("Use --verification to record where the result is live and how you checked it.")
        if project := project_workspace(root, chat_id):
            check_platform_evidence(chat_id, project[0], merged_revision)
            check_merged_project(*project, merged_revision)
            return
        check_workspace(root, chat_id)
        check_platform_evidence(chat_id, root)
        tasks = linked_tasks(chat_id)
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        raise Incomplete("Could not verify the chat's work or Task status. Try again once those checks are available.") from error
    except RuntimeError as error:
        if isinstance(error, Incomplete):
            raise
        raise Incomplete(f"Could not read the chat's waits: {error}") from error
    if not tasks or (task_id and not any(task_id in (task.get("task_id"), task.get("short_id")) for task in tasks)):
        raise Incomplete("Link the Task to this chat before sending a completion push.")
    for task in tasks:
        if task.get("status") != "done":
            raise Incomplete(f"Mark {task.get('short_id') or 'the linked Task'} done after deployment and verification.")


def new_prompt_since(chat_id: str, since: float) -> bool:
    """A delayed completion refers only to the request that was active when queued."""
    import claude_idle_chats as lifecycle
    import codex_chats

    if codex_chats.is_codex_chat(chat_id):
        return codex_chats.last_times(chat_id)[1] > since
    return lifecycle.last_prompt_at(Path.home() / ".claude", chat_id) > since


def require_parked(root: Path, chat_id: str, now: float) -> None:
    """A pause has a resumable wait or a blocked Task, and no background work is in flight."""
    if not chat_id:
        raise Incomplete("This push has no chat identity.")
    try:
        check_background(chat_id, now)
        if pending_waits(root, chat_id, now):
            return
        if any(task.get("blocked_reason_code") for task in linked_tasks(chat_id)):
            return
    except (OSError, ValueError, KeyError, TypeError, subprocess.SubprocessError) as error:
        raise Incomplete("Could not verify the chat's blocker.") from error
    except RuntimeError as error:
        if isinstance(error, Incomplete):
            raise
        raise Incomplete(f"Could not read the chat's waits: {error}") from error
    raise Incomplete("Register what will resume this chat, or record the blocker in its Task.")
