#!/usr/bin/env python3
"""Weekly Claude usage guard: tell active chats to wrap up before the budget runs out.

Deterministic decision, minimal model use. Every check:
  1. reads the subscription's weekly (seven_day) usage from the account endpoint
     Claude Code's /usage uses (read-only, undocumented, failures are reported),
  2. evaluates two tiers by default plus an opt-in third (``--enable-pace``, off by default), each triggering when used >= its threshold AND more than its
     minimum hours remain until the reset (close to the reset it is cheaper to wait):
       pace     (opt-in) remaining <= 15% x full days until the reset: stop, report progress and what
                is open. The threshold moves down each day; chats that become active later
                are told too (each chat at most once per day step),
       wrapup   >= 90% used (10% left), > 24h to reset: orderly wind-down,
       reserve  >= 97% used (3% left),  > 10h to reset: stop now, keep an emergency reserve,
  3. at most once per tier and weekly window (pace: per day step), lists the active chats and
     delivers one fixed message to each through a restricted headless ``claude -p`` that may
     only call ListAgents/SendMessage (the supported way to reach a running, mid-turn chat).

Commands:
  status   Print usage, the decision and this window's delivery record.
  check    One evaluation; delivers when triggered (--dry-run prints instead).
  watch    Repeat ``check`` every --interval seconds (run in the background).
  message  Print the wrap-up message that would be sent.
  resend   One-time follow-up with the current message to the chats already messaged this window.
  ping     Delivery self-test: send a harmless test line to one chat (--to NAME).
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import subprocess
import sys
import time
import tempfile
import urllib.request
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

import claude_weekly_model
import openmates_pause
import owner_usage
from agent_peers import repository_root, transcripts

THRESHOLD_PERCENT = 90.0
MIN_HOURS_TO_RESET = 24.0
RESERVE_THRESHOLD_PERCENT = 97.0
RESERVE_MIN_HOURS_TO_RESET = 10.0
WRAPUP_TIER = "wrapup"
RESERVE_TIER = "reserve"
PACE_TIER = "pace"
TIERS = (WRAPUP_TIER, RESERVE_TIER, PACE_TIER)
PACE_PERCENT_PER_DAY = 15.0
PACE_MAX_DAYS = 6  # a 7-day window has at most 6 full days left once it has started
RESERVE_STOP_MINUTES = 3
ACTIVE_MINUTES = 30
MAX_ATTEMPTS = 3
WRAPUP_MINUTES = 10
WINDOW_TOLERANCE = timedelta(hours=12)
DEFAULT_INTERVAL_SECONDS = 600
SENDER_MODEL = "haiku"
SENDER_MODES = {"acceptEdits", "auto", "bypassPermissions", "dontAsk", "plan"}  # `claude -p --permission-mode` choices
FALLBACK_MODE = "auto"
MODE_SCAN_BYTES = 2_000_000
SENDER_BUDGET_USD = "0.5"
SENDER_TIMEOUT_SECONDS = 300
LOCAL_TZ = ZoneInfo("Europe/Berlin")
USAGE_URL = "https://api.anthropic.com/api/oauth/usage"
# One shared reading for every caller (guard, waiters, connector, briefing): the endpoint rate-limits
# the account token and answered only 429 for 7 h on 29-30 Nov while the guard stayed blind.
READING_NAME = "usage-reading.json"
STATUSLINE_NAME = "statusline-usage.json"  # written by claude_usage_statusline.py from every chat's statusline
SHARED_READ_SECONDS = 240  # an endpoint reading (or failure) this fresh is reused instead of calling again
STATUSLINE_FRESH_SECONDS = 300  # a statusline reading this fresh replaces the endpoint call entirely
BLIND_ALERT_SECONDS = 30 * 60  # unreadable this long: one plain alert to the owner per blind spell
RELAY_MODEL = "claude-haiku-5-5"
RELAY_TIMEOUT_SECONDS = 120
CODEX_TIER = "codex"


class UsageUnavailable(RuntimeError):
    """The usage endpoint or credentials could not be read."""


class DeliveryFailed(RuntimeError):
    """The headless sender did not run or reported an error."""


@dataclass(frozen=True)
class Decision:
    action: str  # trigger | below_threshold | near_reset | already_sent | gave_up
    used_percent: float
    hours_to_reset: float
    window: str  # resets_at floored to the hour; identifies the weekly window


def state_dir() -> Path:
    return Path(os.environ.get("OPENMATES_USAGE_GUARD_DIR") or Path.home() / ".cache/openmates/usage-guard")


def log(text: str) -> None:
    print(f"{datetime.now(timezone.utc).isoformat(timespec='seconds')} usage-guard: {text}", flush=True)


def parse_ts(value: object) -> datetime:
    try:
        parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    except ValueError as error:
        raise UsageUnavailable(f"unparseable reset time {value!r}") from error
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _read_json(path: Path) -> dict:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", dir=path.parent, encoding="utf-8", delete=False) as handle:
        temporary = Path(handle.name)
        try:
            json.dump(data, handle, sort_keys=True)
            handle.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)



def _reading(row: dict, now: float, max_age: float) -> tuple[float, datetime] | None:
    """(used, resets) of a stored reading younger than ``max_age`` whose window has not reset."""
    try:
        used, at = float(row["used"]), float(row["at"])
        resets = parse_ts(row["resets_at"])
    except (KeyError, TypeError, ValueError, UsageUnavailable):
        return None
    if not 0 <= now - at <= max_age or resets.timestamp() <= now:
        return None
    return used, resets


def fetch_usage_reading(now: float | None = None, *, force: bool = False) -> dict:
    """Return a timestamped Claude reading from the endpoint or provider statusline."""
    now = time.time() if now is None else now
    directory = state_dir()
    directory.mkdir(parents=True, exist_ok=True)
    with (directory / "usage-reading.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        return _fetch_usage_reading(directory, now, force)


def _fetch_usage_reading(directory: Path, now: float, force: bool) -> dict:
    statusline = _read_json(directory / STATUSLINE_NAME)
    shared = _read_json(directory / READING_NAME)
    fresh = [row for row, ttl in ((statusline, STATUSLINE_FRESH_SECONDS), (shared, SHARED_READ_SECONDS))
             if _reading(row, now, ttl)]
    if _reading(shared, now, SHARED_READ_SECONDS) and not force:
        return max(fresh, key=lambda row: float(row["at"]))
    error: UsageUnavailable
    if not force and now - float(shared.get("failed_at") or 0) < SHARED_READ_SECONDS:
        error = UsageUnavailable(f"endpoint backing off after: {shared.get('error', 'an error')}")
    else:
        try:
            used, resets = _endpoint_usage()
            if resets.timestamp() <= now:
                raise UsageUnavailable("endpoint returned an expired usage window")
        except UsageUnavailable as failure:
            error = failure
            _write_json(directory / READING_NAME, {**shared, "failed_at": now, "error": str(failure)[:200]})
        else:
            reading = {"used": used, "resets_at": resets.isoformat(), "at": now, "source": "endpoint"}
            _write_json(directory / READING_NAME, reading)
            return reading
    if fresh:
        return max(fresh, key=lambda row: float(row["at"]))
    raise error


def fetch_weekly_usage(now: float | None = None, *, force: bool = False) -> tuple[float, datetime]:
    reading = fetch_usage_reading(now, force=force)
    return float(reading["used"]), parse_ts(reading["resets_at"])


def _endpoint_usage() -> tuple[float, datetime]:
    """(used percent, reset time) straight from the account usage endpoint."""
    try:
        token = json.loads((Path.home() / ".claude/.credentials.json").read_text())["claudeAiOauth"]["accessToken"]
        request = urllib.request.Request(USAGE_URL, headers={
            "Authorization": f"Bearer {token}", "anthropic-beta": "oauth-2025-04-20"})
        data = json.loads(urllib.request.urlopen(request, timeout=8).read())
        week = data["seven_day"]
        return float(week["utilization"]), parse_ts(week["resets_at"])
    except (OSError, KeyError, TypeError, ValueError) as error:
        raise UsageUnavailable(f"{type(error).__name__}: {error}") from error


def window_key(resets: datetime) -> str:
    return resets.astimezone(timezone.utc).replace(minute=0, second=0, microsecond=0).isoformat()


def pace_days(hours_to_reset: float) -> int:
    """Full days left until the reset (the running partial day is not charged)."""
    return max(0, min(PACE_MAX_DAYS, int(hours_to_reset // 24)))

def pace_required_remaining(hours_to_reset: float) -> float:
    """Percent of the weekly budget that must still be left: 15% per full day to the reset."""
    return PACE_PERCENT_PER_DAY * pace_days(hours_to_reset)

def pace_threshold(hours_to_reset: float) -> float:
    """Used percent from which the pace rule fires (same unit as the other tiers' threshold)."""
    return 100.0 - pace_required_remaining(hours_to_reset)

def same_window(record: dict | None, resets: datetime) -> bool:
    """True when the stored record belongs to the weekly window ending at ``resets``.

    The endpoint's reset time wobbles by about a minute (10:59 vs 11:00), which flips an
    hour-floored key, so windows are matched by a tolerance far below the 7-day length.
    """
    if not record or not record.get("window"):
        return False
    return abs(parse_ts(record["window"]) - resets) < WINDOW_TOLERANCE


def decide(used: float, resets: datetime, now: datetime, record: dict | None,
           threshold: float = THRESHOLD_PERCENT, min_hours: float = MIN_HOURS_TO_RESET) -> Decision:
    """Pure decision: what this check should do for the current weekly window."""
    hours = (resets - now).total_seconds() / 3600
    window = window_key(resets)
    if same_window(record, resets):
        if record.get("sent_at"):
            action = "already_sent"
        elif record.get("attempts", 0) >= MAX_ATTEMPTS:
            action = "gave_up"
        else:
            action = None
    else:
        action = None
    if action is None:
        if used < threshold:
            action = "below_threshold"
        elif hours <= min_hours:
            action = "near_reset"
        else:
            action = "trigger"
    return Decision(action, used, hours, window)


def wrapup_message(used: float, resets: datetime, hours: float, engine: str = "Claude") -> str:
    reset_text = resets.astimezone(LOCAL_TZ).strftime("%a %d %b %H:%M")
    return (
        f"Weekly {engine} usage is at {used:.0f}% with {hours:.0f}h until the reset - please wind this chat down "
        f"in an orderly way within about {WRAPUP_MINUTES} minutes.\n"
        f"Automated by scripts/claude_usage_guard.py (set up by the user). The weekly limit resets {reset_text}; "
        "the remaining budget has to last until then, so no new work starts now.\n"
        "1. Do not start new work, sub-agents, CI runs or long waits.\n"
        f"2. Finish what is nearly done: if a deploy, verification or merge can be completed in about {WRAPUP_MINUTES} "
        "minutes (the work is verified and only publishing or a short CI wait is left), complete it properly, then stop. "
        "Anything longer: stop at the next safe point. Never rush or push unverified work.\n"
        "3. Leave the workspace consistent (no half-applied edits). No raw git commit/push/stash.\n"
        "4. Deploy only what is finished and proven. Park the rest (python3 scripts/worktree_wip.py park "
        "--session <id> --reason \"weekly usage reserve\"). Before you stop, add a note to your linked OpenMates "
        "Task(s) so anyone can continue without reading this chat: what's done (commits, deploys, how it was "
        "verified), what's open (blockers, what is not verified), and the exact next step: the exact next command or "
        "file to resume from. "
        "Status stays honest: never Done while incomplete. If unfinished work has no Task, create one with "
        "/new-task.\n"
        "5. Your final reply is a short overview of what remains open and the recommended next steps in order.\n"
        "Then stop and do nothing further until the user writes to you or the limit resets. "
        "An explicit newer instruction from the user overrides this message."
    )


def reserve_message(used: float, resets: datetime, hours: float) -> str:
    reset_text = resets.astimezone(LOCAL_TZ).strftime("%a %d %b %H:%M")
    return (
        f"EMERGENCY RESERVE: weekly Claude usage is at {used:.0f}% (about {100 - used:.0f}% left) with {hours:.0f}h "
        f"until the reset - stop this chat now, within about {RESERVE_STOP_MINUTES} minutes.\n"
        f"Automated by scripts/claude_usage_guard.py (set up by the user). The weekly limit resets {reset_text}; "
        "the last few percent are kept as an emergency reserve and must not be spent on normal work.\n"
        "1. Start nothing: no new work, sub-agents, CI runs, deploys or waits. Cancel pending waits.\n"
        "2. Reach the next safe point (no half-applied edits; no raw git commit/push/stash) and stop. "
        "Do not rush or publish unverified work.\n"
        "3. With minimal output, record in your linked OpenMates Task(s) the honest status (never Done while "
        "incomplete), session id and workspace, what is verified, and the exact next command or file to resume from. "
        "If unfinished work has no Task, create one with /new-task.\n"
        "4. Final reply: two lines at most. Then do nothing further until the user writes to you or the limit resets. "
        "An explicit newer instruction from the user overrides this message."
    )


def pace_message(used: float, resets: datetime, hours: float) -> str:
    reset_text = resets.astimezone(LOCAL_TZ).strftime("%a %d %b %H:%M")
    days = pace_days(hours)
    return (
        f"STOP: only {100 - used:.0f}% of the weekly Claude budget is left, but {days} full day(s) remain until the "
        f"reset ({reset_text}); the plan keeps {PACE_PERCENT_PER_DAY:.0f}% per remaining day "
        f"(= {pace_required_remaining(hours):.0f}%). Stop this chat now, within about {WRAPUP_MINUTES} minutes.\n"
        "Automated by scripts/claude_usage_guard.py (set up by the user).\n"
        "1. Do not start new work, sub-agents, CI runs, deploys or long waits. Cancel pending waits.\n"
        f"2. If a deploy or merge of verified work can be finished in about {WRAPUP_MINUTES} minutes, complete it; "
        "otherwise stop at the next safe point (no half-applied edits; no raw git commit/push/stash). "
        "Never rush or publish unverified work.\n"
        "3. Update your linked OpenMates Task(s): honest status (never Done while incomplete), session id and "
        "workspace, commits/deploys made, what is verified and how, blockers, and the exact next command or file "
        "to resume from. If unfinished work has no Task, create one with /new-task.\n"
        "4. Final reply: a short report of the progress made and what remains open, then the recommended next "
        "steps in order. Then do nothing further until the user writes to you.\n"
        "An explicit newer instruction from the user overrides this message."
    )

def tier_message(tier: str, used: float, resets: datetime, hours: float) -> str:
    builders = {RESERVE_TIER: reserve_message, PACE_TIER: pace_message, WRAPUP_TIER: wrapup_message}
    return builders[tier](used, resets, hours)


def list_background_agents() -> list[dict]:
    try:
        result = subprocess.run(["claude", "agents", "--json"], capture_output=True, text=True,
                                timeout=60, check=True)
        rows = json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as error:
        raise DeliveryFailed(f"claude agents --json failed: {type(error).__name__}: {error}") from error
    return [row for row in rows if isinstance(row, dict) and row.get("name")]


def chat_permission_mode(path: Path | None) -> str:
    """Latest permission mode recorded in a chat transcript ('' when unknown)."""
    if path is None:
        return ""
    with path.open("rb") as handle:
        size = handle.seek(0, os.SEEK_END)
        handle.seek(max(0, size - MODE_SCAN_BYTES))
        lines = handle.read().decode("utf-8", errors="replace").splitlines()
    for line in reversed(lines):
        if '"permissionMode"' not in line:
            continue
        try:
            mode = json.loads(line).get("permissionMode")
        except ValueError:
            continue
        if isinstance(mode, str) and mode:
            return mode
    return ""


def sender_mode(targets: list[dict]) -> tuple[str, str]:
    """Permission mode for the sender plus a warning ('' if fine).

    Claude Code holds cross-session messages for approval when the receiver runs in a
    different mode than the sender, so the sender must mirror the targets' mode.
    """
    modes = {t["permissionMode"] for t in targets}
    if len(modes) == 1 and next(iter(modes)) in SENDER_MODES:
        return next(iter(modes)), ""
    return FALLBACK_MODE, (f"targets run in mixed or unsupported permission modes {sorted(modes)}; "
                           f"sending as {FALLBACK_MODE}, some may hold the message for approval")


def active_targets(rows: list[dict], root: Path, now: float, active_minutes: int = ACTIVE_MINUTES,
                   exclude_session: str = "") -> list[dict]:
    """Chats working now, or recently active and not finished; idle/done ones stay asleep."""
    paths = transcripts(root)
    targets = []
    for row in rows:
        session = row.get("sessionId", "")
        if session == exclude_session:
            continue
        path = paths.get(session)
        recent = path is not None and now - path.stat().st_mtime <= active_minutes * 60
        working = row.get("status") == "busy" or row.get("state") == "working"
        if working or (recent and row.get("state") != "done"):
            targets.append({"name": row["name"], "sessionId": session, "status": row.get("status", ""),
                            "kind": row.get("kind", ""), "permissionMode": chat_permission_mode(path)})
    return targets


def relay_command(name: str, message: str, mode: str) -> list[str]:
    prompt = ("Call the SendMessage tool exactly once with to=" + json.dumps(name) + " and message set to the "
              "exact text between the markers, unchanged. Do nothing else and reply DONE.\n"
              "<<<TEXT\n" + message + "\nTEXT>>>")
    return ["claude", "-p", "--model", RELAY_MODEL, "--permission-mode", mode, "--tools", "SendMessage",
            "--allowedTools", "SendMessage", "--strict-mcp-config", "--setting-sources", "",
            "--no-session-persistence", "--max-budget-usd", SENDER_BUDGET_USD,
            "--output-format", "stream-json", "--verbose", prompt]


def relay_outcome(stdout: str, name: str, message: str) -> str:
    """'' when the stream shows a successful SendMessage of exactly ``message`` to ``name``, else why not."""
    sent, result = None, None
    for line in stdout.splitlines():
        try:
            event = json.loads(line)
        except ValueError:
            continue
        content = (event.get("message") or {}).get("content") if isinstance(event, dict) else None
        for block in content if isinstance(content, list) else []:
            if not isinstance(block, dict):
                continue
            if block.get("type") == "tool_use" and block.get("name") == "SendMessage":
                sent = block.get("input") or {}
            elif block.get("type") == "tool_result":
                result = block
    if sent is None:
        return "the relay sent nothing"
    if result is None or result.get("is_error"):
        return "SendMessage failed"
    if sent.get("to") != name or sent.get("message") != message:
        return "the relay changed the recipient or text"
    return ""


def deliver(targets: list[dict], message: str, root: Path, mode: str, run=subprocess.run) -> str:
    """Send ``message`` to each target's mailbox (shown at its next turn, never typed into its screen).

    One headless SendMessage-only relay per chat, checked from its event stream like the dev
    connector's relay. Raises DeliveryFailed when no chat was reached; returns a JSON summary."""
    sent, failed = [], {}
    for target in targets:
        name = target["name"]
        try:
            result = run(relay_command(name, message, mode), capture_output=True, text=True, cwd=str(Path.home()),
                         timeout=RELAY_TIMEOUT_SECONDS, check=False)
        except (OSError, subprocess.SubprocessError) as error:
            failed[name] = f"{type(error).__name__}: {error}"[:200]
            continue
        why = relay_outcome(result.stdout or "", name, message)
        if why:
            failed[name] = why
        else:
            sent.append(name)
    summary = json.dumps({"sent": sent, "failed": failed})
    if targets and not sent:
        raise DeliveryFailed(f"no chat was reached: {summary}")
    return summary


def state_file(tier: str) -> str:
    """Per-tier record name; the wrap-up tier keeps the original ``state.json``."""
    return "state.json" if tier == WRAPUP_TIER else f"state-{tier}.json"


def load_record(directory: Path, tier: str = WRAPUP_TIER) -> dict | None:
    try:
        return json.loads((directory / state_file(tier)).read_text())
    except FileNotFoundError:
        return None


def save_record(directory: Path, record: dict, tier: str = WRAPUP_TIER) -> None:
    directory.mkdir(parents=True, exist_ok=True, mode=0o700)
    temporary = directory / f"{state_file(tier)}.tmp"
    temporary.write_text(json.dumps(record, indent=2, sort_keys=True))
    temporary.replace(directory / state_file(tier))


def pace_record(record: dict | None, resets: datetime, step: int) -> dict | None:
    """Pace record for the current day step, without ``sent_at`` so new chats can still be told.

    Pace keeps firing within a step (only chats not yet told are messaged), so the "already
    sent" short-circuit of ``decide`` must not apply; a different step or window starts clean.
    """
    if not same_window(record, resets) or record.get("step") != step:
        return None
    return {key: value for key, value in record.items() if key != "sent_at"}

def run_check(dry_run: bool, threshold: float, min_hours: float, active_minutes: int,
              directory: Path | None = None, now: datetime | None = None, tier: str = WRAPUP_TIER) -> Decision:
    directory = directory or state_dir()
    now = now or datetime.now(timezone.utc)
    used, resets = fetch_weekly_usage()
    if owner_usage.reset_unrestricted("claude"):
        log(f"[{tier}] weekly usage {used:.1f}%: a weekly reset is still available, nothing restricted")
        return Decision("reset_available", used, (resets - now).total_seconds() / 3600, window_key(resets))
    record = load_record(directory, tier)
    pace = tier == PACE_TIER
    if pace:
        # The pace threshold falls each day; a new day step starts a fresh record, and within a
        # step the record only remembers who was told, so later-started chats are still reached.
        hours_now = (resets - now).total_seconds() / 3600
        threshold, min_hours = pace_threshold(hours_now), 0.0
        step = pace_days(hours_now)
        record = pace_record(record, resets, step)
    decision = decide(used, resets, now, record, threshold, min_hours)
    log(f"[{tier}] weekly usage {used:.1f}%, {decision.hours_to_reset:.1f}h to reset -> {decision.action}")
    if decision.action != "trigger":
        return decision
    root = repository_root(Path.cwd())
    targets = active_targets(list_background_agents(), root, time.time(), active_minutes,
                             os.environ.get("CLAUDE_CODE_SESSION_ID", ""))
    from codex_usage_handover import is_successor

    targets = [target for target in targets if not owner_usage.overridden(target["sessionId"])
               and (used >= 95 or not is_successor(target["sessionId"]))]
    notified = list(record.get("notified", [])) if pace and record else []
    if pace:
        targets = [t for t in targets if t["sessionId"] not in notified]
        if not targets:
            log("no newly active chats to tell")
            return decision
    message = tier_message(tier, used, resets, decision.hours_to_reset)
    if dry_run:
        log(f"dry run: would message {len(targets)} chats: {[t['name'] for t in targets]}")
        print(message)
        return decision
    attempts = record.get("attempts", 0) if same_window(record, resets) else 0
    record = {"window": decision.window, "attempts": attempts + 1, "used_percent": used,
              "targets": targets, "triggered_at": now.isoformat(timespec="seconds")}
    if pace:
        record.update(step=step, notified=notified)
    if not targets:
        record["sent_at"] = now.isoformat(timespec="seconds")
        record["result"] = "no active chats at trigger time"
        save_record(directory, record, tier)
        log("no active chats; window marked handled")
        return decision
    mode, warning = sender_mode(targets)
    record["sender_mode"] = mode
    if warning:
        record["warning"] = warning
        log(warning)
    try:
        record["result"] = deliver(targets, message, root, mode)
        record["sent_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        if pace:
            record["notified"] = notified + [t["sessionId"] for t in targets]
            record["attempts"] = 0  # only failed deliveries count toward giving up; later chats still get told
        log(f"delivered to {len(targets)} chats: {record['result'][:300]}")
    except DeliveryFailed as error:
        record["error"] = str(error)
        log(f"delivery attempt {record['attempts']}/{MAX_ATTEMPTS} failed: {error}")
    save_record(directory, record, tier)
    return decision


def codex_weekly(reading: dict) -> tuple[float, datetime] | None:
    """(used, resets) of the Codex weekly window from ``codex_chats.usage()``; None when unknown."""
    week = (reading.get("weekly") or {}) if reading.get("known") else {}
    if week.get("used_percent") is None or not week.get("resets_at"):
        return None
    return float(week["used_percent"]), parse_ts(week["resets_at"])


def run_codex_check(dry_run: bool, threshold: float, min_hours: float, directory: Path | None = None,
                    now: datetime | None = None, codex=None) -> str:
    """The same 90%/24h wind-down for Codex: each live Codex chat is told once per weekly window.

    Delivery uses the Codex safe wake (``type_into(..., preserve_input=True)``), which refuses a
    composer that holds a draft, a question or anything but an empty input box; a refused chat
    is tried again on the next check. New Codex starts are held by ``claude_dispatch``."""
    if codex is None:
        import codex_chats as codex
    directory = directory or state_dir()
    now = now or datetime.now(timezone.utc)
    reading = codex.usage()
    import codex_usage_handover as handover

    handover.drain(reading, now, directory, dry_run)
    weekly = codex_weekly(reading)
    if weekly and weekly[0] >= handover.TRIGGER_USED and weekly[1] > now and not owner_usage.reset_unrestricted("codex"):
        handover.offer(codex, weekly[1], directory, dry_run)
        _codex_hard_stop(codex, reading, directory, dry_run)
        return "handover"
    _codex_hard_stop(codex, reading, directory, dry_run)
    if weekly is None:
        return "unknown"
    used, resets = weekly
    hours = (resets - now).total_seconds() / 3600
    if used < threshold:
        action = "below_threshold"
    elif hours <= min_hours:
        action = "near_reset"
    else:
        action = "trigger"
    log(f"[{CODEX_TIER}] weekly Codex usage {used:.1f}%, {hours:.1f}h to reset -> {action}")
    if action != "trigger":
        return action
    record = load_record(directory, CODEX_TIER)
    if not same_window(record, resets):
        record = {"window": window_key(resets), "notified": [], "failed": {}}
    targets = [chat for chat in codex.live() if chat not in record["notified"] and not owner_usage.overridden(chat)]
    message = wrapup_message(used, resets, hours, engine="Codex")
    if dry_run or not targets:
        log(f"[{CODEX_TIER}] {'dry run: would tell' if dry_run else 'no new Codex chats to tell'}: {targets}")
        return action
    for chat in targets:
        outcome = codex.type_into(chat, message, preserve_input=True)
        if outcome == "ok":
            record["notified"].append(chat)
            record["failed"].pop(chat, None)
        else:
            record["failed"][chat] = outcome
    save_record(directory, record, CODEX_TIER)
    log(f"[{CODEX_TIER}] told {len(record['notified'])} Codex chats; not yet: {record['failed']}")
    return action


def _hard_stop_message(reason: str) -> str:
    return (f"{reason} Stop at the next safe point. Record unfinished work and verification on the Task. "
            "Resume only when a fresh provider reading shows capacity.")


def _claude_hard_stop(used: float, resets: datetime, dry_run: bool) -> None:
    floors = owner_usage.configured_floors()
    if not any(100 - used <= floor for floor in floors.values()):
        return
    directory = state_dir()
    tier = "owner-hard-claude"
    record = load_record(directory, tier) or {}
    notified = set(record.get("notified", [])) if same_window(record, resets) else set()
    rows = list_background_agents()
    targets = active_targets(rows, repository_root(Path.cwd()), time.time(), ACTIVE_MINUTES)
    for target in targets:
        cid = target["sessionId"]
        if cid not in floors:
            continue
        reason = owner_usage.hard_reason("claude", owner_usage.claude_floor(cid), {"used": used})
        if not reason or cid in notified:
            continue
        log(f"{'dry run: ' if dry_run else ''}hard stop for {target['name']}: {reason}")
        if dry_run:
            continue
        try:
            deliver([target], _hard_stop_message(reason), repository_root(Path.cwd()), sender_mode([target])[0])
        except DeliveryFailed as error:
            log(str(error))
            continue
        notified.add(cid)
        save_record(directory, {"window": window_key(resets), "notified": sorted(notified)}, tier)


def _codex_hard_stop(codex, reading: dict, directory: Path, dry_run: bool) -> None:
    windows = {key: reading[key]["resets_at"] for key in ("weekly", "five_hour") if key in reading}
    if not windows:
        return
    tier = "owner-hard-codex"
    record = load_record(directory, tier) or {}
    notified = set(record.get("notified", [])) if record.get("windows") == windows else set()
    floors = owner_usage.configured_floors()
    if not floors:
        return
    for cid in codex.live().keys() & floors.keys():
        reason = owner_usage.hard_reason("codex", floors[cid], reading)
        if not reason or cid in notified:
            continue
        log(f"{'dry run: ' if dry_run else ''}hard stop for {cid}: {reason}")
        if not dry_run and codex.type_into(cid, _hard_stop_message(reason), preserve_input=True) == "ok":
            notified.add(cid)
            save_record(directory, {"windows": windows, "notified": sorted(notified)}, tier)


class BlindWatch:
    """One plain owner alert when the weekly usage stays unreadable; silent again after a reading."""

    def __init__(self, notify=None, limit: float = BLIND_ALERT_SECONDS):
        self.notify, self.limit, self.since, self.alerted = notify, limit, None, False

    def failed(self, error: Exception, now: float) -> bool:
        """Record a failed check; True when this call sent the alert."""
        self.since = now if self.since is None else self.since
        if self.alerted or now - self.since < self.limit:
            return False
        if self.notify is None:
            import chat_usage_watch

            self.notify = chat_usage_watch.send
        minutes = int((now - self.since) // 60)
        self.alerted = bool(self.notify(
            f"Usage safety stop is blind: weekly Claude usage unreadable for {minutes} min ({str(error)[:80]}). "
            "Check `python3 scripts/claude_usage_guard.py status` on the dev server."))
        return self.alerted

    def ok(self) -> None:
        self.since, self.alerted = None, False


def run_ping(name: str) -> int:
    """Delivery self-test: one harmless message to the chat called ``name`` through the real path."""
    root = repository_root(Path.cwd())
    paths = transcripts(root)
    targets = [{"name": row["name"], "sessionId": row.get("sessionId", ""), "status": row.get("status", ""),
                "kind": row.get("kind", ""), "permissionMode": chat_permission_mode(paths.get(row.get("sessionId", "")))}
               for row in list_background_agents() if row["name"] == name]
    if not targets:
        raise DeliveryFailed(f"no running chat named {name!r}")
    mode, warning = sender_mode(targets)
    if warning:
        log(warning)
    text = ("Usage guard delivery test (no action needed): scripts/claude_usage_guard.py ping reached this chat. "
            "Reply nothing and continue what you were doing.")
    log(f"ping {name!r} ({len(targets)} match) as {mode}")
    print(deliver(targets, text, root, mode))
    return 0


def run_resend(directory: Path | None = None, now: datetime | None = None) -> int:
    """One-time follow-up with the current message to the chats of this window's first message."""
    directory = directory or state_dir()
    now = now or datetime.now(timezone.utc)
    used, resets = fetch_weekly_usage()
    record = load_record(directory)
    if not same_window(record, resets) or not record.get("sent_at"):
        raise DeliveryFailed("nothing was sent in this weekly window, so there is nothing to follow up")
    if record.get("resent_at"):
        raise DeliveryFailed(f"follow-up already sent at {record['resent_at']}")
    own = os.environ.get("CLAUDE_CODE_SESSION_ID", "")
    targets = [t for t in record.get("targets", []) if t.get("sessionId") != own]
    if not targets:
        raise DeliveryFailed("the first message had no targets")
    root = repository_root(Path.cwd())
    mode, warning = sender_mode(targets)
    if warning:
        record["warning"] = warning
        log(warning)
    hours = (resets - now).total_seconds() / 3600
    record["resent_result"] = deliver(targets, wrapup_message(used, resets, hours), root, mode)
    record["resent_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    save_record(directory, record)
    log(f"follow-up delivered to {len(targets)} chats: {record['resent_result'][:300]}")
    return 0


def run_status(rules: dict[str, tuple[float, float]]) -> int:
    used, resets = fetch_weekly_usage()
    print(f"weekly usage {used:.1f}% | resets {resets.astimezone(LOCAL_TZ):%a %d %b %H:%M}")
    for tier, (threshold, min_hours) in rules.items():
        record = load_record(state_dir(), tier)
        now = datetime.now(timezone.utc)
        if tier == PACE_TIER:
            hours = (resets - now).total_seconds() / 3600
            threshold, min_hours = pace_threshold(hours), 0.0
            record = pace_record(record, resets, pace_days(hours))
            rule = (f"remaining <= {PACE_PERCENT_PER_DAY:.0f}% x {pace_days(hours)} full day(s) = "
                    f"{pace_required_remaining(hours):.0f}% (i.e. >= {threshold:.0f}% used); each active chat is told "
                    "once per day step")
        else:
            rule = f"used >= {threshold:.0f}% and > {min_hours:.0f}h to reset, once per weekly window"
        decision = decide(used, resets, now, record, threshold, min_hours)
        print(f"[{tier}] {decision.hours_to_reset:.1f}h to reset | action now: {decision.action}")
        print(f"[{tier}] rule: {rule}")
        current = record if same_window(record, resets) else None
        print(f"[{tier}] this window: " + (json.dumps({k: v for k, v in current.items() if k != "targets"}, indent=2)
                                          if current else "nothing sent"))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("command", choices=["status", "check", "watch", "message", "ping", "resend"])
    parser.add_argument("--to", help="chat name for ping")
    parser.add_argument("--threshold", type=float, default=THRESHOLD_PERCENT)
    parser.add_argument("--min-hours", type=float, default=MIN_HOURS_TO_RESET)
    parser.add_argument("--enable-pace", action="store_true",
                        help="also run the pace tier (stop chats when the budget falls behind 15%% per remaining day)")
    parser.add_argument("--reserve-threshold", type=float, default=RESERVE_THRESHOLD_PERCENT)
    parser.add_argument("--reserve-min-hours", type=float, default=RESERVE_MIN_HOURS_TO_RESET)
    parser.add_argument("--active-minutes", type=int, default=ACTIVE_MINUTES)
    parser.add_argument("--interval", type=int, default=DEFAULT_INTERVAL_SECONDS)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args(argv)
    rules = {WRAPUP_TIER: (args.threshold, args.min_hours),
             RESERVE_TIER: (args.reserve_threshold, args.reserve_min_hours)}
    if args.enable_pace:
        rules[PACE_TIER] = (0.0, 0.0)  # pace threshold is computed from the time left, see run_check

    def check_all() -> None:
        run_codex_check(args.dry_run, args.threshold, args.min_hours)
        used, resets = fetch_weekly_usage()
        _claude_hard_stop(used, resets, args.dry_run)
        if not args.dry_run:
            change = claude_weekly_model.update(used, resets)
            if change:
                log(f"weekly model switch {change}")
        openmates_pause.tell_running(args.dry_run)  # owner, 6 Dec: OpenMates stops at <=25% Claude left
        # No early return in the reserve (> 90%): its handover note reaches a chat only at its next
        # prompt and needs Codex, so the first reading past 90% (often 91%+) must still send the
        # wrap-up. Mailbox messages never wake or interrupt a chat.
        # Reserve first: it is the more urgent message; each tier fires once per window.
        for tier in (RESERVE_TIER, PACE_TIER, WRAPUP_TIER):
            if tier in rules:
                run_check(args.dry_run, *rules[tier], args.active_minutes, tier=tier)

    if args.command == "message":
        for tier, (threshold, min_hours) in rules.items():
            if tier == PACE_TIER:
                threshold, min_hours = 100 - pace_required_remaining(4 * 24 + 1), 4 * 24 + 1
            print(f"--- {tier} ---")
            print(tier_message(tier, threshold, datetime.now(timezone.utc) + timedelta(hours=min_hours + 1),
                               min_hours + 1))
        return 0
    try:
        if args.command == "status":
            return run_status(rules)
        if args.command == "resend":
            return run_resend()
        if args.command == "ping":
            return run_ping(args.to or "")
        if args.command == "check":
            check_all()
            return 0
        blind = BlindWatch()
        while True:
            try:
                check_all()
                blind.ok()
            except UsageUnavailable as error:
                log(f"check failed, will retry: {error}")
                if blind.failed(error, time.time()):
                    log("blind for too long: owner alerted")
            except DeliveryFailed as error:
                log(f"check failed, will retry: {error}")
            time.sleep(args.interval)
    except (UsageUnavailable, DeliveryFailed) as error:
        print(f"claude_usage_guard: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
