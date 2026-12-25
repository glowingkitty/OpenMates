# contract-test-file: tooling
"""Unit tests for scripts/ci_e2b_runner.py with fakes (no network, no E2B, no GitHub)."""

from __future__ import annotations

import argparse
from contextlib import nullcontext
import json
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import ci_e2b_runner as runner  # noqa: E402

SECRET = "SECRET-JIT-CONFIG"


class FakeSlot:
    def __init__(self):
        self.released = False

    def release(self):
        self.released = True


class FakeSandbox:
    sandbox_id = "sbx-1"

    def __init__(self, probes):
        self.probes = list(probes)
        self.ran = []
        self.killed = False
        self.files = SimpleNamespace(write=lambda *_a, **_k: None)
        self.commands = SimpleNamespace(run=self._run)

    def _run(self, cmd, **_kw):
        self.ran.append(cmd)
        if cmd == runner.PROBE:
            probe = self.probes.pop(0) if self.probes else "run noworker 100"
            if isinstance(probe, Exception):
                raise probe
            return SimpleNamespace(stdout=probe)
        return SimpleNamespace(stdout="")

    def kill(self):
        self.killed = True


@pytest.fixture
def env(tmp_path, monkeypatch):
    monkeypatch.setattr(runner, "state_root", lambda: tmp_path)
    calls = {"deleted": [], "spend": [], "slot": FakeSlot()}
    monkeypatch.setattr(runner, "delete_runner", lambda repo, rid: calls["deleted"].append(rid))
    monkeypatch.setattr(runner.e2b_dev_capacity, "try_acquire", lambda *_a, **_k: calls["slot"])
    monkeypatch.setattr(runner.e2b_dev_capacity, "budget_exhausted", lambda *_a, **_k: None)
    monkeypatch.setattr(runner.e2b_dev_capacity, "record_spend",
                        lambda s, c, m: calls["spend"].append(s) or 0.5)
    return calls


def launch_args(tmp_path, **over):
    cfg = tmp_path / "x.cfg"
    cfg.write_text(SECRET)
    base = dict(repo="o/r", label="openmates-e2b-t", runner_id=7, timeout_minutes=5,
                config_file=str(cfg), no_job_seconds=30)
    base.update(over)
    return argparse.Namespace(**base)


def test_a_machine_gets_swap_before_its_job_and_runs_without_it_when_refused(env, tmp_path, capsys):
    """25 Dec 2026: browser runs at 7.7 of 8 GB lost their machine."""
    sandbox = FakeSandbox(["exit worker 100"])  # answers nothing, so swap counts as refused
    clock = Clock()
    result = runner.run_launch(launch_args(tmp_path), create_sandbox=lambda *_a: sandbox,
                           now=clock.now, sleep=clock.sleep)
    assert result == 0
    assert sandbox.ran.index(runner.SWAP_ON) < sandbox.ran.index(runner.runner_script())
    assert "without swap" in capsys.readouterr().err


class Clock:
    def __init__(self):
        self.t = 0.0

    def now(self):
        return self.t

    def sleep(self, seconds):
        self.t += seconds * 20


def test_job_label_sanitizes_and_limits():
    assert runner.job_label("Abc_12/X") == "openmates-e2b-abc-12-x"
    assert len(runner.job_label("a" * 200)) <= 60
    assert not runner.job_label("a" * 200).endswith("-")


def test_start_failure_deletes_registration_and_hides_config(tmp_path, monkeypatch):
    monkeypatch.setattr(runner, "state_root", lambda: tmp_path)
    monkeypatch.setattr(runner, "register_runner", lambda repo, label: (9, label, SECRET))
    deleted, seen = [], {}

    class Proc:
        def poll(self):
            return None

        def kill(self):
            seen["killed"] = True

        def wait(self):
            pass

    def spawn(argv, log):
        seen["argv"] = argv
        seen["cfg"] = Path(argv[argv.index("--config-file") + 1]).read_text()
        return Proc()

    monkeypatch.setattr(runner, "spawn_launcher", spawn)
    monkeypatch.setattr(runner, "delete_runner", lambda repo, rid: deleted.append(rid))
    assert runner.start("o/r", "tok", 5, tmp_path, ready_wait=0.2) is None
    assert deleted == [9] and seen["killed"]
    assert SECRET not in " ".join(seen["argv"])
    assert seen["cfg"] == SECRET


def test_start_success_returns_details(tmp_path, monkeypatch):
    monkeypatch.setattr(runner, "state_root", lambda: tmp_path)
    monkeypatch.setattr(runner, "register_runner", lambda repo, label: (9, label, SECRET))

    def spawn(argv, log):
        runner.write_state(runner.job_label("tok"), state="ready", sandbox_id="sbx-9")
        return SimpleNamespace(poll=lambda: None)

    monkeypatch.setattr(runner, "spawn_launcher", spawn)
    result = runner.start("o/r", "tok", 5, tmp_path, ready_wait=2)
    assert result["sandbox_id"] == "sbx-9" and result["runner_id"] == 9


@pytest.mark.parametrize("probes,final", [
    (["run worker 900", "exit worker 1200"], "done"),
    (["run noworker 100"] * 50, "timeout"),
    (["run worker 100"] * 400, "timeout"),
])
def test_launch_cleans_up(tmp_path, env, probes, final):
    box = FakeSandbox(probes)
    clock = Clock()
    code = runner.run_launch(launch_args(tmp_path), create_sandbox=lambda *_: box, now=clock.now, sleep=clock.sleep)
    state = runner.read_state("openmates-e2b-t")
    assert state["state"] == final and (code == 0) == (final == "done")
    assert box.killed and env["deleted"] == [7] and len(env["spend"]) == 1 and env["slot"].released
    assert not (tmp_path / "x.cfg").exists()
    if final == "done":
        assert state["peak_memory_mb"] == 1200


@pytest.mark.parametrize("probes,final,timeouts", [
    (["run worker 900", TimeoutError(), "exit worker 1200"], "done", 1),
    (["run worker 900", TimeoutError(), TimeoutError()], "timeout", 2),
    (["run worker 7600", TimeoutError(), TimeoutError()], "timeout", 2),
])
def test_monitoring_timeout_grace(tmp_path, env, probes, final, timeouts):
    box = FakeSandbox(probes)
    clock = Clock()
    code = runner.run_launch(launch_args(tmp_path, timeout_minutes=10),
                             create_sandbox=lambda *_: box, now=clock.now, sleep=clock.sleep)
    state = runner.read_state("openmates-e2b-t")
    assert state["state"] == final and state["monitor_probe_timeouts"] == timeouts
    assert (code == 0) == (final == "done")
    if final == "timeout":
        seen = int(probes[0].split()[-1])
        cause = "probably out of memory" if seen == 7600 else "memory was not the cause"
        assert state["reason"] == (f"machine lost: it stopped answering, memory last seen at {seen} of 8192 MB "
                                   f"({cause}); a machine fault, not a test failure")
        assert state["peak_memory_mb"] == seen
    assert box.killed and env["deleted"] == [7] and env["slot"].released


def test_launch_no_slot_fails_and_deletes_registration(tmp_path, env, monkeypatch):
    monkeypatch.setattr(runner.e2b_dev_capacity, "try_acquire", lambda *_a, **_k: None)
    assert runner.run_launch(launch_args(tmp_path)) == 1
    assert runner.read_state("openmates-e2b-t")["state"] == "failed" and env["deleted"] == [7]


def test_launch_sandbox_error_cleans_up(tmp_path, env):
    def boom(*_):
        raise RuntimeError("no sandbox")

    assert runner.run_launch(launch_args(tmp_path), create_sandbox=boom) == 1
    assert runner.read_state("openmates-e2b-t")["state"] == "failed"
    assert env["deleted"] == [7] and env["slot"].released and env["spend"] == []


# contract-test: tooling
def test_overflow_switch_is_off_unless_enabled(tmp_path, monkeypatch):
    monkeypatch.setattr(runner, "state_root", lambda: tmp_path / "e2b")
    assert runner.overflow_enabled() is False
    (tmp_path / "e2b-overflow.json").write_text('{"enabled": "yes"}')
    assert runner.overflow_enabled() is False
    (tmp_path / "e2b-overflow.json").write_text('{"enabled": true}')
    assert runner.overflow_enabled() is True


# contract-test: tooling
def test_memory_alert_only_near_the_sandbox_limit_or_on_oom():
    calm = {"mode": "e2e", "specs": ["a.spec.ts"], "peak_memory_mb": 5201, "oom_kills": 0}
    assert runner.memory_alert(calm) is None
    near = {**calm, "peak_memory_mb": runner.MEMORY_ALERT_MB}
    assert "a.spec.ts" in runner.memory_alert(near) and "8192 MB" in runner.memory_alert(near)
    assert runner.memory_alert({**calm, "oom_kills": 1}) is not None


# contract-test: tooling
def test_launch_records_oom_and_reports_heavy_spec(tmp_path, monkeypatch, env):
    class OomSandbox(FakeSandbox):
        def _run(self, cmd, **kw):
            if cmd == runner.OOM_PROBE:
                return SimpleNamespace(stdout="2\n")
            return super()._run(cmd, **kw)

    posted = []
    monkeypatch.setattr(runner.agent_question, "configured_value",
                        lambda root, key: "https://hooks.example.org/x" if key == "DISCORD_WEBHOOK_DEV_NIGHTLY" else "")
    monkeypatch.setattr(runner.discord_webhook, "post_message",
                        lambda **kw: posted.append(kw) or {"message_id": "1"})
    runner.write_state("openmates-e2b-t", mode="e2e", specs=["heavy.spec.ts"])
    sandbox = OomSandbox(["run worker 7600", "exit noworker 3000"])
    clock = Clock()
    runner.run_launch(launch_args(tmp_path), create_sandbox=lambda *_a: sandbox, now=clock.now, sleep=clock.sleep)
    state = runner.read_state("openmates-e2b-t")
    assert state["oom_kills"] == 2 and state["peak_memory_mb"] == 7600
    assert sandbox.killed and env["slot"].released
    assert len(posted) == 1 and "heavy.spec.ts" in posted[0]["payload"]["content"]
    alert = (tmp_path / "memory-alerts.jsonl").read_text().strip().splitlines()
    assert len(alert) == 1 and '"notified": true' in alert[0]


# ---- dependency-hash templates ------------------------------------------------

import ci_e2b_template as tpl  # noqa: E402

INPUTS = {"files": {"pnpm-lock.yaml": "a"}, "node": "24.22.1", "pnpm": "10.23.0", "playwright": "1.60.0",
          "rust": "1.98.1", "wasm_bindgen": "0.2.129", "recorder": ["ffmpeg"]}


def test_hash_stable_and_sensitive():
    base = runner.base_steps()
    one = tpl.definition_digest(base, INPUTS, "2.338.2")
    assert one == tpl.definition_digest(base, dict(reversed(list(INPUTS.items()))), "2.338.2")
    assert len(one) == 12 and tpl.is_deps_alias(tpl.alias_for(one))
    assert one != tpl.definition_digest(base, {**INPUTS, "playwright": "1.61.0"}, "2.338.2")
    assert one != tpl.definition_digest(base, INPUTS, "2.339.0")
    assert one != tpl.definition_digest(base[:-1], INPUTS, "2.338.2")


def test_playwright_node_pnpm_parsing():
    assert tpl.playwright_version("x\n  '@playwright/test@1.60.0':\n    y") == "1.60.0"
    assert tpl.node_version('A = 1\nNODE_VERSION = "v24.22.1"\n') == "24.22.1"
    assert tpl.package_manager('{"packageManager": "pnpm@10.23.0"}') == "10.23.0"


def test_choose_template_on_off_and_fallback():
    alias = lambda *_a: "openmates-ci-runner-abcdef012345"  # noqa: E731
    on = lambda owner: frozenset({"e2b-template"})  # noqa: E731
    assert runner.choose_template("o", "sha", enabled=on, exists=lambda n: True, alias=alias) == (alias(), "deps template")
    assert runner.choose_template("o", "sha", enabled=lambda o: frozenset(), exists=lambda n: True, alias=alias)[0] == runner.TEMPLATE_ALIAS
    name, why = runner.choose_template("o", "sha", enabled=on, exists=lambda n: False, alias=alias)
    assert name == runner.TEMPLATE_ALIAS and "not built" in why
    def boom(*_a):
        raise ValueError("no lockfile")
    assert runner.choose_template("o", "sha", enabled=on, exists=lambda n: True, alias=boom)[0] == runner.TEMPLATE_ALIAS
    assert runner.choose_template("", "sha", enabled=on)[0] == runner.TEMPLATE_ALIAS


def test_compatible_prebuilt_stack_is_preferred(monkeypatch):
    dependencies = "openmates-ci-runner-abcdef012345"
    stack = "openmates-ci-stack-abcdef012345"
    monkeypatch.setattr(runner, "read_state", lambda label: {"alias": stack, "dependencies": dependencies})
    assert runner.choose_template("owner", "sha", alias=lambda *_: dependencies, exists=lambda _: True) == (
        stack, "prebuilt product stack"
    )


@pytest.mark.parametrize("failure_phase", [None, "snapshot", "restore"])
def test_image_store_snapshot_verifies_fresh_docker_state_and_keeps_fallback(monkeypatch, failure_phase):
    class SandboxUnavailable(Exception):
        pass

    calls = []

    def create_snapshot(**options):
        calls.append(options)
        if failure_phase == "snapshot":
            raise SandboxUnavailable
        return SimpleNamespace(snapshot_id="stack-snapshot")

    def run(command, **options):
        calls.append((command, options))
        if command == tpl.VERIFY_DOCKER_STORE and failure_phase == "restore":
            raise SandboxUnavailable

    sandbox = SimpleNamespace(
        commands=SimpleNamespace(run=run),
        create_snapshot=create_snapshot,
        kill=lambda: calls.append("killed"),
    )
    monkeypatch.setitem(sys.modules, "e2b", SimpleNamespace(
        CommandExitException=SandboxUnavailable, SandboxException=SandboxUnavailable, TimeoutException=TimeoutError,
    ))
    monkeypatch.setattr(runner, "create_e2b_sandbox", lambda *args: sandbox)
    monkeypatch.setattr(runner.e2b_dev_capacity, "try_acquire", lambda _: nullcontext())
    monkeypatch.setattr(runner.e2b_dev_capacity, "budget_exhausted", lambda: None)
    monkeypatch.setattr(runner.e2b_dev_capacity, "record_spend", lambda *args: calls.append("charged"))
    assert tpl.snapshot_docker_store("archive", "warm") == ("warm" if failure_phase is None else "archive")
    expected = [
        (tpl.LOAD_DOCKER_STORE, {"user": "root", "timeout": 360}),
        {"name": "warm", "mode": "filesystem"}, "killed", "charged",
    ]
    if failure_phase != "snapshot":
        expected[3:3] = [(tpl.VERIFY_DOCKER_STORE, {"user": "root", "timeout": 40}), "killed"]
    assert calls == expected


def test_launch_records_template(tmp_path, env, monkeypatch):
    monkeypatch.setattr(runner, "choose_template", lambda owner, source: ("openmates-ci-runner-aaaaaaaaaaaa", "deps template"))
    seen = []
    box = FakeSandbox(["exit worker 1"])
    runner.run_launch(launch_args(tmp_path, owner="o", source="s"), create_sandbox=lambda *a: seen.append(a[2]) or box,
                      now=Clock().now, sleep=lambda *_: None)
    assert seen == ["openmates-ci-runner-aaaaaaaaaaaa"]
    assert runner.read_state("openmates-e2b-t")["template"] == "openmates-ci-runner-aaaaaaaaaaaa"


def test_prune_keeps_newest_three_and_only_deps_templates():
    rows = [{"id": f"t{i}", "alias": f"openmates-ci-runner-{i:012x}", "created": f"2026-11-0{i}"} for i in range(1, 6)]
    rows.append({"id": "plain", "alias": "openmates-ci-runner", "created": "2020"})
    gone = []
    removed = tpl.prune(rows, 3, gone.append)
    assert gone == ["t2", "t1"] and len(removed) == 2


def test_a_leftover_registration_of_the_same_job_is_replaced(monkeypatch):
    calls = []

    def fake_run(argv, **kwargs):
        calls.append(argv)
        if "generate-jitconfig" in argv[4]:
            taken = sum("generate-jitconfig" in c[4] for c in calls) == 1
            if taken:
                return subprocess.CompletedProcess(argv, 1, "", "gh: Already exists - A runner with the name x already exists. (HTTP 409)")
            return subprocess.CompletedProcess(argv, 0, json.dumps(
                {"runner": {"id": 7, "name": "openmates-e2b-ci-a"}, "encoded_jit_config": "cfg"}), "")
        if argv[2] == "--paginate":
            return subprocess.CompletedProcess(argv, 0, "1576\n", "")
        return subprocess.CompletedProcess(argv, 0, "", "")

    monkeypatch.setattr(runner.subprocess, "run", fake_run)
    assert runner.register_runner("o/r", "openmates-e2b-ci-a") == (7, "openmates-e2b-ci-a", "cfg")
    assert ["gh", "api", "--method", "DELETE", "repos/o/r/actions/runners/1576"] in calls



# contract-test: tooling
def test_launch_keeps_the_runner_exit_record(tmp_path, monkeypatch, env):
    class ExitSandbox(FakeSandbox):
        def _run(self, cmd, **kw):
            if cmd == runner.EXIT_PROBE:
                return SimpleNamespace(stdout="exit=1\n/dev/root 20G 20G 0 100% /\n")
            return super()._run(cmd, **kw)

    runner.write_state("openmates-e2b-t", mode="selfhost", specs=["selfhost-rehearsal"])
    sandbox = ExitSandbox(["run worker 4000", "exit noworker 3000"])
    clock = Clock()
    runner.run_launch(launch_args(tmp_path), create_sandbox=lambda *_a: sandbox, now=clock.now, sleep=clock.sleep)
    record = runner.state_path("openmates-e2b-t").with_suffix(".exit.txt").read_text()
    assert "exit=1" in record and "100%" in record


def test_launchers_get_their_own_systemd_scope():
    argv = ["python3", "ci_e2b_runner.py", "launch"]
    scoped = runner.launcher_argv(argv, "openmates-e2b-ci-x", which=lambda name: "/usr/bin/" + name,
                                  environ={"XDG_RUNTIME_DIR": "/run/user/1001"})
    assert scoped[:4] == ["systemd-run", "--user", "--scope", "--quiet"]
    assert "--unit=openmates-e2b-ci-x-launcher" in scoped and scoped[-3:] == argv
    assert runner.launcher_argv(argv, "x", which=lambda name: None, environ={}) == argv
