#!/usr/bin/env python3
"""Tell the user on Discord, in one compact push, that a chat is done or needs their input.

Usage: agent_question.py done --summary "..." --verification "..." [--task TASK-id]
       agent_question.py ask --question "..." --recommendation "..."
       agent_question.py parked --summary "..." --why-notify "..." [--paused-until DATE]

Send one plain-language push when the whole task is done or Marco has to act.
A parked notice is optional and needs a reason Marco would want to hear it.
Record progress in the Task or chat.
A ✅ push
never asks the user anything: a done text with a question mark or an ask aimed at the user ("your
go-ahead", "should I", "decisions for you", "waiting on Marco") is refused (exit 1), because the user
reads ✅ as nothing-to-do and misses it; the question goes out as its own ❓ push. The chat
writes the short text itself (scripts/discord_summary.py): done at most SUMMARY_MAX characters, ask
(question plus recommendation) at most ASK_MAX. The project and shortened chat title precede the
icon and text. Markdown, ids and author-supplied icons are stripped. Longer text is rejected with a
rewrite instruction (exit 1); after two rejections one cheap model call shortens it, then a cut at a
word boundary with "…". --option values go to the push log only. Every text is scrubbed (secrets,
personal data) before it is sent, logged or given to the model.

Use ask only when Marco needs to make a real product decision or authorize
larger spend, a production change or an irreversible action. Small test costs
(a few dollars at most), including live inference calls and protected
real-inference CI, are pre-approved. Choose the safest in-scope option and
report the result with done.

Proof (scripts/push_proof.py): ``--attach`` puts screenshots, videos and output files (machine
files, ZIP, PDF) into the push as real Discord files (compressed, or a 7-day private storage link
when over Discord's limit); ``--link``
adds a signed link to our private proof storage. Both come on top of the short text. A chat that
changed UI files or ran end-to-end/visual CI jobs must attach proof; its push is refused without
it. Use ``--no-proof "<why>"`` only for work with no applicable visual evidence.

The webhook URL comes from DISCORD_WEBHOOK_AGENT_QUESTIONS, then DISCORD_WEBHOOK_DAILY_MEETING,
then DISCORD_WEBHOOK_DEV_NIGHTLY (environment, then the canonical checkout's ``.env``, the same
lookup as scripts/daily_meeting_briefing.py). The URL is never printed or logged. One push of
each kind per chat per 20 minutes unless ``--force`` or ``--urgent`` (owner, 23 Nov: a rate-limited
❓ about a production problem only reached the chat text). ``--urgent`` is also inferred from
production, outage, release and hotfix wording. A push that is rate-limited or whose delivery is
not confirmed is never dropped: it goes to ``logs/agent-questions/queue.jsonl`` and ``flush``
(every minute from scripts/host_resources.py) sends it when it is due. A marker
``logs/claude-idle-chats/questions/<chat-id>.json`` (ts, text, kind) tells
scripts/claude_idle_nudge.py that the chat already told the user. Every confirmed push (also other
scripts' pushes through ``record_push``) is appended to ``logs/agent-questions/pushes.jsonl``
(time, kind, chat id and title, the text, what it asks), so the dev connector can look a push up
by time and open its chat. An unconfirmed delivery (network error, Discord 429/5xx) is retried
twice after 2 and 5 seconds; a delivery still unconfirmed is queued and retried by ``flush``
every QUEUE_RETRY_SECONDS (the command says so, exit 0).
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import re
import sys
import shutil
import subprocess
import tempfile
import time
from pathlib import Path
from typing import Callable
from urllib.parse import urlparse

import discord_chat
import discord_summary
import discord_webhook
import notification_log
import push_proof
import push_completion
import push_decision_guard
from pending_work_gate import canonical_root

WEBHOOK_KEYS = ("DISCORD_WEBHOOK_AGENT_QUESTIONS", "DISCORD_WEBHOOK_DAILY_MEETING",
                "DISCORD_WEBHOOK_DEV_NIGHTLY")
RATE_LIMIT_SECONDS = 20 * 60
QUEUE = Path("logs") / "agent-questions" / "queue.jsonl"
QUEUE_RETRY_SECONDS = 5 * 60
URGENT_WORDS = re.compile(r"\b(?:production|prod|outages?|incidents?|emergency|urgent|down|releases?|hotfix)\b", re.I)
PUSH_LOG = Path("logs") / "agent-questions" / "pushes.jsonl"
RETRY_DELAYS = (2.0, 5.0)
MAX_CHARS = 1900  # per Discord message (limit 2000); longer pushes go out as several parts
MAX_PARTS = 4
DONE, ASK, PARKED = "✅", "❓", "⏸️"
ICONS = {"done": DONE, "ask": ASK, "parked": PARKED}
PROGRESS = re.compile(r"\b(?:milestone|step \d+|still (?:working|waiting|pending)|next (?:up|step)|"
                      r"now (?:working|testing|deploying)|then (?:test|check|deploy|run)|"
                      r"will (?:continue|resume))\b", re.I)
DONE_INCOMPLETE = re.compile(r"\b(?:paused|parked|blocked|not yet|remains to be|still needs)\b", re.I)
SCHEDULER_CHAT_ID = "dev-connector-scheduler"
COORDINATOR_ESCALATION = "OPENMATES_COORDINATOR_ESCALATION"  # set by the dev connector for its own escalations
TASK_REFERENCE = re.compile(r"\b(?:check|see|open|read|review|look at) (?:the|its) task\b", re.I)
NOTICE = "🗒️"  # informational only: neither done nor a question
DETAILS_MAX = 3600  # at most two Discord messages
SHORTEN_MODEL = "haiku"  # fallback shortener: cheapest Claude model; benchmark in dev-host-resources.md
SHORTEN_BUDGET_USD = "0.25"
SHORTEN_TIMEOUT = 120
REJECTION_LOG = Path("logs") / "agent-questions" / "rejections"
# Presigned links to our own buckets on our object storage are meant to be opened and are kept
# whole (bucket name, key path and X-Amz-* query values). Every other URL goes through the filters.
OWN_STORAGE_HOST_SUFFIX = ".your-objectstorage.com"
OWN_BUCKET_PREFIXES = ("openmates-", "dev-openmates-")
_URL = re.compile(r"https?://[^\s<>\"')\]]+")
_PROTECTED = re.compile("\x00(\\d+)\x00")
SECRET_PATTERNS = (
    re.compile(r"https?://(?:canary\.|ptb\.)?discord(?:app)?\.com/api/webhooks/\S+"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----.*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)", re.S),
    re.compile(r"[\w.+-]+@[\w-]+(?:\.[\w-]+)+"),
    re.compile(r"\beyJ[\w-]{5,}\.[\w-]{5,}\.[\w-]{5,}"),
    re.compile(r"(?i)\bbearer\s+[\w.~+/=-]{12,}"),
    re.compile(r"\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abprs])[-_][A-Za-z0-9_-]{16,}"),
    re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b|\bAIza[0-9A-Za-z_-]{30,}"),
)
# NAME=value: the name stays readable, the value is removed.
# Placeholders such as NAME=... or NAME=<value> are instructions, not values, and stay.
_ASSIGNMENT = re.compile(r"\b([A-Z][A-Z0-9_]{3,})=(?!\[removed\]|\.{3}(?![^\s\x00])|<[^>\s]*>(?![^\s\x00]))[^\s\x00]+")
# OpenSSH public keys are public by design (people are asked to paste them) and stay whole.
_SSH_PUBLIC_KEY = re.compile(r"\b(?:ssh-(?:ed25519|rsa)|ecdsa-sha2-nistp(?:256|384|521)|sk-ssh-ed25519@openssh\.com) AAAA[A-Za-z0-9+/]{16,}={0,3}")
_LONG_TOKEN = re.compile(r"(?<![\w-])[A-Za-z0-9_-]{32,}(?![\w-])")
_UUID = re.compile(r"[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}")
_GIT_OR_SHA256 = re.compile(r"(?:sha-)?(?:[0-9a-f]{40}|[0-9a-f]{64})")  # sha-<commit> image tags too
_WORDS = re.compile(r"(?:[a-z0-9]{1,20}(?:[_-]+[a-z0-9]{1,20})+|[A-Z0-9]{1,20}(?:[_-]+[A-Z0-9]{1,20})+)")
_OWNER = r"(?:you|marco|the\s+owner)"
_OWNERS = r"(?:your|marco'?s|the\s+owner'?s)"
# A done text that asks the user something (owner rule, 22 Nov). Links are removed first, so a "?"
# in a signed URL is not a question.
DONE_ASKS_USER = tuple(re.compile(pattern, re.I) for pattern in (
    r"\?",
    rf"\b(?:until|awaits?|awaiting|needs?|for|after|pending|on|with)\s+{_OWNERS}\s+(?:answer|decision|call"
    r"|approval|input|go-ahead|ok|okay|choice|feedback|confirmation|sign-off|reply|pick)\b",
    rf"\b(?:open|questions?|decisions?|choices?)\s+(?:for|to)\s+{_OWNER}\b",
    r"\b(?:one|an?|open|my)\s+question\b",
    r"\b(?:should|shall)\s+(?:i|we)\b",
    r"\b(?:do|would)\s+you\s+(?:want|like|prefer)\b",
    r"\blet\s+me\s+know\b",
    r"\bplease\s+(?:confirm|decide|approve|choose|pick|answer|reply|check)\b",
    rf"\bwait(?:s|ing)?\s+(?:for|on)\s+{_OWNER}\b",
    rf"\bawait(?:s|ing)?\s+(?:{_OWNER}|{_OWNERS})\b",
    rf"\b{_OWNER}\s+(?:decides?|confirms?|approves?|answers?|chooses?|picks?|replies)\b",
    rf"\bneeds?\s+{_OWNERS}\b",
))


class QuestionError(RuntimeError):
    """Delivery or configuration failure that must reach the caller."""


def configured_value(root: Path, key: str) -> str:
    """Environment first, then the checkout's .env (mirrors daily_meeting_briefing)."""
    if os.environ.get(key):
        return os.environ[key]
    env = root / ".env"
    if env.is_file():
        for line in env.read_text().splitlines():
            name, sep, value = line.strip().partition("=")
            if sep and name.strip() == key:
                return value.strip().strip("'\"")
    return ""


def webhook(root: Path) -> str:
    for key in WEBHOOK_KEYS:
        url = configured_value(root, key)
        if url:
            return url
    raise QuestionError("no Discord webhook configured (" + ", ".join(WEBHOOK_KEYS) + ")")


def own_storage_link(url: str) -> bool:
    """True for an https link to one of our buckets on our object storage (path or virtual-host style)."""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme != "https" or "@" in url or not host.endswith(OWN_STORAGE_HOST_SUFFIX):
        return False
    labels = host[: -len(OWN_STORAGE_HOST_SUFFIX)].split(".")
    bucket = labels[0] if len(labels) == 2 else parsed.path.lstrip("/").split("/", 1)[0]
    return bucket.startswith(OWN_BUCKET_PREFIXES)


def _keep_or_remove_long_token(match: re.Match[str]) -> str:
    """Ids, digests and word-like names stay; random-looking long tokens (keys, signatures) go."""
    token = match.group(0)
    if _UUID.fullmatch(token) or _GIT_OR_SHA256.fullmatch(token) or _WORDS.fullmatch(token):
        return token
    return "[removed]"


def scrub(text: str) -> str:
    """Remove secrets and personal data from push text; keep ids, hashes and our media links readable.

    Removed: Discord webhook URLs, private keys, emails, JWTs, bearer tokens, prefixed API keys, the
    values of NAME=value assignments and other long random tokens. Kept: Task/chat UUIDs, 40/64-char
    hex commit hashes and digests (also sha-<commit> image tags), ENV_VAR / snake_case / kebab-case
    names, NAME=... placeholders, OpenSSH public keys and presigned links to our own storage
    buckets (see own_storage_link)."""
    kept: list[str] = []

    def protect(match: re.Match[str]) -> str:
        url = match.group(0)
        if not own_storage_link(url):
            return url
        kept.append(url)
        return f"\x00{len(kept) - 1}\x00"

    text = _URL.sub(protect, text.replace("\x00", ""))
    text = _SSH_PUBLIC_KEY.sub(lambda m: (kept.append(m.group(0)), f"\x00{len(kept) - 1}\x00")[1], text)
    for pattern in SECRET_PATTERNS:
        text = pattern.sub("[removed]", text)
    text = _ASSIGNMENT.sub(lambda m: f"{m.group(1)}=[removed]", text)
    text = _LONG_TOKEN.sub(_keep_or_remove_long_token, text)
    text = _PROTECTED.sub(lambda m: kept[int(m.group(1))], text)
    return " ".join(text.split())


def split_message(text: str, size: int = MAX_CHARS) -> list[str]:
    """Split at line or word boundaries into parts of at most ``size`` characters (links stay whole)."""
    parts: list[str] = []
    while len(text) > size:
        cut = max(text.rfind("\n", 0, size + 1), text.rfind(" ", 0, size + 1))
        if cut <= 0:
            cut = size
        parts.append(text[:cut].rstrip())
        text = text[cut:].lstrip()
    if text or not parts:
        parts.append(text)
    return parts


def session_info(root: Path, chat_id: str) -> tuple[str, str]:
    """(sessions.py session id, task text) of the chat's newest session; ('', '') if none."""
    try:
        data = json.loads((root / ".claude" / "sessions.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return "", ""
    matches = [(info.get("last_active") or "", key, info.get("task") or "")
               for key, info in (data.get("sessions") or {}).items()
               if chat_id and (info.get("agent_task_id") or info.get("codex_task_id")) == chat_id]
    if not matches:
        return "", ""
    _, key, task = max(matches)
    return key, task


def done_asks_user(text: str) -> bool:
    """True when a ✅ text asks the user something; that belongs in its own ❓ push."""
    plain = _URL.sub(" ", text)
    return any(pattern.search(plain) for pattern in DONE_ASKS_USER)


def short_title(title: str) -> str:
    return discord_summary.short_title(scrub(title))

def build_body(kind: str, text: str, recommendation: str = "", paused_until: str = "", title: str = "") -> str:
    """The cleaned, scrubbed text after the title: the result, or 'question? Recommendation: …'."""
    body = discord_summary.clean_text(scrub(text), title).rstrip()
    end = "" if body.endswith((".", "?", "!", "…")) else "."
    if kind == ASK and recommendation:
        body = f"{body}{end} Recommendation: {discord_summary.clean_text(scrub(recommendation))}"
    if kind == PARKED and paused_until:
        body = f"{body}{end} Paused until {scrub(paused_until)}."
    return body

def build_message(kind: str, title: str, body: str) -> str:
    """Keep the original queue format readable by older senders during a deploy."""
    return f"{kind} {short_title(title)}: {body}"

def push_line(value: str, limit: int = 180) -> str:
    """Bound and scrub metadata copied from chat transcripts or task records."""
    line = next((line.strip() for line in str(value or "").splitlines() if line.strip()), "")
    clean = scrub(_URL.sub("", line)).strip()
    clean = re.sub(r"@(?=everyone\b|here\b|[!&]?\d+>)", "＠", clean)
    return clean[:limit].rstrip() + "…" if len(clean) > limit else clean


def chat_label(chat_id: str, title: str) -> str:
    return f"{push_line(title, 115) or 'Untitled chat'} ({chat_id[:8] if chat_id else 'chat not started'})"


def push_context(task: str, task_title: str, work: str) -> str:
    identity = push_line(task, 48)
    name = push_line(task_title, 125)
    label = f"{identity} {name}".strip() if identity else f"unlinked ({name})" if name else "unlinked"
    return f"Task {label} · Last work — {push_line(work) or 'No chat message recorded'}"


def read_explicit_task(task_id: str) -> dict:
    """Resolve an explicitly named Task when the hourly Tasks cache has not caught up."""
    if not (_UUID.fullmatch(task_id) or re.fullmatch(r"[A-Za-z]+-\d+", task_id)):
        return {}
    try:
        result = subprocess.run(["openmates", "tasks", "show", task_id, "--json"],
                                capture_output=True, text=True, timeout=5, check=False)
        task = json.loads(result.stdout).get("task") if result.returncode == 0 else None
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return {}
    return task if isinstance(task, dict) else {}


def chat_push_context(root: Path, chat_id: str, title: str, task_id: str) -> dict:
    from chat_coordinator_observe import evidence, last_human_message, transcript
    from claude_idle_chats import TASKS_CACHE
    from codex_chats import UUID_RE, load

    record = load(chat_id) if UUID_RE.fullmatch(chat_id) else None
    _, local_task = session_info(root, chat_id)
    try:
        tasks = (json.loads(TASKS_CACHE.read_text()).get("data") or {}).get("tasks") or []
    except (OSError, ValueError):
        tasks = []
    matches = [task for task in tasks if (
        task_id in (task.get("task_id"), task.get("short_id")) if task_id else
        chat_id and (task.get("external_chat") or {}).get("id") in {chat_id, (record or {}).get("thread_id") or chat_id}
    )]
    if len(matches) > 1:
        bound = [task for task in matches if (task.get("external_chat") or {}).get("id") == chat_id]
        if len(bound) == 1:
            matches = bound
    linked = matches[0] if len(matches) == 1 else read_explicit_task(task_id) if task_id else {}
    rows = transcript(chat_id, {}, {chat_id: record} if record else {}) if chat_id else []
    reply, owner, _, _ = evidence(rows)
    project, chat_title = discord_chat.identity(chat_id, title or local_task or "", root=root)
    return {
        "title": chat_title,
        "project": project,
        "task": linked.get("short_id") or linked.get("task_id") or task_id,
        "task_id": task_id or linked.get("task_id") or "",
        "task_title": linked.get("title") or discord_summary.clean_title_text(local_task),
        "work": push_line(reply or owner or last_human_message(rows)[1] or local_task),
    }


def render_chat_push(kind: str, body: str, context: dict) -> str:
    if not context.get("task") and TASK_REFERENCE.search(body):
        raise QuestionError("Name the linked Task in the tool arguments, or say what Marco should do in the chat.")
    header = discord_chat.header(context.get("project") or discord_chat.UNKNOWN_PROJECT, context.get("title", ""))
    return f"{header}{ICONS[kind]} {body}"


def rejection_path(root: Path, chat_id: str) -> Path:
    return root / REJECTION_LOG / f"{chat_id}.json"

def rejection_count(root: Path, chat_id: str, kind: str) -> int:
    """How many too-long rewrites this chat already got for this kind of push."""
    try:
        return int(json.loads(rejection_path(root, chat_id).read_text(encoding="utf-8")).get(kind, 0))
    except (OSError, ValueError, AttributeError):
        return 0

def write_rejections(root: Path, chat_id: str, kind: str, count: int) -> None:
    path = rejection_path(root, chat_id)
    try:
        counts = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        counts = {}
    counts[kind] = count
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(counts), encoding="utf-8")

def shorten_with_model(text: str, limit: int,
                       run: Callable[..., subprocess.CompletedProcess] = subprocess.run) -> str:
    """One cheap model call (headless ``claude -p`` on the platform login, never a user's) that shortens ``text``.

    ``text`` must already be scrubbed. Raises discord_summary.ShortenFailed when the CLI is missing,
    times out, fails or answers nothing."""
    system = (f"Rewrite the user's text as one short sentence of at most {limit} characters, in plain words, "
              "no markdown, no ids, no lists. Keep the outcome and, if present, the 'Recommendation:' part. "
              "Answer with the sentence only.")
    command = ["claude", "-p", "--model", SHORTEN_MODEL, "--no-session-persistence", "--tools", "",
               "--setting-sources", "", "--max-budget-usd", SHORTEN_BUDGET_USD, "--system-prompt", system]
    try:
        with tempfile.TemporaryDirectory() as neutral:  # no project instructions are loaded
            done = run(command, input=text, capture_output=True, text=True, timeout=SHORTEN_TIMEOUT, cwd=neutral)
    except (OSError, subprocess.SubprocessError) as error:
        raise discord_summary.ShortenFailed(type(error).__name__) from error
    answer = done.stdout.strip()
    if done.returncode != 0 or not answer:
        raise discord_summary.ShortenFailed(f"claude exit {done.returncode}")
    return answer

def marker_path(root: Path, chat_id: str) -> Path:
    return root / "logs" / "claude-idle-chats" / "questions" / f"{chat_id}.json"


def recently_sent(root: Path, chat_id: str, now: float, kind: str = ASK) -> bool:
    """A push of this kind from this chat in the last RATE_LIMIT_SECONDS (markers without kind are asks)."""
    try:
        recorded = json.loads(marker_path(root, chat_id).read_text(encoding="utf-8"))
        return recorded.get("kind", ASK) == kind and now - float(recorded.get("ts", 0)) < RATE_LIMIT_SECONDS
    except (OSError, ValueError, AttributeError):
        return False


def is_urgent(args: argparse.Namespace, text: str, recommendation: str = "") -> bool:
    """An urgent push (production outage, release step) is never held by the rate limit."""
    return bool(getattr(args, "urgent", False)) or bool(URGENT_WORDS.search(f"{text} {recommendation}"))


def _queue_lines(root: Path) -> list[dict]:
    try:
        lines = (root / QUEUE).read_text(encoding="utf-8").splitlines()
    except FileNotFoundError:
        return []
    return [json.loads(line) for line in lines if line.strip()]


def _write_queue(root: Path, entries: list[dict]) -> None:
    path = root / QUEUE
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{os.getpid()}")
    tmp.write_text("".join(json.dumps(entry, ensure_ascii=False) + "\n" for entry in entries), encoding="utf-8")
    tmp.replace(path)


def _queue_lock(root: Path, purpose: str):
    lock = (root / QUEUE).with_suffix(f".{purpose}.lock")
    lock.parent.mkdir(parents=True, exist_ok=True)
    return lock.open("a")


GATE_TIMEOUT_SECONDS = 90


def _gate_run(*command: str, payload: dict | None = None) -> dict:
    binary = os.environ.get("DEVHOST_BIN") or "/home/superdev/.local/bin/devhost"
    done = subprocess.run([binary, "notify", *command], input=json.dumps(payload or {}), capture_output=True,
                          text=True, timeout=GATE_TIMEOUT_SECONDS, check=False)
    if done.returncode:
        raise ValueError(f"exit {done.returncode}")
    answer = json.loads(done.stdout)
    if not isinstance(answer, dict):
        raise ValueError("the answer is not an object")
    return answer


def _gate(payload: dict) -> dict:
    """Ask the owner-message gate (devhost notify decide); fail open so a question never vanishes."""
    try:
        answer = _gate_run("decide", payload=payload)
        if answer.get("action") not in {"send", "hold", "drop", "refuse"}:
            raise ValueError("unknown action")
        return answer
    except (OSError, subprocess.TimeoutExpired, ValueError) as error:
        print(f"agent_question: gate unavailable ({error}); sent in the old format", file=sys.stderr)
        return {"action": "send", "message": ""}


def _hand_over(entry: dict, message: str, files: list[tuple[str, bytes]], root: Path, now: float) -> bool:
    """Give a queued question or result to the service's queue, so one round goes out as one message.

    Returns False when the service is unavailable; the caller then sends it itself (never lost).
    """
    folder = root / "logs" / "agent-questions" / "handed-over" / f"{int(now)}-{entry['chat_id'][:8]}"
    paths = []
    try:
        for name, data in files:
            folder.mkdir(parents=True, exist_ok=True)
            (folder / Path(name).name).write_bytes(data)
            paths.append(str(folder / Path(name).name))
        _gate_run("keep", payload={"kind": entry["kind"], "message": message, "attachments": paths,
                                   "chat": entry["chat_id"], "sender": "agent_question"})
    except (OSError, subprocess.TimeoutExpired, ValueError) as error:
        print(f"agent_question: the service did not take the question ({error}); sent directly", file=sys.stderr)
        return False
    finally:
        shutil.rmtree(folder, ignore_errors=True)  # the service keeps its own copy
    return True


def _gate_open() -> float:
    """0.0 when the gate is open or unavailable, else the epoch the owner window opens."""
    try:
        answer = _gate_run("open")
        return 0.0 if answer.get("open", True) else float(answer.get("not_before") or 0.0)
    except (OSError, subprocess.TimeoutExpired, ValueError, TypeError) as error:
        print(f"agent_question: gate unavailable ({error}); sent in the old format", file=sys.stderr)
        return 0.0


def enqueue(root: Path, entry: dict) -> None:
    """Hold one push for `flush` (rate-limited or undelivered); it is sent at entry['due']."""
    with _queue_lock(root, "queue") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        _write_queue(root, [*_queue_lines(root), entry])


def flush(root: Path, now: float, post: Callable[..., dict | None] = discord_webhook.post_message,
          sleep: Callable[[float], None] = time.sleep,
          post_files: Callable[..., dict | None] = discord_webhook.post_files) -> list[str]:
    """Send every queued push that is due; returns what was sent. Unconfirmed ones stay queued."""
    with _queue_lock(root, "flush") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return _flush(root, now, post, sleep, post_files)


def _flush(root, now, post, sleep, post_files) -> list[str]:
    entries, kept, sent = _queue_lines(root), [], []
    closed_until = _gate_open()
    for entry in entries:
        if float(entry.get("due", 0)) > now:
            kept.append(entry)
            continue
        if closed_until > now:
            kept.append({**entry, "due": closed_until})
            continue
        if entry.get("chat_id") == SCHEDULER_CHAT_ID and entry.get("kind") == "done":
            continue
        message = entry["message"]
        try:
            expected = ICONS.get(entry.get("kind"))
            first = message.splitlines()[0]
            prefix = f"{expected} {short_title(entry.get('title', ''))}: "
            if not expected or not first.startswith(prefix):
                raise QuestionError("The queued icon or title does not match its push type.")
            validate_push(root, entry["chat_id"], now, entry["kind"], entry.get("asks", ""),
                          entry.get("recommendation", ""), entry.get("options") or [],
                          entry.get("task", ""), entry.get("title", ""))
            body = first.removeprefix(prefix)
            validate_rendered(entry["kind"], body)
            if entry["kind"] == "parked":
                try:
                    push_completion.require_parked(root, entry["chat_id"], now)
                except push_completion.Incomplete as error:
                    raise QuestionError(str(error)) from error
            if entry["kind"] == "done":
                if entry.get("paused") or " Paused until " in body:
                    raise QuestionError("This old queued completion described a pause.")
                require_completion(root, entry["chat_id"], now, entry.get("task", ""),
                                   entry.get("verification", ""), since=entry.get("queued_at", 0),
                                   merged_revision=entry.get("merged_revision", ""))
            context = entry.get("context") or chat_push_context(
                root, entry["chat_id"], entry.get("title", ""), entry.get("task", ""))
            if not context.get("project"):
                project, title = discord_chat.identity(entry["chat_id"], context.get("title", ""), root=root)
                context = {**context, "project": project, "title": title}
            rendered = render_chat_push(entry["kind"], body, context)
            message = (entry["gate_message"] if entry.get("gate_message") else rendered) + message[len(first):]
        except (QuestionError, IndexError) as error:
            print(f"agent_question: skipped an invalid or answered queued push: {error}", file=sys.stderr)
            marker = marker_path(root, entry["chat_id"])
            try:
                recorded = json.loads(marker.read_text())
                if recorded.get("ts") == entry.get("queued_at") and recorded.get("question") == scrub(entry.get("asks", "")):
                    marker.unlink(missing_ok=True)
            except (OSError, ValueError):
                pass
            continue
        files: list[tuple[str, bytes]] = []
        try:
            with push_proof.temporary_workdir() as work:
                try:
                    prepared = push_proof.prepare(entry.get("attach") or [], entry.get("links") or [],
                                                  entry["chat_id"], Path(work), own_link=own_storage_link)
                    files, message = prepared.files, "\n".join([message, *prepared.link_lines()])
                except push_proof.ProofError as error:
                    if entry["kind"] == "done":
                        print(f"agent_question: skipped queued completion with missing proof: {error}", file=sys.stderr)
                        continue
                    message += f"\n⚠️ Proof could not be attached when the queued push went out: {error}"[:300]
                if entry["kind"] in ("ask", "done") and not entry.get("urgent") and _hand_over(entry, message, files, root, now):
                    pass
                else:
                    with notification_log.sending_chat(entry["chat_id"], context["title"], context["project"]):
                        deliver(webhook(root), message, post, sleep, files=files, post_files=post_files)
        except QuestionError as error:
            kept.append({**entry, "due": now + QUEUE_RETRY_SECONDS, "attempts": int(entry.get("attempts", 0)) + 1,
                         "last_error": str(error)[:200]})
            continue
        record_push(root, message, now, chat_id=entry["chat_id"], title=context["title"],
                    asks=entry.get("asks", ""), recommendation=entry.get("recommendation", ""),
                    options=entry.get("options") or [], task_id=context.get("task_id") or context["task"], kind=entry.get("kind", ""),
                    source="agent_question_queue", verification=entry.get("verification", ""))
        if entry["kind"] == "done":
            _write_marker(root, entry["chat_id"], argparse.Namespace(), entry["asks"], DONE, now)
        sent.append(message.splitlines()[0][:120])
    with _queue_lock(root, "queue") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        # Another process may have queued an urgent retry while Discord was in flight.
        _write_queue(root, [*kept, *_queue_lines(root)[len(entries):]])
    return sent


def deliver(url: str, message: str, post: Callable[..., dict | None],
            sleep: Callable[[float], None] = time.sleep, files: list[tuple[str, bytes]] | None = None,
            post_files: Callable[..., dict | None] = discord_webhook.post_files) -> dict:
    """Post each part of the message (split_message), retrying each after the RETRY_DELAYS entries.

    ``files`` go with the first part as one multipart upload. Returns the last confirmed result;
    raises QuestionError when a part stays unconfirmed."""
    result: dict | None = None
    for index, part in enumerate(split_message(message)):
        for delay in (*RETRY_DELAYS, None):
            if index == 0 and files:
                result = post_files(webhook_url=url, payload={"content": part}, files=files)
            else:
                result = post(webhook_url=url, payload={"content": part})
            if result:
                break
            if delay is not None:
                sleep(delay)
        else:
            raise QuestionError(f"Discord delivery was not confirmed after {len(RETRY_DELAYS) + 1} attempts")
    return result or {}

def record_push(root: Path, message: str, now: float, *, chat_id: str = "", title: str = "", asks: str = "",
                recommendation: str = "", options: list[str] | None = None, task_id: str = "",
                source: str = "agent_question", kind: str = "", proof: dict | None = None,
                verification: str = "") -> Path:
    """Append one delivered push to the push log (one JSON object per line); returns the log path.

    kind: "done" or "ask" (derived from a ✅/❓ prefix when not given; other scripts' alerts: "")."""
    first = next((line for line in message.splitlines()[1:] if line.strip()), message)
    kind = kind or next((name for name, icon in ICONS.items() if message.startswith(icon)), "")
    entry = {"ts": now, "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(now)), "source": source, "kind": kind,
             "chat_id": chat_id, "title": scrub(title), "asks": scrub(asks or first),
             "recommendation": scrub(recommendation), "options": [scrub(o) for o in options or []],
             "task": scrub(task_id), "text": message}
    if verification:
        entry["verification"] = scrub(verification)[:400]
    if proof:
        entry["proof"] = proof  # attached file names, private links, or the --no-proof reason
    path = root / PUSH_LOG
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(entry, ensure_ascii=False) + "\n")
    return path


def validate_push(root: Path, chat_id: str, now: float, kind: str, text: str, recommendation: str,
                  options: list[str], task: str, title: str = "") -> None:
    """Validate original intent before preparing proof, posting or recording a wait."""
    if kind in {"done", "parked"}:
        if done_asks_user(text):
            raise QuestionError("A ✅ push must not ask the user anything. Send the decision separately.")
        if PROGRESS.search(text) or (kind == "done" and DONE_INCOMPLETE.search(text)):
            raise QuestionError("Put progress and next steps in the Task or chat.")
        return
    if kind != "ask":
        raise QuestionError("Chat pushes must be marked as done, ask or parked.")
    if not recommendation.strip():
        raise QuestionError("An ask push needs a plain-language recommendation.")
    if problem := push_decision_guard.shape_error(
        _URL.sub("", discord_summary.clean_text(scrub(text), title)).strip(),
        discord_summary.clean_text(scrub(recommendation)),
        [option for raw in options if (option := discord_summary.clean_text(scrub(raw)))],
    ):
        raise QuestionError(problem)
    if chat_id and push_decision_guard.already_answered(root, chat_id, text, task, now, PUSH_LOG):
        raise QuestionError("Marco already answered or authorized this work. Use the existing decision.")


def validate_rendered(kind: str, body: str) -> None:
    """A shortened or queued push still has to preserve its icon's meaning."""
    if kind in {"done", "parked"} and (done_asks_user(body) or PROGRESS.search(body)
                                      or (kind == "done" and DONE_INCOMPLETE.search(body))):
        raise QuestionError("Put questions in an ask push and progress in the Task or chat.")
    if kind == "ask":
        question, _, answer = body.partition(" Recommendation: ")
        if not answer or push_decision_guard.shape_error(_URL.sub("", question).strip(), answer, []):
            raise QuestionError("Rewrite the ask as a short decision with a recommendation.")


def require_completion(root: Path, chat_id: str, now: float, task: str, verification: str, *,
                       since: float = 0, merged_revision: str = "") -> None:
    try:
        if since and push_completion.new_prompt_since(chat_id, since):
            raise push_completion.Incomplete("This chat received a new request after queuing the push.")
        push_completion.require_done(root, chat_id, now, task, verification, merged_revision)
    except push_completion.Incomplete as error:
        raise QuestionError(f"Completion push refused. {error}") from error


def send(args: argparse.Namespace, root: Path, chat_id: str, now: float,
         post: Callable[..., dict | None] = discord_webhook.post_message,
         sleep: Callable[[float], None] = time.sleep,
         post_files: Callable[..., dict | None] = discord_webhook.post_files,
         uploader: Callable[[Path, str], str] | None = None) -> str:
    """Send (or, with --dry-run, build) a done or ask push; returns the message text."""
    if args.command == "done" and chat_id == SCHEDULER_CHAT_ID:
        # The connector records an exhausted scheduled start in registered.json.
        # The watchdog owns its notification because it has the persisted queue and Task context.
        return "Scheduled start status is reported by the chat watchdog."
    if args.command == "done" and getattr(args, "paused_until", None):
        raise QuestionError("Use parked for a pause. A completion push means the whole task is finished.")
    kind = ICONS[args.command]
    text = args.question if kind == ASK else args.summary
    verification = scrub(getattr(args, "verification", None) or "")[:400]
    merged_revision = getattr(args, "merged_revision", None) or ""
    recommendation = getattr(args, "recommendation", None) or ""
    context = chat_push_context(root, chat_id, os.environ.get("CLAUDE_CHAT_TITLE", ""), args.task or "")
    title = context["title"]
    limit = discord_summary.ASK_MAX if kind == ASK else discord_summary.SUMMARY_MAX
    options = getattr(args, "option", None) or []
    urgent = is_urgent(args, text, recommendation)
    validate_push(root, chat_id, now, args.command, text, recommendation, options, args.task or "", title)
    # Routine housekeeping questions never reach Marco (owner, 4 Dec); the coordinator's own
    # escalations (COORDINATOR_ESCALATION) were already checked against the same policy.
    if kind == ASK and not os.environ.get(COORDINATOR_ESCALATION):
        if reply := push_decision_guard.coordinator_answer(root, text, recommendation, title, chat_id,
                                                           log=not args.dry_run):
            raise QuestionError(push_decision_guard.ROUTINE_REFUSAL.format(reply=reply))
    if kind == DONE:
        require_completion(root, chat_id, now, args.task or "", verification, merged_revision=merged_revision)
    if kind == PARKED:
        if not (getattr(args, "why_notify", None) or "").strip():
            raise QuestionError("Use --why-notify to say why Marco needs to hear about this pause.")
        try:
            push_completion.require_parked(root, chat_id, now)
        except push_completion.Incomplete as error:
            raise QuestionError(f"Parked push refused. {error}") from error
    body = build_body(kind, text, recommendation, getattr(args, "paused_until", None) or "", title)
    rejections = rejection_count(root, chat_id, kind) if chat_id else discord_summary.MAX_REJECTIONS
    try:
        body = discord_summary.fit(
            body, limit, rejections=rejections, shorten=shorten_with_model,
            what="question plus recommendation" if kind == ASK else "the summary",
            note=lambda line: print(f"agent_question: {line}", file=sys.stderr))
    except discord_summary.SummaryTooLong:
        if chat_id and not args.dry_run:
            write_rejections(root, chat_id, kind, rejections + 1)
        raise
    validate_rendered(args.command, body)
    queued_message = build_message(kind, title, body)
    paused = bool(getattr(args, "paused_until", None))
    rendered = render_chat_push(args.command, body, context)
    details = (getattr(args, "details", None) or "").strip()
    detail_text = "\n".join(scrub(line) for line in details.splitlines())[:DETAILS_MAX] if details else ""
    decision = _gate({"kind": args.command, "project": context.get("project", ""), "title": context.get("title", ""),
                      "text": scrub(text), "recommendation": scrub(recommendation), "context": detail_text,
                      "chat": chat_id, "repo": str(root), "dry_run": bool(args.dry_run)})
    action, gate_message = decision.get("action"), str(decision.get("message") or "")
    if action == "refuse":
        raise QuestionError(str(decision.get("reason") or "The owner-message gate refused this push."))
    if action == "drop":
        reason = str(decision.get("reason") or "The owner-message gate dropped this push.")
        if kind == PARKED and not args.dry_run:
            _write_marker(root, chat_id, args, text, kind, now)
        print(f"agent_question: {reason}", file=sys.stderr)
        return reason
    if gate_message:
        base = gate_message
    else:
        gate_message = ""
        # The lock screen shows the short line; the full question sits below it (owner, 29 Nov).
        base = rendered + ("\n" + detail_text if detail_text else "")
    message = base
    attach, links = getattr(args, "attach", None) or [], getattr(args, "link", None) or []
    no_proof = (getattr(args, "no_proof", None) or "").strip()
    reasons = [] if kind == PARKED else push_proof.proof_reasons(root, chat_id)
    if reasons and not any(push_proof.is_visual(raw) for raw in attach) and not links and (kind == DONE or not no_proof):
        raise QuestionError(push_proof.refusal(reasons))
    videos = [] if kind == PARKED else push_proof.video_reasons(root, chat_id)
    has_video = any(push_proof.is_video(raw) for raw in attach) or any(push_proof.is_video_link(u) for u in links)
    if videos and not has_video and (kind == DONE or not no_proof):
        raise QuestionError(push_proof.video_refusal(videos))
    if videos and not has_video and no_proof:
        message += f"\n⚠️ No video of the Playwright run: {discord_summary.clean_text(scrub(no_proof))[:160]}"
    elif no_proof and not any(push_proof.is_visual(raw) for raw in attach) and not links:
        message += f"\n⚠️ No screenshot or video: {discord_summary.clean_text(scrub(no_proof))[:160]}"
    if args.dry_run:
        for raw in attach:
            push_proof.check_path(raw)
        return message + "".join(f"\n[attached: {Path(raw).name}]" for raw in attach)
    if not chat_id:
        raise QuestionError("CLAUDE_CODE_SESSION_ID is not set; cannot identify this chat")
    # Keep the original validated first line for queued entries across a rolling deploy.
    held = dict(message=queued_message + message[len(base):], gate_message=gate_message,
                context=context, paused=paused, chat_id=chat_id, kind=args.command, title=title, asks=text,
                recommendation=recommendation, options=getattr(args, "option", None) or [], task=args.task or "",
                links=links, queued_at=now, urgent=urgent, verification=verification, merged_revision=merged_revision)
    if action == "hold":
        due = float(decision.get("not_before") or now)
        enqueue(root, {**held, "due": due, "attach": _durable(root, attach, chat_id, now)})
        if kind != DONE:
            _write_marker(root, chat_id, args, text, kind, now)
        args.queued = True
        print(f"agent_question: held until {time.strftime('%H:%M UTC', time.gmtime(due))} "
              "(Marco gets messages between 11:00 and 20:00 Berlin time)", file=sys.stderr)
        return message
    if not args.force and not urgent and recently_sent(root, chat_id, now, kind):
        # Never dropped (owner, 23 Nov): held until the 20 minutes are over, then flush sends it.
        last = json.loads(marker_path(root, chat_id).read_text(encoding="utf-8"))
        due = float(last.get("ts", now)) + RATE_LIMIT_SECONDS
        enqueue(root, {**held, "due": due, "attach": _durable(root, attach, chat_id, now)})
        if kind != DONE:
            _write_marker(root, chat_id, args, text, kind, now)
        args.queued = True
        print(f"agent_question: this chat sent a {args.command} push less than 20 minutes ago; this one is "
              f"queued and goes out at {time.strftime('%H:%M UTC', time.gmtime(due))} (use --urgent for "
              "production problems and release steps)", file=sys.stderr)
        return message
    url = webhook(root)  # a missing webhook is a setup error, never queued: it fails right here
    try:
        with push_proof.temporary_workdir() as work:
            prepared = push_proof.prepare(attach, links, chat_id, Path(work), own_link=own_storage_link,
                                          **({"uploader": uploader} if uploader else {}))
            for note in prepared.notes:
                print(f"agent_question: {note}", file=sys.stderr)
            sent_message = "\n".join([message, *prepared.link_lines()])
            with notification_log.sending_chat(chat_id, title, context.get("project", discord_chat.UNKNOWN_PROJECT)):
                deliver(url, sent_message, post, sleep, files=prepared.files, post_files=post_files)
            message = sent_message
    except QuestionError as error:
        enqueue(root, {**held, "due": now + QUEUE_RETRY_SECONDS, "attach": _durable(root, attach, chat_id, now),
                       "last_error": str(error)[:200]})
        if kind != DONE:
            _write_marker(root, chat_id, args, text, kind, now)
        args.queued = True
        print(f"agent_question: {error}; the push is queued and retried every "
              f"{QUEUE_RETRY_SECONDS // 60} min", file=sys.stderr)
        return message
    proof = {"files": [name for name, _ in prepared.files], "links": [url for _, url in prepared.links]}
    try:
        stored = push_proof.store_copies(root, attach, chat_id, now)
    except (OSError, push_proof.ProofError) as error:  # the push is out; a missing copy only costs the replay
        print(f"agent_question: proof copy not kept ({error})", file=sys.stderr)
        stored = []
    if stored:
        proof["stored"] = stored
    if no_proof and prepared.empty:
        proof = {"no_proof": scrub(no_proof)}
    record_push(root, message, now, chat_id=chat_id, title=title, asks=text, recommendation=recommendation,
                options=getattr(args, "option", None) or [], task_id=context["task_id"], kind=args.command,
                proof=proof if (proof.get("files") or proof.get("links") or proof.get("no_proof")) else None,
                verification=verification)
    _write_marker(root, chat_id, args, text, kind, now)
    write_rejections(root, chat_id, kind, 0)
    return message


def _write_marker(root: Path, chat_id: str, args: argparse.Namespace, text: str, kind: str, now: float) -> None:
    """The chat told the user (sent or queued): scripts/claude_idle_nudge.py and the lifecycle read it."""
    path = marker_path(root, chat_id)
    path.parent.mkdir(parents=True, exist_ok=True)
    marker = {"ts": now, "question": scrub(text), "kind": kind}
    if getattr(args, "paused_until", None):
        marker["paused_until"] = args.paused_until  # parked: the chat lifecycle stops it but does not archive it
    path.write_text(json.dumps(marker), encoding="utf-8")


def _durable(root: Path, attach: list[str], chat_id: str, now: float) -> list[str]:
    """Attachments a queued push can still send later: owner-only copies of screenshots and videos."""
    try:
        stored = [str(root / rel) for rel in push_proof.store_copies(root, attach, chat_id, now)]
    except (OSError, push_proof.ProofError) as error:
        print(f"agent_question: proof copy for the queued push not kept ({error})", file=sys.stderr)
        stored = []
    return stored + [raw for raw in attach if not push_proof.is_visual(raw)]


def send_with_loop_brake(args: argparse.Namespace, root: Path, chat_id: str) -> str | None:
    """Send at most one question for an active cost cap (ci_triage_gate), including queued delivery."""
    import ci_triage_gate

    if is_urgent(args, getattr(args, "question", ""), getattr(args, "recommendation", "") or ""):
        return send(args, root, chat_id, time.time())
    brake = ci_triage_gate.active_brake(root, chat_id)
    if args.dry_run or args.command != "ask" or not brake:
        return send(args, root, chat_id, time.time())
    path = ci_triage_gate.brake_path(root, chat_id)
    with path.with_suffix(".lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if ci_triage_gate.already_asked(root, chat_id, brake):
            return None
        return send(args, root, chat_id, time.time())


def send_notice(root: Path, text: str, now: float, post: Callable[..., dict | None] = discord_webhook.post_message,
                sleep: Callable[[float], None] = time.sleep) -> str:
    """An informational message that is neither done nor a question, such as the digest of questions the
    connector answered by itself (owner, 29 Nov). It sets no chat marker, so no chat counts as having pushed."""
    body = "\n".join(scrub(line) for line in text.splitlines()).strip()
    if not body:
        raise QuestionError("A notice needs text.")
    if body.startswith((DONE, ASK, PARKED)) or done_asks_user(body.splitlines()[0]):
        raise QuestionError("A notice informs only; send questions with ask and results with done.")
    message = f"{NOTICE} {body[:DETAILS_MAX]}\nNothing to do."
    decision = _gate({"kind": "notice", "project": "", "title": "", "text": body[:DETAILS_MAX],
                      "recommendation": "", "context": "", "chat": "", "repo": str(root), "dry_run": False})
    if decision.get("action") == "refuse":
        raise QuestionError(str(decision.get("reason") or "The owner-message gate refused this notice."))
    if decision.get("action") == "drop":
        print(f"agent_question: {decision.get('reason') or 'The owner-message gate dropped this notice.'}",
              file=sys.stderr)
        return message
    if decision.get("message"):
        message = str(decision["message"])
    deliver(webhook(root), message, post, sleep)
    record_push(root, message, now, source="agent_question_notice", kind="notice")
    return message


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("flush", help="send queued pushes that are due (scripts/host_resources.py, every minute)")
    done_parser = sub.add_parser("done", help="✅ the whole task is deployed, verified and finished")
    done_parser.add_argument("--summary", required=True, help="one short sentence, under 110 characters: the result, no ids or markdown")
    done_parser.add_argument("--paused-until", help=argparse.SUPPRESS)
    done_parser.add_argument("--verification", help="where the result is live and how it was verified (private)")
    done_parser.add_argument("--merged-revision", help="merged commit for a project that tracks completion in Git")
    parked_parser = sub.add_parser("parked", help="⏸️ work has stopped and Marco would want to know")
    parked_parser.add_argument("--summary", required=True, help="one short sentence about the blocker")
    parked_parser.add_argument("--why-notify", required=True, help="why Marco needs to hear about this pause")
    parked_parser.add_argument("--paused-until", help="when the chat expects to resume")
    ask_parser = sub.add_parser(
        "ask",
        help="❓ a product decision, larger spend, production change or irreversible action needs Marco",
        description="Ask Marco only about real product decisions, larger spend, production changes or irreversible "
                    "actions. Small test costs (a few dollars at most) are pre-approved. Choose the safest in-scope "
                    "option and report the result with done.",
    )
    ask_parser.add_argument(
        "--question", required=True, help="one short question with the recommendation under 120 characters total"
    )
    ask_parser.add_argument("--recommendation")
    ask_parser.add_argument("--option", action="append", help="logged for the connector; not sent")
    ask_parser.add_argument("--details", help="the full question below the short line: options, what is "
                            "blocked, how to answer (for the connector's escalations; not counted in the limit)")
    notice_parser = sub.add_parser("notice", help="informational message, neither done nor a question "
                                   "(the connector's digest of auto-answered questions)")
    notice_parser.add_argument("--text", required=True)
    for each in (done_parser, ask_parser, parked_parser):
        each.add_argument("--attach", action="append", metavar="FILE",
                          help="screenshot, video or output file (zip, machine files, pdf, svg, stl, csv) sent as a "
                               "Discord file (repeatable); a screenshot or video is required when the chat "
                               "changed UI files or ran end-to-end/visual CI jobs")
        each.add_argument("--link", action="append", metavar="URL",
                          help="signed link to our private proof storage, sent on top of the text (repeatable)")
        each.add_argument("--no-proof", metavar="WHY",
                          help="nothing visual to show despite UI changes or E2E runs; the push says so loudly")
        each.add_argument("--task")
        each.add_argument("--dry-run", action="store_true")
        each.add_argument("--force", action="store_true")
        each.add_argument("--urgent", action="store_true",
                          help="production outage or release step: never held by the 20-minute limit")
    args = parser.parse_args(argv)
    if args.command == "notice":
        if os.environ.get("CLAUDE_CODE_SESSION_ID") or os.environ.get("OPENMATES_CHAT_ID"):
            print("agent_question: notice is for automated reports. Use the Task or chat for progress.", file=sys.stderr)
            return 1
        try:
            send_notice(canonical_root(), args.text, time.time())
        except QuestionError as error:
            print(f"agent_question: {error}", file=sys.stderr)
            return 1
        print("Notice sent.")
        return 0
    if args.command == "flush":
        try:
            for line in flush(canonical_root(), time.time()):
                print(f"sent queued push: {line}")
        except (OSError, ValueError) as error:
            print(f"agent_question: queue unreadable: {error}", file=sys.stderr)
            return 1
        return 0
    try:
        message = send_with_loop_brake(args, canonical_root(), notification_log.current_chat_id())
    except (QuestionError, discord_summary.SummaryTooLong, push_proof.ProofError) as error:
        print(f"agent_question: {error}", file=sys.stderr)
        return 1
    if message is None:
        print("The loop-brake question was already sent or queued.")
        return 0
    print(message if args.dry_run else "Push queued (see above)." if getattr(args, "queued", False)
          else {"done": "Done push sent.", "ask": "Question sent.", "parked": "Parked push sent."}[args.command])
    return 0


if __name__ == "__main__":
    sys.exit(main())
