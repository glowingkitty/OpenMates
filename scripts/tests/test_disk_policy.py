"""The versioned disk policy is the single source of every cleanup number (TASK-6543).

Owner, 5 Dec 2026: deterministic auto-deletion from a written policy per machine,
project and category, a log per run and a dry-run mode.
"""

# contract-test-file: tooling

from __future__ import annotations

import copy
import json
import os
import re
import sys
import time
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "scripts"))

import disk_policy  # noqa: E402  (path set above)

GIB = 1024 ** 3


@pytest.fixture
def dev():
    return disk_policy.load("dev-host")


@pytest.fixture
def mac():
    return disk_policy.load("build-mac")


def test_both_policies_validate_with_reasons_and_never_touch(dev, mac):
    for policy in (dev, mac):
        assert re.fullmatch(r"\d{4}-\d{2}-\d{2}\.\d+", policy["version"])
        assert policy["never_touch"] and policy["triggers"]
        assert all(rule["reason"] for rule in policy["rules"])
    assert dev["thresholds"]["target_free_gib"] == 45 and mac["thresholds"]["target_free_gib"] == 40


@pytest.mark.parametrize("breakage", [
    lambda p: p.update(schema="other"),
    lambda p: p["rules"].append(copy.deepcopy(p["rules"][0])),
    lambda p: p["rules"][0].update(engine="rm-rf"),
    lambda p: p["rules"][0].pop("max_age_days"),
    lambda p: p["thresholds"].update(minimum_free_gib=50),
])
def test_a_broken_policy_is_refused(dev, breakage):
    broken = copy.deepcopy(dev)
    breakage(broken)
    with pytest.raises(disk_policy.PolicyError):
        disk_policy.validate(broken, "dev-host")


def test_dev_engines_take_their_numbers_from_the_policy(dev):
    import host_disk_budgets
    import host_disk_cleanup
    import host_disk_projects
    import host_disk_usage
    import resource_budget

    rule = lambda rule_id: disk_policy.rule(dev, rule_id)  # noqa: E731 - short local accessor
    assert host_disk_cleanup.TMP_MAX_AGE_DAYS == rule("tmp-scratch")["max_age_days"]
    assert host_disk_cleanup.RECOVERY_MAX_AGE_DAYS == rule("recovery-archives")["max_age_days"]
    assert host_disk_cleanup.RUST_IDLE_HOURS == rule("rust-idle")["max_age_hours"]
    assert host_disk_cleanup.AI_TEST_USER_MEDIA_MAX_AGE_DAYS == rule("ai-test-user-media")["max_age_days"]
    caps = host_disk_usage.caps(ROOT.parent)
    assert caps["rust"] == rule("rust-budget")["budget_gb"] * 1000 ** 3
    assert caps["worktrees"] == rule("worktree-rebuildables-budget")["budget_gb"] * 1000 ** 3
    assert caps["docker_images"] == rule("docker-images-cache")["budget_mb"] * 1000 ** 2
    assert host_disk_budgets.EMERGENCY_IDLE_SECONDS["rust"] == rule("rust-budget")["emergency_idle_seconds"]
    assert host_disk_budgets.PRESSURE_PERCENT == dev["thresholds"]["pressure_used_percent"]
    projects = rule("project-worktrees")
    assert host_disk_projects.DEFAULT_BUDGET == projects["budget_gib"] * GIB
    assert host_disk_projects.REBUILD_NAMES == frozenset(projects["rebuildable_names"])
    assert host_disk_projects.IDLE[True]["remove"] == projects["emergency_idle_hours"]["remove"] * 3600
    # resource_budget keeps its own constants (imported everywhere): they must equal the policy.
    assert resource_budget.MIN_FREE == dev["thresholds"]["minimum_free_gib"] * GIB
    assert resource_budget.CLEANUP_TARGET_FREE == dev["thresholds"]["target_free_gib"] * GIB


def test_docker_cleanup_script_matches_the_policy(dev):
    script = (ROOT / "scripts" / "docker-cleanup.sh").read_text()
    rule = disk_policy.rule(dev, "docker-images-cache")
    assert f'OPENMATES_DOCKER_BUDGET_MB:-{rule["budget_mb"]}' in script
    assert f'OPENMATES_DOCKER_AGGRESSIVE_PERCENT:-{rule["pressure_used_percent"]}' in script
    assert f'OPENMATES_DOCKER_UNUSED_IMAGE_PERCENT:-{rule["unused_image_used_percent"]}' in script
    assert f'UNUSED_IMAGE_AGE="{rule["unused_image_age"]["normal"]}"' in script
    assert f'UNUSED_IMAGE_EMERGENCY_AGE:-{rule["unused_image_age"]["emergency"]}' in script
    for age in rule["dangling_age"].values():
        assert f'IMAGE_AGE_FILTER="until={age}"' in script


def test_mac_cleanup_applies_the_policy_and_the_helper_carries_it(mac):
    import _apple_dev_cache_cleanup as cleanup
    import apple_no_delete_guard

    assert cleanup.FREE_SPACE_THRESHOLD_BYTES == mac["thresholds"]["target_free_gib"] * GIB
    assert [rule[0] for rule in cleanup.HOME_RULES] == [rule["id"] for rule in mac["rules"]]
    command = apple_no_delete_guard.release_command()
    # The embedded modules travel zlib-compressed (ssh argument limit), so unpack them first.
    import base64
    import re
    import shlex
    import zlib
    helper = shlex.split(command)[-1]
    packed = re.findall(r"b85decode\('([^']+)'\)", helper)
    unpacked = "".join(zlib.decompress(base64.b85decode(p)).decode() for p in packed)
    assert packed and mac["version"] in unpacked and "MAC_POLICY_JSON = None" not in unpacked
    unsupported = copy.deepcopy(mac)
    unsupported["rules"][0]["select"] = {"kind": "everything"}
    with pytest.raises(cleanup.CleanupRefused):
        cleanup.load_policy(json.dumps(unsupported))
    outside = copy.deepcopy(mac)
    outside["rules"][0]["root"] = "/Library/Developer"
    with pytest.raises(cleanup.CleanupRefused):
        cleanup.load_policy(json.dumps(outside))


def test_xcode_export_temp_folders_go_after_an_hour_and_never_while_xcodebuild_runs(tmp_path, monkeypatch):
    import _apple_dev_cache_cleanup as cleanup

    temp = tmp_path / "T"
    temp.mkdir()
    now = time.time()
    for name, age_minutes in (("XcodeDistPipeline.old", 90), ("XcodeDistPipeline.new", 10), ("other.old", 900)):
        (temp / name).mkdir()
        os.utime(temp / name, (now - age_minutes * 60,) * 2)
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setattr(cleanup, "process_running", lambda pattern: False)
    items, _refused = cleanup.plan(home, temp_dir=temp, now=now)
    assert [(rule, path.name) for rule, path, _ in items] == [("xcode-export-temp", "XcodeDistPipeline.old")]
    monkeypatch.setattr(cleanup, "process_running", lambda pattern: pattern == "xcodebuild")
    items, refused = cleanup.plan(home, temp_dir=temp, now=now)
    assert items == [] and refused[0][2] == "a xcodebuild process is running"


def test_every_run_is_logged_with_rule_path_and_size_in_a_stable_order(tmp_path, monkeypatch, dev):
    monkeypatch.setenv("OPENMATES_DISK_POLICY_LOG_DIR", str(tmp_path))
    rows = [{"rule": "rust-budget", "path": "/b", "bytes": 2}, {"rule": "rust-budget", "path": "/a", "bytes": 1}]
    first = disk_policy.record_run("dev-host", dev, mode="dry-run", reason="test", free_before=5, free_after=5,
                                   deleted=rows)
    second = disk_policy.record_run("dev-host", dev, mode="dry-run", reason="test", free_before=5, free_after=5,
                                    deleted=list(reversed(rows)))
    assert first["deleted"] == second["deleted"] == sorted(rows, key=lambda row: row["path"])
    lines = [json.loads(line) for line in (tmp_path / "dev-host.jsonl").read_text().splitlines()]
    assert [line["policy_version"] for line in lines] == [dev["version"]] * 2
    assert lines[0]["reclaimed_bytes"] == 3 and lines[0]["mode"] == "dry-run"


def test_a_host_report_flattens_into_rule_rows():
    report = {"deleted": [{"path": "/tmp/x", "category": "tmp", "bytes": 3}],
              "budgets": {"deleted": [{"path": "/r/target", "category": "rust", "bytes": 9}]},
              "projects": {"projects": {"sib": {"tier1": [{"path": "/p/node_modules", "bytes": 4}],
                                                "tier2": [{"path": "/p-wt", "bytes": 5, "action": "remove"}]}}}}
    rows = disk_policy.deleted_from_host_report(report)
    assert [row["rule"] for row in rows] == ["tmp", "rust-budget", "project-worktrees", "project-worktrees"]
    assert sum(row["bytes"] for row in rows) == 21


def test_a_project_policy_may_only_use_known_keys(tmp_path):
    (tmp_path / ".disk-policy.json").write_text(json.dumps({"budget_gib": 8, "never_touch": [".tools"]}))
    assert disk_policy.project_override(tmp_path)["budget_gib"] == 8
    (tmp_path / ".disk-policy.json").write_text(json.dumps({"delete_everything": True}))
    with pytest.raises(disk_policy.PolicyError):
        disk_policy.project_override(tmp_path)
    assert disk_policy.project_override(tmp_path / "none") == {}


class _Usage:
    """shutil.disk_usage stand-in; 5 blocks are root-reserved, so used + free < total."""

    def __init__(self, percent):
        self.total, self.free = 100, 100 - percent
        self.used = max(percent - 5, 0)


def test_root_cleanup_counts_reserved_blocks_like_df(tmp_path):
    # 19 Dec: used/total said 84% while df and the disk alert said 88%; the trigger skipped.
    calls = []

    def run(argv, **_):
        calls.append(argv)
        return type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})()

    assert disk_policy.start_root_cleanup(tmp_path, usage=_Usage(88), run=run).startswith("started")
    assert len(calls) == 1


def test_root_cleanup_starts_only_when_disk_is_high(tmp_path):
    calls = []

    def run(argv, **_):
        calls.append(argv)
        return type("R", (), {"returncode": 0, "stdout": "", "stderr": ""})()

    assert disk_policy.start_root_cleanup(tmp_path, usage=_Usage(80), run=run).startswith("not needed")
    assert calls == []
    assert disk_policy.start_root_cleanup(tmp_path, usage=_Usage(89), run=run).startswith("started")
    assert calls == [["sudo", "-n", "/usr/bin/systemctl", "start", "--no-block", disk_policy.ROOT_CLEANUP_UNIT]]


def test_root_cleanup_reports_missing_sudoers_rule(tmp_path):
    def run(argv, **_):
        return type("R", (), {"returncode": 1, "stdout": "", "stderr": "sudo: a password is required"})()

    assert disk_policy.start_root_cleanup(tmp_path, usage=_Usage(95), run=run) == \
        "unavailable: sudo: a password is required"


def test_root_setup_script_runs_daily_and_grants_only_the_root_unit():
    script = (ROOT / "scripts" / "host-disk-root-setup.sh").read_text()
    assert "OnCalendar=*-*-* 03:30:00 UTC" in script
    assert "NOPASSWD: /usr/bin/systemctl start --no-block openmates-host-disk-root.service" in script
    assert "visudo -cf" in script
