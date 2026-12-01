"""Daily deterministic Dependabot lane (owner decision 1 Dec): fix on dev, one push a day.

Runs once a day without AI (`security_monitor.py dependabot`):

1. Reads the open Dependabot alerts of the repository and groups them per
   (ecosystem, package). The target is the highest first-patched version of the
   group, so one bump closes every advisory of that package.
2. Reads the versions installed on dev from the canonical checkout's lockfiles
   (pnpm-lock.yaml, every Cargo.lock). A group whose installed versions already
   reach the target is "fixed on dev, waiting for the release PR" and is skipped:
   GitHub closes the alert once the release reaches main.
3. Critical and high groups are handled every day, medium and low only on
   Mondays (weekly batch).
4. A same-major bump that passes the 7-day release-age rule starts one guarded
   fix chat (the `security-fix` skill through autofix.run_fix): its own session,
   path guard, isolated CI, dev-only deploy, smoke check. Never main, never prod.
5. A fixed version younger than 7 days waits silently and is retried every day.
   Everything else (major upgrade, no fixed version, GitHub Actions, failed or
   refused fix) becomes one OpenMates Task per package, created once.
6. One plain Discord notice per day, only when something was fixed or a new
   item needs the owner. Routine runs with nothing new stay silent.

State (what was dispatched, which Tasks exist, last push date) lives in the
private state database; nothing about individual alerts goes into the repository.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
import json
from pathlib import Path
import re
import subprocess
import sys
from typing import TYPE_CHECKING, Any, Callable, Mapping

from security_monitoring import release_age
from security_monitoring.fix_batch import AgeCheck, default_age_check
from security_monitoring.notify import default_task_creator
from security_monitoring.sources.fetch import FetchError, default_fetch
from security_monitoring.sources.packages import REPOSITORY

if TYPE_CHECKING:  # pragma: no cover - typing only
    from security_monitoring.dispatch import Dispatcher

DAILY_SEVERITIES = frozenset({"critical", "high"})
WEEKLY_SEVERITIES = frozenset({"medium", "moderate", "low"})
WEEKLY_DAY = 0  # Monday
ECOSYSTEMS = {"npm": "npm", "rust": "crates.io", "pip": "PyPI"}
META_PREFIX = "dependabot_lane:"
PUSH_LIMIT = 300
_LOWER_BOUND = re.compile(r">=?\s*([0-9][0-9A-Za-z.+-]*)")

Fetch = Callable[..., Any]
Pusher = Callable[[str], bool]
TaskCreator = Callable[[str, str], "str | None"]


@dataclass
class Group:
    """Every open alert of one package; one bump to `target` closes them all."""

    ecosystem: str  # Dependabot ecosystem name (npm, rust, pip, actions, ...)
    package: str
    severity: str = "low"
    target: str = ""
    alerts: list[int] = field(default_factory=list)
    advisories: list[str] = field(default_factory=list)
    manifests: set[str] = field(default_factory=set)
    lower_bounds: list[str] = field(default_factory=list)
    missing_fix: bool = False

    @property
    def key(self) -> str:
        return f"{self.ecosystem}:{self.package.lower()}"

    @property
    def label(self) -> str:
        return f"{self.package} {self.target}".strip()


@dataclass
class LanePlan:
    fix: list[tuple[Group, str]] = field(default_factory=list)  # (group, current version)
    fixed_on_dev: list[Group] = field(default_factory=list)
    decisions: list[tuple[Group, str]] = field(default_factory=list)  # (group, reason)
    waiting: list[tuple[Group, str]] = field(default_factory=list)  # fixed version younger than 7 days: retried daily, silent
    deferred_weekly: list[Group] = field(default_factory=list)


_RANK = {"critical": 0, "high": 1, "medium": 2, "moderate": 2, "low": 3}


def group_alerts(alerts: list[Mapping[str, Any]]) -> list[Group]:
    groups: dict[str, Group] = {}
    for alert in alerts:
        dep = alert.get("dependency") or {}
        pkg = dep.get("package") or {}
        ecosystem, name = str(pkg.get("ecosystem") or ""), str(pkg.get("name") or "")
        if not ecosystem or not name:
            continue
        group = groups.setdefault(f"{ecosystem}:{name.lower()}", Group(ecosystem, name))
        severity = str((alert.get("security_advisory") or {}).get("severity") or "low").lower()
        if _RANK.get(severity, 3) < _RANK.get(group.severity, 3):
            group.severity = severity
        vulnerability = alert.get("security_vulnerability") or {}
        fixed = ((vulnerability.get("first_patched_version") or {}).get("identifier")) or ""
        if not fixed:
            group.missing_fix = True
        elif not group.target or release_age.version_key(fixed) > release_age.version_key(group.target):
            group.target = fixed
        bound = _LOWER_BOUND.search(str(vulnerability.get("vulnerable_version_range") or ""))
        if bound:
            group.lower_bounds.append(bound.group(1))
        if isinstance(alert.get("number"), int):
            group.alerts.append(alert["number"])
        ghsa = (alert.get("security_advisory") or {}).get("ghsa_id")
        if ghsa and ghsa not in group.advisories:
            group.advisories.append(str(ghsa))
        if dep.get("manifest_path"):
            group.manifests.add(str(dep["manifest_path"]))
    return sorted(groups.values(), key=lambda g: (_RANK.get(g.severity, 3), g.key))


def installed_versions(root: Path, group: Group) -> list[str]:
    """Versions of the package in dev's lockfiles; empty when the lockfile format is not read."""
    found: set[str] = set()
    if group.ecosystem == "npm":
        lock = root / "pnpm-lock.yaml"
        pattern = re.compile(r"^  '?" + re.escape(group.package) + r"@([0-9][^:'(\s]*)", re.MULTILINE)
        if lock.is_file():
            found.update(pattern.findall(lock.read_text(encoding="utf-8")))
    elif group.ecosystem == "rust":
        pattern = re.compile(r'^name = "' + re.escape(group.package) + r'"\nversion = "([^"]+)"', re.MULTILINE)
        locks = {root / "Cargo.lock"} | {root / m for m in group.manifests if m.endswith("Cargo.lock")}
        for lock in locks:
            if lock.is_file():
                found.update(pattern.findall(lock.read_text(encoding="utf-8")))
    return sorted(found, key=release_age.version_key)


def _same_major(current: str, target: str) -> bool:
    cur, tgt = release_age.version_key(current)[0], release_age.version_key(target)[0]
    if not cur or not tgt or cur[0] != tgt[0]:
        return False
    return cur[0] != 0 or (len(cur) > 1 and len(tgt) > 1 and cur[1] == tgt[1])


def plan(groups: list[Group], root: Path, now: datetime, age_check: AgeCheck = default_age_check) -> LanePlan:
    result = LanePlan()
    weekly = now.weekday() == WEEKLY_DAY
    for group in groups:
        if group.severity not in DAILY_SEVERITIES and not weekly:
            result.deferred_weekly.append(group)
            continue
        if group.missing_fix or not group.target:
            result.decisions.append((group, "no fixed version is published yet"))
            continue
        if group.ecosystem not in ECOSYSTEMS:
            result.decisions.append((group, f"{group.ecosystem} updates are applied by hand"))
            continue
        installed = installed_versions(root, group)
        vulnerable = [v for v in installed if release_age.version_key(v) < release_age.version_key(group.target)]
        if installed and not vulnerable:
            result.fixed_on_dev.append(group)
            continue
        current = (vulnerable or sorted(group.lower_bounds, key=release_age.version_key) or [""])[0]
        if not current:
            result.decisions.append((group, "installed version could not be determined"))
            continue
        if not all(_same_major(v, group.target) for v in (vulnerable or [current])):
            result.decisions.append((group, f"major upgrade {current} -> {group.target} (breaking changes)"))
            continue
        ok, reason = age_check(ECOSYSTEMS[group.ecosystem], group.package, current, group.target, now)
        if not ok:
            result.waiting.append((group, reason))
            continue
        result.fix.append((group, current))
    return result


def _target_files(group: Group) -> list[str]:
    files = set(group.manifests)
    if group.ecosystem == "npm":
        files.update({"package.json", "pnpm-lock.yaml"})  # root pnpm.overrides pin transitive versions
    if group.ecosystem == "rust":
        files.add("Cargo.lock")
    return sorted(files)


def fix_request(group: Group, current: str) -> dict[str, Any]:
    """Request for the security-fix skill, same shape as the daily patch/minor lane."""
    return {
        "incident_id": f"dependabot:{group.key}",
        "incident_ids": [f"dependabot-alert:{n}" for n in group.alerts[:20]],
        "lane": "daily_patch_minor",
        "source": "dependabot",
        "advisory_ids": group.advisories[:8],
        "observation_identity": f"{group.advisories[0] if group.advisories else group.key}|{ECOSYSTEMS[group.ecosystem]}:{group.package}",
        "fix_class": "dependency_bump",
        "target_files": _target_files(group),
        "package": group.package,
        "ecosystem": ECOSYSTEMS[group.ecosystem],
        "from_version": current,
        "target_version": group.target,
        "mitigation": None,
        "environments": ["dev"],
        "actively_exploited": False,
        "release_age_required": True,
    }


def push_notice(text: str) -> bool:
    script = Path(__file__).resolve().parents[1] / "agent_question.py"
    result = subprocess.run([sys.executable, str(script), "notice", "--text", text],
                            capture_output=True, text=True, check=False, timeout=120)
    return result.returncode == 0


def _short(items: list[str], limit: int = 4) -> str:
    return ", ".join(items[:limit]) + (f" and {len(items) - limit} more" if len(items) > limit else "")


def push_text(fixed: list[str], needs_you: list[str]) -> str:
    parts = []
    if fixed:
        parts.append(f"Security fixes deployed to dev for {_short(fixed)}; they ship with the next release PR.")
    if needs_you:
        parts.append(f"Needs you (see Tasks): {_short(needs_you)}.")
    return " ".join(parts)[:PUSH_LIMIT]


def run(dispatcher: "Dispatcher", *, fetch: Fetch = default_fetch, age_check: AgeCheck = default_age_check,
        task_creator: TaskCreator = default_task_creator, pusher: Pusher = push_notice) -> dict[str, Any]:
    settings, store, now = dispatcher.settings, dispatcher.store, dispatcher.now
    try:
        alerts = fetch(f"gh:repos/{REPOSITORY}/dependabot/alerts?state=open&per_page=100", {"paginate": True})
    except FetchError as error:
        dispatcher.raise_health("dependabot_lane:fetch", "source_failed", f"Dependabot alerts could not be read ({error}).")
        return {"error": str(error)}
    lane = plan(group_alerts(alerts), settings.project_root, now, age_check)
    summary: dict[str, Any] = {
        "alerts": len(alerts), "fix": [g.label for g, _ in lane.fix],
        "fixed_on_dev": [g.label for g in lane.fixed_on_dev],
        "decisions": [f"{g.label}: {reason}" for g, reason in lane.decisions],
        "waiting": [f"{g.label}: {reason}" for g, reason in lane.waiting],
        "deferred_weekly": [g.label for g in lane.deferred_weekly], "results": {},
    }
    hold = settings.dry_run or settings.no_agents
    fixed: list[str] = []
    decisions = list(lane.decisions)
    for group, current in lane.fix:
        if hold:
            dispatcher.plan(f"would start a guarded fix chat for {group.package} {current} -> {group.target}")
            continue
        attempted = store.get_meta(f"{META_PREFIX}fix:{group.key}:{group.target}")
        if attempted:
            # Tried before and dev still has the old version: the fix failed or was refused.
            decisions.append((group, f"automatic fix did not land ({json.loads(attempted).get('status')})"))
            continue
        if store.agent_runs_on("fix", now) >= settings.autofixes_per_day:
            summary["limit_reached"] = True
            break
        run_id = f"dependabot-{re.sub(r'[^A-Za-z0-9_-]', '_', group.key)}-{now.strftime('%Y%m%dT%H%M%SZ')}"
        store.record_agent_run(run_id, "fix", now)
        outcome = dispatcher.deps.run_fix(settings=settings, request=fix_request(group, current), transcript_id=run_id)
        store.finish_agent_run(run_id, outcome.status, datetime.now(timezone.utc),
                               {"reason": outcome.reason, "commit": outcome.commit, "lane": "dependabot"})
        store.set_meta(f"{META_PREFIX}fix:{group.key}:{group.target}",
                       json.dumps({"status": outcome.status, "at": now.isoformat(), "run": run_id}))
        summary["results"][group.label] = outcome.status
        if outcome.status in {"deployed", "mitigation_deployed"}:
            fixed.append(group.label)
        else:
            decisions.append((group, f"automatic fix {outcome.status} ({outcome.reason})"))
    needs_you: list[str] = []
    for group, reason in decisions:
        meta_key = f"{META_PREFIX}task:{group.key}:{group.target or 'nofix'}"
        if hold:
            dispatcher.plan(f"would create a Task for {group.label}: {reason}")
            continue
        if store.get_meta(meta_key):
            continue  # already told once; the Task carries it from here
        description = (f"Open Dependabot alerts {', '.join(f'#{n}' for n in group.alerts[:12])} "
                       f"({group.severity}) for {group.ecosystem} package {group.package}: {reason}. "
                       f"Advisories: {', '.join(group.advisories[:8])}. Manifests: {', '.join(sorted(group.manifests)[:8])}. "
                       "Apply on dev in a session; it reaches production with the next release PR.")
        task_id = task_creator(f"Security: {group.package} {group.target or ''} needs a decision".replace("  ", " "), description)
        store.set_meta(meta_key, json.dumps({"task": task_id, "at": now.isoformat(), "reason": reason}))
        needs_you.append(f"{group.package} ({reason.split(' (')[0]})")
    summary["pushed"] = False
    if (fixed or needs_you) and not hold:
        text = push_text(fixed, needs_you)
        summary["pushed"] = pusher(text)
        summary["push_text"] = text
        store.set_meta(f"{META_PREFIX}last_push", now.date().isoformat())
    elif hold and (lane.fix or decisions):
        dispatcher.plan("would send one Discord notice if anything was fixed or newly needs the owner")
    return summary
