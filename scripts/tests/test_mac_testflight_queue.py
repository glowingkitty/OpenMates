# contract-test-file: tooling
#!/usr/bin/env python3
"""Tests for the global Mac TestFlight queue and the Mac test-verb refusal."""
from __future__ import annotations

import json
import subprocess
import sys
from importlib import import_module
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import mac_testflight_queue as q  # noqa: E402

physical = import_module("_apple_physical_device")
guard = import_module("apple_no_delete_guard")


@pytest.fixture(autouse=True)
def isolated(tmp_path, monkeypatch):
    monkeypatch.setenv("MAC_TESTFLIGHT_QUEUE_DIR", str(tmp_path))
    monkeypatch.setattr(q, "register_waiter", lambda *a, **k: None)
    apps = tmp_path / "apps.json"
    apps.write_text('{"other-app": {"repo": "/srv/other", "release": "scripts/release.sh"}}')
    monkeypatch.setenv("MAC_TESTFLIGHT_APPS", str(apps))


NOTES = "\n".join(f"line {i}" for i in range(5))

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


def test_test_verbs_refused_builds_allowed():
    for verb in ("test-ios", "test-macos", "test-watch", "verify-ios-startup"):
        with pytest.raises(q.QueueError, match="refused"):
            q.refuse_mac_test(verb)
    with pytest.raises(q.QueueError):
        q.refuse_mac_test("run", "xcodebuild -scheme X test")
    q.refuse_mac_test("build-ios")
    q.refuse_mac_test("run", "xcodebuild -scheme X build")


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
    with pytest.raises(q.QueueError, match="whats-new-file"):
        q.enqueue("openmates", "a" * 40, "dev", "c")
    with pytest.raises(q.QueueError, match="5 non-empty lines"):
        q.enqueue("openmates", "a" * 40, "dev", "c", "one\ntwo")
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
