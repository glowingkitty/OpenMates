# contract-test-file: tooling
#!/usr/bin/env python3
"""Tests for the global Mac TestFlight queue and the Mac test-verb refusal."""
from __future__ import annotations

import json
import subprocess
import sys
import time
from importlib import import_module
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import mac_testflight_queue as q  # noqa: E402

physical = import_module("_apple_physical_device")
guard = import_module("apple_no_delete_guard")
REAL_BUILD_DATA_STATUS = q.build_data_status


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("MAC_TESTFLIGHT_QUEUE_DIR", str(tmp_path))
    monkeypatch.setattr(q, "register_waiter", lambda *a, **k: None)
    # The real-app-start check of the orchestration service says yes unless a test says otherwise.
    monkeypatch.setattr(q, "DEVHOST", "/bin/true")
    apps = tmp_path / "apps.json"
    apps.write_text('{"other-app": {"repo": "/srv/other", "release": "scripts/release.sh"}}')
    monkeypatch.setenv("MAC_TESTFLIGHT_APPS", str(apps))
    # Never ask a real Mac: the SSD preflight sees a mounted data volume unless a test says otherwise.
    monkeypatch.setattr(q, "build_data_status", lambda *a: {"ssd_mounted": True, "internal_free": 50 * 1024 ** 3,
                                                           "guard_loaded": True, "guard": {"checked_at": 2 ** 40}})


NOTES = "\n".join(f"line {i}" for i in range(2))

def add(app, sha, chat="c"):
    return q.enqueue(app, sha, "dev", chat, NOTES if app == "openmates" else "")


def test_newest_commit_of_same_app_wins_and_older_are_superseded():
    add("openmates", "a" * 40, "c1")
    b = add("openmates", "b" * 40, "c2")
    told = []
    chosen = q.pick_next(lambda chat, key, msg: told.append((chat, msg)))
    assert chosen["id"] == b["id"]
    assert [e["status"] for e in q._load()] == ["superseded", "running"]
    assert told[0][0] == "c1" and "bbbbbbbbbb" in told[0][1]


def test_one_at_a_time_across_apps():
    add("openmates", "a" * 40)
    add("other-app", "b" * 40)
    first = q.pick_next(lambda *a: None)
    assert q.pick_next(lambda *a: None) is None
    q.finish(first["id"], 0, lambda *a: None)
    assert q.pick_next(lambda *a: None)["app"] == "other-app"


def test_external_upload_intent_survives_requeue_and_is_not_superseded_by_internal():
    internal = add("openmates", "b" * 40, "internal")
    external = q.enqueue("openmates", "a" * 40, "dev", "external", NOTES, external_capable=True)
    assert external["position"] == 1
    assert q.pick_next()["id"] == external["id"]
    entries = q._load()
    release = next(entry for entry in entries if entry["id"] == external["id"])
    retry = q._requeue(entries, release, lambda *a: None, "SSD reconnected")
    q._save(entries)

    calls = []

    def runner(argv, _env, _output):
        calls.append(argv)
        return 0

    assert q.work(runner, lambda *a: None) == 2
    assert [entry["id"] for entry in q._load() if entry["status"] == "done"] == [internal["id"], retry["id"]]
    assert "--external-capable" in calls[0]
    assert "--external-capable" not in calls[1]


def test_work_runs_clean_step_before_build_and_stops_on_failure():
    add("openmates", "a" * 40)
    calls = []

    def runner(argv, env, out):
        calls.append(argv)
        assert env[q.WORKER_ENV] == "1"
        return 0

    assert q.work(runner, lambda *a: None) == 1
    assert len(calls) == 1 and "sync-repo" not in calls[0]
    assert "deploy-latest-testflight" in calls[0] and calls[0][calls[0].index("--commit") + 1] == "a" * 40
    notes = Path(calls[0][calls[0].index("--whats-new-file") + 1])
    assert notes.read_text().strip() == NOTES
    add("openmates", "c" * 40)
    q.work(lambda a, e, o: 3, lambda *a: None)
    assert q._load()[-1]["status"] == "failed"


def test_simulator_jobs_refused_releases_and_device_jobs_allowed():
    for verb in ("test-ios", "test-macos", "test-watch", "verify-ios-startup", "build-ios", "build-macos", "simctl"):
        with pytest.raises(q.QueueError, match="refused"):
            q.refuse_mac_test(verb)
    with pytest.raises(q.QueueError):
        q.refuse_mac_test("run", "xcodebuild -scheme X test")
    with pytest.raises(q.QueueError, match="apple_ci_queue"):
        q.refuse_mac_test("run", "xcrun simctl boot 123")
    with pytest.raises(q.QueueError, match="apple_ci_queue"):
        q.refuse_mac_test("run", "xcodebuild -destination 'platform=iOS Simulator' build")
    q.refuse_mac_test("deploy-latest-testflight")
    q.refuse_mac_test("physical-device-op")


def test_physical_operations_share_fifo_with_upload_and_cannot_be_impersonated(monkeypatch):
    status = q.enqueue_device("a" * 40, "owner-chat", "status", "ipad")
    upload = add("openmates", "b" * 40)
    install = q.enqueue_device("a" * 40, "owner-chat", "install", "ipad")
    monkeypatch.setattr(guard, "require_unlatched", lambda: None)
    with pytest.raises(guard.UnsupportedRemoteOperation):
        guard.require_safe_operation("physical-device-op")
    assert q.pick_next()["id"] == status["id"]
    monkeypatch.setenv(q.WORKER_ENV, "1")
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "owner-chat")
    guard.require_safe_operation("physical-device-op")
    q.require_physical_entry(status["id"], "status", "ipad", "a" * 40, "")
    with pytest.raises(q.QueueError, match="No matching"):
        q.require_physical_entry(status["id"], "install", "ipad", "a" * 40, "")
    assert q.pick_next() is None
    q.finish(status["id"], 0, lambda *args: None)
    assert q.pick_next()["id"] == upload["id"]
    q.finish(upload["id"], 0, lambda *args: None)
    assert q.pick_next()["id"] == install["id"]


def test_physical_request_rejects_simulators_and_remote_shell_selectors():
    with pytest.raises(ValueError, match="target family"):
        q.enqueue_device("a" * 40, "c", "test", "simulator", "OpenMatesUITests/Foo/testBar")
    with pytest.raises(ValueError, match="exact OpenMates XCTest"):
        q.enqueue_device("a" * 40, "c", "test", "ipad", "OpenMatesUITests/Foo/testBar; echo no")
    assert not q._load()
    wireless = {"connectionProperties": {"transportType": "localNetwork"},
                "hardwareProperties": {"productType": "iPad16,3"}}
    wired = {"connectionProperties": {"transportType": "wired"},
             "hardwareProperties": {"productType": "iPad16,3"}}
    with pytest.raises(ValueError, match="found 0"):
        physical.wired_device([wireless], "ipad")
    with pytest.raises(ValueError, match="found 2"):
        physical.wired_device([wired, wired], "ipad")
    assert physical.wired_device([wireless, wired], "ipad") == wired


def test_physical_diagnostic_export_excludes_unrelated_files(tmp_path, capsys):
    (tmp_path / "OpenMates-2026.ips.ca.synced").write_text("OpenMates watchdog")
    (tmp_path / "UIKit-hang.ips").write_text('{"bundleID":"org.openmates.app"}')
    (tmp_path / "UIKit-unrelated.ips").write_text('{"bundleID":"org.openmates.app.other"}')
    (tmp_path / "UIKit-runloop-OpenMates-2026.ips").write_text("Extended Launch Runloop Hang")
    (tmp_path / "hang-2026.ips").write_text("Command:          OpenMates\nEvent: hang")
    (tmp_path / "OpenMates-linked.ips").symlink_to(tmp_path / "UIKit-unrelated.ips")
    physical.export_app_diagnostics(tmp_path, airdrop=True)
    lines = capsys.readouterr().out.splitlines()
    assert len(lines) == 5
    assert any("OpenMates-2026.ips.ca.synced" in line for line in lines)
    assert any("UIKit-hang.ips" in line for line in lines)
    assert any("UIKit-runloop-OpenMates-2026.ips" in line for line in lines)
    assert any("hang-2026.ips" in line for line in lines)
    assert lines[-1] == '{"app_diagnostics_found": 4}'


def test_cable_diagnostic_pull_keeps_large_hang_reports_and_lists_inventory(tmp_path, capsys):
    (tmp_path / "Retired").mkdir()
    (tmp_path / "Retired" / "OpenMates-2026-12-05-104400.ips").write_bytes(b"OpenMates hang" + b"x" * (5 * 1024 * 1024))
    (tmp_path / "ExcUserFault_OpenMates-2026.ips").write_text("fault")
    (tmp_path / "OtherApp-2026.ips").write_text('{"bundleID":"com.example.other"}')
    (tmp_path / "Analytics-2026.ips.ca.synced").write_text("not an app report")
    physical.export_app_diagnostics(tmp_path)
    lines = capsys.readouterr().out.splitlines()
    exported = [json.loads(line)["app_diagnostic_name"] for line in lines if line.startswith('{"app_diagnostic_name"')]
    assert sorted(exported) == ["ExcUserFault_OpenMates-2026.ips", "OpenMates-2026-12-05-104400.ips"]
    evidence = json.loads(lines[-1])
    assert evidence["app_diagnostics_found"] == 2
    assert evidence["device_diagnostics_copied"] == 4
    assert {item["name"] for item in evidence["device_diagnostics_inventory"]} == {
        "OpenMates-2026-12-05-104400.ips", "ExcUserFault_OpenMates-2026.ips",
        "OtherApp-2026.ips", "Analytics-2026.ips.ca.synced",
    }


def test_symbolicate_accepts_only_a_uuid_and_offsets():
    base = {"repo": "/r", "commit": "a" * 40, "action": "symbolicate", "device": "ipad", "job": "1234abcd"}
    uuid = "F9086DD7-B1E2-382E-AEBB-6116EBE26CEE"
    assert physical.validate_request({**base, "selector": f"{uuid}:39814160,14027748"})
    for bad in ("", uuid, f"{uuid}:12;rm", f"{uuid.lower()}:1", f"{uuid}:" + ",".join(["1"] * 81)):
        with pytest.raises(ValueError):
            physical.validate_request({**base, "selector": bad})


def test_symbolicate_resolves_offsets_only_against_the_matching_build(tmp_path, monkeypatch, capsys):
    other, match = tmp_path / "other.dylib", tmp_path / "OpenMates.debug.dylib"
    other.write_text("x")
    match.write_text("x")
    calls = []

    def fake_run(argv, **_):
        calls.append(argv[1])
        if argv[1] == "dwarfdump":
            uuid = "F9086DD7-B1E2-382E-AEBB-6116EBE26CEE" if argv[-1] == str(match) else "00000000-0000-0000-0000-000000000000"
            return subprocess.CompletedProcess(argv, 0, stdout=f"UUID: {uuid} (arm64) {argv[-1]}\n")
        if argv[1] == "otool":
            return subprocess.CompletedProcess(argv, 0, stdout="segname __TEXT\n   vmaddr 0x0000000000000000\n")
        assert argv[1] == "atos" and argv[-2:] == ["0x25f8410", "0xd60be4"]
        return subprocess.CompletedProcess(argv, 0, stdout="OfflineStore.persistChats(_:)\nChatListRow.body.getter\n")

    monkeypatch.setattr(physical, "symbol_candidates", lambda *_: [other, match])
    monkeypatch.setattr(physical.subprocess, "run", fake_run)
    physical.symbolicate(tmp_path, tmp_path, "F9086DD7-B1E2-382E-AEBB-6116EBE26CEE:39814160,14027748")
    lines = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert lines[0] == {"symbol_offset": 39814160, "symbol": "OfflineStore.persistChats(_:)"}
    assert lines[1]["symbol"] == "ChatListRow.body.getter"
    assert lines[-1]["symbolicated"] == 2
    assert calls == ["dwarfdump", "dwarfdump", "otool", "atos"]


def test_physical_profile_attaches_only_to_openmates_on_the_wired_device(tmp_path, monkeypatch):
    device = {
        "identifier": "0123456789abcdef",
        "connectionProperties": {"transportType": "wired", "pairingState": "paired"},
        "hardwareProperties": {"productType": "iPad16,3", "udid": "fedcba9876543210"},
        "deviceProperties": {"developerModeStatus": "enabled"},
    }

    def discover(argv, *_):
        assert argv[1:4] == ["devicectl", "list", "devices"]
        Path(argv[-1]).write_text(json.dumps({"result": {"devices": [device]}}))
        return subprocess.CompletedProcess(argv, 0)

    operations = []
    monkeypatch.setattr(physical, "command", discover)
    monkeypatch.setattr(physical, "run_checked", lambda argv, *_: operations.append(argv))
    physical.run(tmp_path, {"device": "ipad", "action": "profile", "job": "12345678"})
    assert operations[0][1:-1] == [
        "xctrace", "record", "--device", device["hardwareProperties"]["udid"],
        "--template", "Time Profiler", "--attach", "OpenMates", "--time-limit", "30s", "--output",
    ]
    assert Path(operations[0][-1]).parent == tmp_path / "build" / "physical-device" / "12345678"
    assert operations[1][1:-1] == ["xctrace", "export", "--input", operations[0][-1], "--toc", "--output"]


def test_physical_build_report_requires_a_completed_build_from_the_same_chat():
    install = q.enqueue_device("a" * 40, "owner-chat", "install", "ipad")
    with pytest.raises(q.QueueError, match="completed build"):
        q.enqueue_device("a" * 40, "owner-chat", "build-report", "ipad", install["id"])
    assert q.pick_next()["id"] == install["id"]
    q.finish(install["id"], 65, lambda *args: None)
    with pytest.raises(q.QueueError, match="completed build"):
        q.enqueue_device("a" * 40, "other-chat", "build-report", "ipad", install["id"])
    report = q.enqueue_device("a" * 40, "owner-chat", "build-report", "ipad", install["id"])
    assert q.pick_next()["id"] == report["id"]


def test_physical_signing_accepts_only_the_mac_signing_key_locations(tmp_path, monkeypatch):
    monkeypatch.setattr(physical.Path, "home", lambda: tmp_path)
    values = {"api_key_path": str(tmp_path / ".appstoreconnect/private_keys/AuthKey_fixture.p8"),
              "api_key_id": "KEY123", "api_issuer_id": "ISSUER123"}
    assert physical.signing_flags(values) == [
        "-authenticationKeyPath", values["api_key_path"], "-authenticationKeyID", "KEY123",
        "-authenticationKeyIssuerID", "ISSUER123",
    ]
    with pytest.raises(ValueError, match="configured Mac key directory"):
        physical.signing_flags({**values, "api_key_path": str(tmp_path / "Documents/another-key.p8")})


def test_upload_verbs_only_from_worker(monkeypatch):
    with pytest.raises(q.QueueError, match="queue"):
        q.require_queue_worker("deploy-latest-testflight")
    monkeypatch.setenv(q.WORKER_ENV, "1")
    q.require_queue_worker("deploy-latest-testflight")


# contract-test: tooling
def test_other_apps_come_from_operator_config_and_ship_the_exact_commit(tmp_path, monkeypatch):
    [argv] = q.build_steps("other-app", "c" * 40, "main")
    assert argv[:2] == ["bash", "-c"] and argv[4:] == ["/srv/other", "c" * 40, str(tmp_path / f"other-app-{'c' * 12}"),
                                                    "scripts/release.sh"]
    assert "worktree add --detach" in argv[2] and "trap" in argv[2]
    with pytest.raises(q.QueueError, match="unknown app"):
        q.build_steps("nope", "c" * 40, "main")
    (tmp_path / "apps.json").write_text('{"bad": {"repo": "/x", "release": "../evil.sh"}}')
    with pytest.raises(q.QueueError, match="relative release script"):
        q.other_apps()


# contract-test: tooling
def test_openmates_requests_need_what_to_test_text():
    entry = q.enqueue("openmates", "a" * 40, "dev", "c")  # generated: header + empty text
    assert "Small fixes and improvements" in Path(entry["whats_new_file"]).read_text()
    q._save([])
    with pytest.raises(q.QueueError, match="2 non-empty lines"):
        q.enqueue("openmates", "a" * 40, "dev", "c", "one")
    assert q._load() == []


def test_run_entry_env_binds_the_entry_chat_not_the_worker_spawner(monkeypatch):
    monkeypatch.setenv("CODEX_THREAD_ID", "spawner-codex")
    monkeypatch.setenv("CLAUDE_CODE_SESSION_ID", "spawner-chat")
    entry = add("openmates", "a" * 40, "chat-b")
    seen = []
    q.run_entry(entry, lambda argv, env, out: seen.append(env) or 0)
    env = seen[0]
    assert env[q.WORKER_ENV] == "1"
    assert env["CLAUDE_SESSION_ID"] == env["CLAUDE_CODE_SESSION_ID"] == "chat-b"
    assert "CODEX_THREAD_ID" not in env and "CODEX_SESSION_ID" not in env


# --- Disk maintenance (owner, 5 Dec 2026, TASK-6543) -------------------------------------------

def _log(entry_id, text):
    (q.state_dir() / f"{entry_id}.log").write_text(text)


def _summary(status, free_after):
    return json.dumps({"status": status, "mode": "maintenance", "free_before": 5 * 1024 ** 3,
                       "free_after": free_after, "target": 40 * 1024 ** 3,
                       "usage": {"derived-data": 30 * 1024 ** 3, "home_top": {"Movies": 90 * 1024 ** 3}}},
                      sort_keys=True)


def test_maintenance_is_deduplicated_and_runs_before_waiting_builds():
    build = add("openmates", "a" * 40)
    first = q.enqueue_maintenance("scheduled")
    assert q.enqueue_maintenance("again")["id"] == first["id"]
    assert q.pick_next(lambda *a: None)["id"] == first["id"]
    assert build["status"] == "waiting"


def test_maintenance_runs_every_project_cleanup_even_when_one_fails(tmp_path, monkeypatch):
    apps = tmp_path / "apps.json"
    apps.write_text('{"other-app": {"repo": "/srv/other", "release": "r.sh", "maintenance": "m.sh"}}')
    monkeypatch.setenv("MAC_TESTFLIGHT_APPS", str(apps))
    entry = q.enqueue_maintenance()
    seen = []
    code = q.run_entry(entry, lambda argv, env, out: seen.append(argv) or (1 if "m.sh" in argv[0] else 0))
    assert [seen[0][2], seen[1][0]] == ["mac-maintenance", "/srv/other/m.sh"]
    assert seen[0][-2:] == ["--target-gib", "40"] and seen[1][1:] == ["--target-gb", "40"]
    assert code == 1


def test_scheduled_maintenance_carries_its_own_guard_identity(tmp_path, monkeypatch):
    """5 Dec 2026: a chat-less maintenance had no task identity, so the no-delete guard refused it."""
    monkeypatch.setenv("MAC_TESTFLIGHT_APPS", str(tmp_path / "none.json"))
    monkeypatch.setenv("CLAUDE_SESSION_ID", "spawning-chat")
    entry = q.enqueue_maintenance()
    envs = []
    q.run_entry(entry, lambda argv, env, out: envs.append(env) or 0)
    assert {env["CLAUDE_SESSION_ID"] for env in envs} == {q.MAINTENANCE_IDENTITY}
    assert all(env["CLAUDE_CODE_SESSION_ID"] == q.MAINTENANCE_IDENTITY for env in envs)


def test_build_stopped_for_disk_space_is_requeued_after_maintenance():
    build = add("openmates", "a" * 40, "chat-1")
    assert q.pick_next(lambda *a: None)["id"] == build["id"]
    _log(build["id"], "error: unable to open output file: 'No space left on device'\n")
    told, alerts = [], []
    q.finish(build["id"], 65, lambda chat, key, msg: told.append((chat, msg)), alerts.append)
    entries = {e["id"]: e for e in q._load()}
    assert entries[build["id"]]["status"] == "disk_blocked"
    maintenance = q.pick_next(lambda *a: None)
    assert maintenance["app"] == q.MAINTENANCE_APP
    assert "do not ask anyone to free space" in told[-1][1]
    _log(maintenance["id"], "noise\n" + _summary("ok", 45 * 1024 ** 3) + "\n")
    q.finish(maintenance["id"], 0, lambda chat, key, msg: told.append((chat, msg)), alerts.append)
    retry = [e for e in q._load() if e.get("requeue_of") == build["id"]]
    assert len(retry) == 1 and retry[0]["status"] == "waiting" and retry[0]["commit"] == "a" * 40
    assert retry[0]["whats_new_file"] == build["whats_new_file"]
    assert told[-1][0] == "chat-1" and "continue where you stopped" in told[-1][1]
    assert alerts == []


def test_ordinary_build_failure_is_not_requeued():
    build = add("openmates", "a" * 40)
    q.pick_next(lambda *a: None)
    _log(build["id"], "error: signing certificate expired\n")
    q.finish(build["id"], 65, lambda *a: None, lambda text: True)
    assert {e["status"] for e in q._load()} == {"failed"}


def test_disk_requeues_are_bounded():
    build = add("openmates", "a" * 40)
    q.pick_next(lambda *a: None)
    entries = q._load()
    entries[0]["disk_requeues"] = q.MAX_DISK_REQUEUES
    q._save(entries)
    _log(build["id"], "No space left on device\n")
    q.finish(build["id"], 65, lambda *a: None, lambda text: True)
    assert [e["status"] for e in q._load()] == ["failed"]


def test_missed_target_alerts_once_with_the_largest_users_and_still_requeues():
    build = add("openmates", "a" * 40)
    q.pick_next(lambda *a: None)
    _log(build["id"], "FAILED: only 9 GiB free after automatic cleanup, need 10 GiB.\n")
    alerts = []
    q.finish(build["id"], 1, lambda *a: None, alerts.append)
    for _ in range(2):
        maintenance = q.pick_next(lambda *a: None) or q.enqueue_maintenance() and q.pick_next(lambda *a: None)
        _log(maintenance["id"], _summary("below_target", 22 * 1024 ** 3) + "\n")
        q.finish(maintenance["id"], 0, lambda *a: None, lambda text: alerts.append(text) or True)
    assert len(alerts) == 1
    assert "22 GiB free of the 40 GiB target" in alerts[0] and "~/Movies 90 GiB" in alerts[0]
    assert any(e.get("requeue_of") == build["id"] for e in q._load())


def test_below_minimum_does_not_requeue():
    build = add("openmates", "a" * 40)
    q.pick_next(lambda *a: None)
    _log(build["id"], "No space left on device\n")
    q.finish(build["id"], 1, lambda *a: None, lambda text: True)
    maintenance = q.pick_next(lambda *a: None)
    _log(maintenance["id"], _summary("below_minimum", 3 * 1024 ** 3) + "\n")
    q.finish(maintenance["id"], 3, lambda *a: None, lambda text: True)
    assert not any(e.get("requeue_of") for e in q._load())
    assert [e["status"] for e in q._load() if e["id"] == build["id"]] == ["disk_blocked"]


def test_maintenance_admitted_only_for_the_queue_worker(monkeypatch):
    monkeypatch.setattr(guard, "require_unlatched", lambda: None)
    monkeypatch.delenv(q.WORKER_ENV, raising=False)
    with pytest.raises(guard.UnsupportedRemoteOperation):
        guard.require_safe_operation("mac-maintenance")
    monkeypatch.setenv(q.WORKER_ENV, "1")
    guard.require_safe_operation("mac-maintenance")


def test_a_worker_that_died_does_not_block_the_queue_forever():
    """5 Dec 2026: maintenance a55e2113 stayed running without a worker and held every build."""
    add("openmates", "b" * 40)  # a build waiting behind the maintenance
    maintenance = q.enqueue_maintenance("scheduled")
    assert q.pick_next(lambda *a: None)["id"] == maintenance["id"]  # then the worker dies
    assert q.pick_next(lambda *a: None) is None  # everything waits behind the orphan
    told = []
    assert q.recover_orphans(lambda *a: told.append(a)) == [maintenance["id"]]
    assert told == []  # a maintenance is simply requeued
    assert q.pick_next(lambda *a: None)["id"] == maintenance["id"]


def test_an_interrupted_build_fails_and_its_chat_is_told_instead_of_a_silent_rerun():
    build = add("openmates", "c" * 40, "chat-x")
    assert q.pick_next(lambda *a: None)["id"] == build["id"]
    told = []
    q.recover_orphans(lambda *a: told.append(a))
    assert {e["id"]: e["status"] for e in q._load()}[build["id"]] == "failed"
    assert told[0][0] == "chat-x" and "interrupted" in told[0][2]


def test_the_queue_runs_the_canonical_checkouts_scripts_from_any_worktree(tmp_path):
    """6 Dec 2026: a worker started in an old agent worktree ran that worktree's stale Mac cleanup."""
    import subprocess as sp

    canonical = tmp_path / "repo"
    (canonical / "scripts").mkdir(parents=True)
    for name in ("mac_testflight_queue.py", "apple_remote.py"):
        (canonical / "scripts" / name).write_text("")
    sp.run(["git", "init", "-q", str(canonical)], check=True)
    sp.run(["git", "-C", str(canonical), "add", "scripts"], check=True)
    sp.run(["git", "-C", str(canonical), "-c", "user.email=t@example.org", "-c", "user.name=t",
            "commit", "-qm", "base"], check=True)
    worktree = tmp_path / "worktree"
    sp.run(["git", "-C", str(canonical), "worktree", "add", "-q", str(worktree)], check=True)
    import importlib.util
    spec = importlib.util.spec_from_file_location("queue_copy", worktree / "scripts" / "mac_testflight_queue.py")
    worktree_copy = Path(spec.origin)
    worktree_copy.write_text(Path(q.__file__).read_text())
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    assert module.SCRIPTS == (canonical / "scripts").resolve()


# --- TASK-8594: builds fail fast without the Xcode data SSD and restart when it is back ---

def _missing(*_args):
    return {"ssd_mounted": False, "internal_free": 9 * 1024 ** 3, "guard_loaded": True, "guard": {}}


def test_build_stops_before_it_starts_without_the_ssd_and_asks_once(monkeypatch):
    monkeypatch.setattr(q, "build_data_status", _missing)
    sent = []
    monkeypatch.setattr(q, "alert_owner", lambda text: sent.append(text) or True)
    ran = []
    add("other-app", "a" * 40)
    entry = q.pick_next(lambda *a: None)
    code = q.run_entry(entry, runner=lambda argv, env, out: ran.append(argv) or 0)
    assert code == q.SSD_MISSING_EXIT and ran == []
    assert "not mounted" in (q.state_dir() / f"{entry['id']}.log").read_text()
    q.finish(entry["id"], code, lambda *a: None)
    assert [e["status"] for e in q._load()] == ["ssd_blocked"]
    q.preflight({"app": "other-app"}, q.state_dir() / "x.log")  # a second stop in the same spell
    assert len(sent) == 1 and sent[0].startswith("❓") and "Photos & More" in sent[0]


def test_ssd_check_requeues_held_builds_when_the_ssd_is_back(monkeypatch):
    monkeypatch.setattr(q, "start_worker_detached", lambda: None)
    add("other-app", "b" * 40)
    entry = q.pick_next(lambda *a: None)
    q.finish(entry["id"], q.SSD_MISSING_EXIT, lambda *a: None)
    (q.state_dir() / q.SSD_ALERT_STATE).write_text('{"kind": "ssd_missing"}')
    report = q.ssd_check(alert=lambda text: True, notify=lambda *a: None)
    statuses = {e["id"]: e["status"] for e in q._load()}
    assert statuses[entry["id"]] == "requeued" and statuses[report["requeued"][0]] == "waiting"
    assert not (q.state_dir() / q.SSD_ALERT_STATE).exists()


def test_ssd_check_alerts_on_low_internal_space_and_queues_maintenance_for_a_stale_guard(monkeypatch):
    monkeypatch.setattr(q, "start_worker_detached", lambda: None)
    status = {"ssd_mounted": True, "internal_free": 8 * 1024 ** 3, "guard_loaded": False,
              "guard": {"alert_free_bytes": 20 * 1024 ** 3, "internal": ["/Users/x/git/App/apple/build"]}}
    sent = []
    report = q.ssd_check(reader=lambda *a: status, alert=lambda text: sent.append(text) or True)
    assert report["alert_kind"] == "low_free_space" and "8 GiB free" in sent[0] and "App/apple/build" in sent[0]
    assert report["maintenance"] and [e["app"] for e in q._load()] == [q.MAINTENANCE_APP]


def test_ssd_check_hands_moves_the_mac_guard_could_not_make_to_one_maintenance(monkeypatch):
    monkeypatch.setattr(q, "start_worker_detached", lambda: None)
    blocked = {"ssd_mounted": True, "internal_free": 30 * 1024 ** 3, "guard_loaded": True,
               "guard": {"checked_at": time.time(), "errors": ["/Users/x/git/App/apple/build: PermissionError"],
                         "skipped": {"/Users/x/git/App/apple/build": "PermissionError: Operation not permitted"}}}
    first = q.ssd_check(reader=lambda *a: blocked, alert=lambda text: True)
    again = q.ssd_check(reader=lambda *a: blocked, alert=lambda text: True)
    assert first["maintenance"] and "maintenance" not in again  # one pass already waits
    assert [e["app"] for e in q._load()] == [q.MAINTENANCE_APP]
    settling = {**blocked, "guard": {"checked_at": time.time(), "errors": [],
                                     "skipped": {"/Users/x/git/App/apple/build": "changed in the last minutes"}}}
    entries = q._load()
    entries[0].update(status="done", finished_at=time.time() - 3600)
    q._save(entries)
    assert "maintenance" not in q.ssd_check(reader=lambda *a: settling, alert=lambda text: True)
    building = {**blocked, "guard": {"checked_at": time.time(), "errors": [],
                                     "skipped": {"all": "a build holds the Xcode lock"}}}
    assert "maintenance" not in q.ssd_check(reader=lambda *a: building, alert=lambda text: True)


def test_simulated_unmount_checks_an_unknown_uuid_and_never_alerts(monkeypatch):
    seen = []
    report = q.ssd_check(reader=lambda *a: seen.append(a) or _missing(), alert=lambda text: 1 / 0, simulate=True)
    assert seen == [(q.SIMULATED_MISSING_UUID,)]
    assert report["alert_kind"] == "ssd_missing" and report["would_stop_builds_with_exit"] == q.SSD_MISSING_EXIT
    assert q._load() == []


def test_build_data_status_command_is_admitted_and_read_only(monkeypatch, tmp_path):
    monkeypatch.setattr(guard, "STATE_PATH", tmp_path / "stops.sqlite3")
    monkeypatch.setenv("CLAUDE_SESSION_ID", "queue-test")
    command = guard.build_data_status_command()
    assert "(deny file-write*)" in command
    guard.require_safe_command(command)



def test_timer_status_check_uses_its_own_identity_without_a_chat(monkeypatch):
    for key in ("CLAUDE_SESSION_ID", "CLAUDE_CODE_SESSION_ID", "CODEX_THREAD_ID", "CODEX_SESSION_ID"):
        monkeypatch.delenv(key, raising=False)
    seen = {}

    def fake_run(argv, **kwargs):
        seen.update(argv=argv, env=kwargs["env"])
        return subprocess.CompletedProcess(argv, 0, 'remote noise\n{"ssd_mounted": true}\n', "")

    monkeypatch.setattr(q.subprocess, "run", fake_run)
    assert REAL_BUILD_DATA_STATUS("UUID-X") == {"ssd_mounted": True}
    assert seen["env"]["CLAUDE_SESSION_ID"] == q.SSD_WATCH_IDENTITY
    assert seen["argv"][-3:] == ["build-data-status", "--volume-uuid", "UUID-X"]


def test_no_testflight_build_without_the_real_app_start_on_that_commit(monkeypatch, tmp_path):
    monkeypatch.setattr(q, "DEVHOST", "/bin/false")
    with pytest.raises(q.QueueError, match="real app start"):
        q.enqueue("openmates", "a" * 40, "dev", "c", NOTES)
    assert q._load() == []
    monkeypatch.setattr(q, "DEVHOST", str(tmp_path / "missing"))
    with pytest.raises(q.QueueError, match="could not run"):
        q.enqueue("openmates", "a" * 40, "dev", "c", NOTES)
    assert q.enqueue("other-app", "a" * 40, "dev", "c")["status"] == "waiting"  # the rule is for the OpenMates app


def test_the_worker_asks_again_and_builds_nothing_when_the_app_start_check_refuses(monkeypatch):
    """An entry queued before the rule, or written into the queue file, must not build either."""
    steps = []

    def refuse(app, commit):
        raise q.QueueError("the real app was never started on this commit")

    monkeypatch.setattr(q, "require_real_app_start", refuse)
    entry = {"id": "ab12cd34", "app": "openmates", "commit": "a" * 40, "chat": "chat", "branch": "dev"}
    code = q.run_entry(entry, runner=lambda *args, **kwargs: steps.append(args) or 0)
    assert code == q.REFUSED_BY_APP_START and steps == []
    assert "not built" in (q.state_dir() / "ab12cd34.log").read_text()
