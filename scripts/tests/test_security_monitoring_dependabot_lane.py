"""Contracts for the daily deterministic Dependabot lane (owner decision 1 Dec).

GitHub, registry ages, the fix chat, Tasks and Discord are faked; nothing leaves the process.
"""

# contract-test-file: infrastructure
from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
import sys

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import security_monitoring_fakes as fx  # noqa: E402 - tests dir added above

from security_monitoring import autofix, dispatch  # noqa: E402
from security_monitoring.state import Store  # noqa: E402

TUESDAY = datetime(2026, 12, 1, 5, 50, tzinfo=timezone.utc)
MONDAY = datetime(2026, 11, 30, 5, 50, tzinfo=timezone.utc)


def alert(number: int, name: str, severity: str, fixed: str | None, vulnerable: str, *, ecosystem: str = "npm",
          manifest: str = "pnpm-lock.yaml") -> dict:
    return {
        "number": number,
        "dependency": {"package": {"ecosystem": ecosystem, "name": name}, "manifest_path": manifest},
        "security_advisory": {"severity": severity, "ghsa_id": f"GHSA-{number:04d}-aaaa-bbbb"},
        "security_vulnerability": {"vulnerable_version_range": vulnerable,
                                   "first_patched_version": {"identifier": fixed} if fixed else None},
    }


@pytest.fixture
def cfg(tmp_path):
    settings = fx.settings(tmp_path)
    settings.project_root.mkdir(parents=True)
    (settings.project_root / "pnpm-lock.yaml").write_text(
        "packages:\n\n  cross-spawn@7.0.6:\n    resolution: {}\n\n  '@sveltejs/kit@2.70.4(svelte@5)':\n    resolution: {}\n\n"
        "  glob@13.0.1:\n    resolution: {}\n", encoding="utf-8")
    (settings.project_root / "Cargo.lock").write_text('[[package]]\nname = "zip"\nversion = "9.7.3"\n', encoding="utf-8")
    return settings


@pytest.fixture
def store(cfg):
    opened = Store.open(cfg.state_db)
    yield opened
    opened.close()


ALERTS = [
    alert(1, "cross-spawn", "critical", "7.1.0", ">= 7.0.0, < 7.1.0"),
    alert(2, "@sveltejs/kit", "high", "3.1.1", ">= 2.42.0, <= 3.1.0"),
    alert(3, "zip", "critical", "9.0.5", "<= 9.0.4", ecosystem="rust", manifest="Cargo.lock"),
    alert(4, "glob", "medium", "13.0.7", ">= 9.0.0, < 13.0.7"),
]


def run(cfg, store, world, now, *, ages_ok=True):
    tasks, pushes = [], []
    summary = dispatch.run_dependabot_lane(
        cfg, deps=world.deps(), store=store, notifier=fx.notifier(cfg, store, fx.Channels()), now=now,
        fetch=lambda url, opts: list(ALERTS),
        age_check=lambda eco, name, cur, tgt, when: (ages_ok, "ok" if ages_ok else "younger than 7 days"),
        task_creator=lambda title, description: tasks.append(title) or f"TASK-{len(tasks)}",
        pusher=lambda text: pushes.append(text) or True)
    return summary, tasks, pushes


def test_critical_same_major_bump_starts_one_guarded_fix_and_one_push(cfg, store):
    world = fx.World()
    summary, tasks, pushes = run(cfg, store, world, TUESDAY)
    assert [c["package"] for c in world.fix_calls] == ["cross-spawn"]
    request = world.fix_calls[0]
    assert request["from_version"] == "7.0.6" and request["target_version"] == "7.1.0"
    assert request["release_age_required"] is True and "package.json" in request["target_files"]
    assert summary["fixed_on_dev"] == ["zip 9.0.5"]  # dev already carries 9.7.3
    assert tasks == ["Security: @sveltejs/kit 3.1.1 needs a decision"]  # major upgrade
    assert summary["deferred_weekly"] == ["glob 13.0.7"]  # medium waits for Monday
    assert len(pushes) == 1 and "cross-spawn 7.1.0" in pushes[0] and "@sveltejs/kit" in pushes[0]


def test_second_day_is_silent_and_never_retries(cfg, store):
    world = fx.World()
    run(cfg, store, world, TUESDAY)
    summary, tasks, pushes = run(cfg, store, world, TUESDAY.replace(day=2))
    assert len(world.fix_calls) == 1  # dev still on 7.0.6 in this fake: no second fix chat
    assert tasks == ["Security: cross-spawn 7.1.0 needs a decision"]  # the earlier fix did not land
    assert len(pushes) == 1
    _, tasks, pushes = run(cfg, store, world, TUESDAY.replace(day=3))
    assert tasks == [] and pushes == []


def test_young_fix_waits_silently(cfg, store):
    world = fx.World()
    summary, tasks, pushes = run(cfg, store, world, TUESDAY, ages_ok=False)
    assert world.fix_calls == [] and summary["waiting"] == ["cross-spawn 7.1.0: younger than 7 days"]
    assert tasks == ["Security: @sveltejs/kit 3.1.1 needs a decision"]


def test_medium_and_low_run_on_monday(cfg, store):
    world = fx.World()
    run(cfg, store, world, MONDAY)
    assert sorted(c["package"] for c in world.fix_calls) == ["cross-spawn", "glob"]


def test_failed_fix_becomes_a_task(cfg, store):
    world = fx.World(fix_outcome=autofix.FixOutcome("failed", "ci_failed"))
    summary, tasks, pushes = run(cfg, store, world, TUESDAY)
    assert "Security: cross-spawn 7.1.0 needs a decision" in tasks
    assert len(pushes) == 1 and "Security fixes deployed" not in pushes[0]


def test_dry_run_changes_nothing(cfg, store, tmp_path):
    from dataclasses import replace
    world = fx.World()
    summary, tasks, pushes = run(replace(cfg, dry_run=True), store, world, TUESDAY)
    assert world.fix_calls == [] and tasks == [] and pushes == []
    assert any("would start a guarded fix chat" in line for line in summary["planned"])


def test_fix_chat_environment_has_the_user_bus_under_cron_and_no_webhooks(monkeypatch):
    monkeypatch.delenv("XDG_RUNTIME_DIR", raising=False)
    monkeypatch.delenv("DBUS_SESSION_BUS_ADDRESS", raising=False)
    monkeypatch.setenv("DISCORD_WEBHOOK_URL", "https://example.org/hook")
    monkeypatch.setattr(autofix.os, "getuid", lambda: 4242)
    monkeypatch.setattr(autofix.Path, "is_dir", lambda self: str(self) == "/run/user/4242")
    env = autofix._fix_environment()
    assert env["XDG_RUNTIME_DIR"] == "/run/user/4242"
    assert env["DBUS_SESSION_BUS_ADDRESS"] == "unix:path=/run/user/4242/bus"
    assert "DISCORD_WEBHOOK_URL" not in env
