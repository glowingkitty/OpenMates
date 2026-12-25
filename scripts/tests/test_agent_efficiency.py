"""Regression coverage for compact outputs, exact identity and bounded waits."""
# contract-test-file: tooling
import copy
import json
import multiprocessing
from pathlib import Path
from types import SimpleNamespace

import pytest

from scripts import sessions
from scripts.ci_coordinator import print_receipt, wait_for_job
from scripts.deploy_admission import admission_lock
from scripts.deployment_wait import wait_deploy
from scripts.session_binding import resolve_session


def test_session_binding_is_exact_host_scoped_and_never_falls_back_on_wrong_task(tmp_path):
    state = {"sessions": {"one": {"agent_task_id": "thread", "agent_host": "host",
                                  "worktree": {"path": str(tmp_path)}},
                          "two": {"agent_task_id": "thread", "agent_host": "other"}}}
    assert resolve_session(state, thread_id="thread", host="host") == "one"
    assert resolve_session(state, cwd=tmp_path) == "one"
    with pytest.raises(RuntimeError, match="No session"):
        resolve_session(state, thread_id="wrong", host="host", cwd=tmp_path)
    assert resolve_session(state, session_id="two") == "two"
    state["sessions"]["duplicate"] = copy.deepcopy(state["sessions"]["one"])
    with pytest.raises(RuntimeError, match="Ambiguous"):
        resolve_session(state, thread_id="thread", host="host")


def test_status_json_is_scoped_and_does_not_write_or_prune(monkeypatch, capsys, tmp_path):
    state = {"sessions": {"one": {"task": "mine", "worktree": {"path": str(tmp_path)}},
                          "two": {"task": "unrelated-private-title"}}, "locks": {}, "edit_leases": {}}
    before = copy.deepcopy(state)
    monkeypatch.setattr(sessions, "_load_sessions", lambda: state)
    def forbidden(*args, **kwargs):
        raise AssertionError("status must remain read-only")
    monkeypatch.setattr(sessions, "_save_sessions", forbidden)
    monkeypatch.setattr(sessions, "_prune_stale", forbidden)
    sessions.cmd_status(SimpleNamespace(session="one", all=False, json=True))
    result = json.loads(capsys.readouterr().out)
    assert list(result["sessions"]) == ["one"]
    assert state == before


class Clock:
    now = 0
    def __call__(self):
        return self.now
    def sleep(self, seconds):
        self.now += seconds


def test_ci_wait_uses_cached_status_and_stops_on_terminal_or_attention():
    for terminal in ("success", "failure", "cancelled", "attention"):
        states = iter(["queued", "running", terminal])
        clock = Clock()
        queue = SimpleNamespace(status=lambda key: [{"id": key, "state": next(states)}])
        assert wait_for_job(queue, "job", clock=clock, sleep=clock.sleep)["state"] == terminal


def test_ci_wait_timeout_is_not_success_and_invalid_job_fails():
    clock = Clock()
    queue = SimpleNamespace(status=lambda key: [{"id": key, "state": "queued"}])
    result = wait_for_job(queue, "job", timeout=3, poll=2, clock=clock, sleep=clock.sleep)
    assert result["state"] == "timeout" and result["last_state"] == "queued"
    assert clock.now == 3
    with pytest.raises(ValueError, match="Unknown"):
        wait_for_job(SimpleNamespace(status=lambda key: []), "missing")


def test_ci_text_omits_large_inputs_json_preserves_them(capsys):
    row = {"id": "job", "state": "running", "specs": "large input" * 1000}
    print_receipt(row)
    assert len(capsys.readouterr().out) < 100
    print_receipt(row, as_json=True)
    assert json.loads(capsys.readouterr().out) == row


def test_deploy_wait_ignores_unrelated_status_and_uses_latest_per_context(tmp_path):
    clock = Clock()
    reads = iter([{"statuses": [{"context": "tests", "state": "success"}]},
                  {"statuses": [{"context": "Vercel", "state": "success", "target_url": "https://example.test"},
                                {"context": "Vercel", "state": "failure"}]}])
    result = wait_deploy(tmp_path, "a" * 40, read=lambda: next(reads), clock=clock, sleep=clock.sleep)
    assert result["state"] == "success"
    assert clock.now > 0 and result["commit"] == "a" * 40


def test_deploy_wait_timeout_and_invalid_commit(tmp_path):
    clock = Clock()
    result = wait_deploy(tmp_path, "a" * 40, timeout=3, poll=2, read=lambda: {"statuses": []}, clock=clock, sleep=clock.sleep)
    assert result["state"] == "timeout" and clock.now == 3
    with pytest.raises(ValueError, match="40-character"):
        wait_deploy(tmp_path, "latest")


def _try_admission(path, results):
    try:
        with admission_lock(Path(path), timeout=0.1, poll=0.01):
            results.put("acquired")
    except RuntimeError:
        results.put("timeout")


def test_a_landing_waits_for_its_turn_and_gives_its_place_back(tmp_path, monkeypatch, capsys):
    import scripts.deploy_admission as admission

    calls, answers = [], [admission.NOT_YET, admission.NOT_YET, 0]

    def land(*args):
        calls.append(args[0])
        code = answers.pop(0) if args[0] == "turn" else 0
        return admission.subprocess.CompletedProcess(args, code, stdout="14c7\n", stderr="")

    monkeypatch.setattr(admission, "_land", land)
    monkeypatch.setattr(admission.time, "sleep", lambda _: None)
    with admission.admission_lock(tmp_path / "lock", session="b711"):
        pass
    assert calls == ["turn", "turn", "turn", "done"]
    assert capsys.readouterr().out.count("next is session 14c7") == 1
    monkeypatch.setattr(admission, "_land", lambda *args: None)  # no order: the file lock alone decides
    with admission.admission_lock(tmp_path / "lock", session="b711"):
        pass


def test_a_waiting_landing_never_times_out_and_a_dead_holder_ends_the_wait(tmp_path, monkeypatch):
    import fcntl

    import scripts.deploy_admission as admission

    clock = [0.0]
    monkeypatch.setattr(admission.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(admission.time, "sleep", lambda seconds: clock.__setitem__(0, clock[0] + seconds))
    answers = [admission.NOT_YET] * 5000 + [0]  # far longer than the time limit of 900 s
    monkeypatch.setattr(admission, "_land", lambda *args: admission.subprocess.CompletedProcess(
        args, answers.pop(0) if args[0] == "turn" else 0, stdout="14c7\n", stderr=""))
    lock = tmp_path / "lock"
    with admission.admission_lock(lock, session="b711"):
        assert admission.running(lock) == ("b711", True)
    assert not answers and admission.running(lock) == ("", False)

    # It is next, and a living landing holds the lock: it waits for it, however long that takes.
    monkeypatch.setattr(admission, "_land", lambda *args: admission.subprocess.CompletedProcess(args, 0, "", ""))
    holder = lock.open("a")
    fcntl.flock(holder, fcntl.LOCK_EX)
    admission.running_marker(lock).write_text(f"{admission.os.getpid()} 14c7\n")
    start, real_sleep = clock[0], admission.time.sleep

    def sleep(seconds):
        real_sleep(seconds)
        if clock[0] - start > 5000:
            fcntl.flock(holder, fcntl.LOCK_UN)

    monkeypatch.setattr(admission.time, "sleep", sleep)
    with admission.admission_lock(lock, session="b711"):
        assert clock[0] - start > 5000

    # The holder is gone without giving the lock back: that still ends clearly, after the time limit.
    fcntl.flock(holder, fcntl.LOCK_EX)
    admission.running_marker(lock).write_text("999999999 dead\n")
    monkeypatch.setattr(admission.time, "sleep", real_sleep)
    with pytest.raises(RuntimeError, match="timed out"):
        with admission.admission_lock(lock, session="b711", timeout=30):
            pass
    holder.close()


def _landing_repo(tmp_path):
    import subprocess

    repo = tmp_path / "repo"
    repo.mkdir()

    def git(*argv):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@example.org", *argv], cwd=repo,
                              check=True, capture_output=True, text=True).stdout.strip()

    git("init", "-q")
    (repo / "a.ts").write_text("export const a = 1;\n")
    git("add", "a.ts")
    git("commit", "-qm", "base")
    git("update-ref", "refs/remotes/origin/dev", "HEAD")
    return repo, git


def test_the_next_landings_check_in_advance_on_the_code_ahead_of_them(tmp_path, monkeypatch):
    import scripts.deploy_admission as admission

    repo, git = _landing_repo(tmp_path)
    lock = repo / ".git" / "lock"
    ahead = []
    monkeypatch.setattr(admission, "_land", lambda *args: admission.subprocess.CompletedProcess(
        args, 0, stdout="\n".join(ahead), stderr=""))
    dev = git("rev-parse", "HEAD")

    # Nobody ahead: dev. One ahead that published its expected code: that. Too far back or unknown: nothing.
    assert admission.expected_base(repo, lock, "mine", "1") == dev
    (repo / "a.ts").write_text("export const a = 2;\n")
    assert admission.publish(repo, admission.PRE_REF + "14c7", repo, dev)
    assert git("status", "--short") == "M a.ts"  # the checkout's own index is untouched
    first = git("rev-parse", admission.PRE_REF + "14c7")
    assert git("show", f"{first}:a.ts") == "export const a = 2;" and git("rev-parse", f"{first}^") == dev
    ahead[:] = ["14c7"]
    assert admission.expected_base(repo, lock, "mine", "1") == first
    admission.running_marker(lock).write_text(f"{admission.os.getpid()} f4fe\n")
    assert admission.expected_base(repo, lock, "mine", "1") == first  # the running one and one more: still near
    ahead[:] = ["14c7", "39b2"]
    assert admission.expected_base(repo, lock, "mine", "1") == ""
    ahead[:] = []
    assert admission.expected_base(repo, lock, "mine", "1") == ""  # the running one has not said what it lands
    assert admission.publish(repo, admission.RUNNING_REF + "f4fe", repo, dev)
    assert admission.expected_base(repo, lock, "mine", "1") == git("rev-parse", admission.RUNNING_REF + "f4fe")
    admission.unpublish(repo, admission.RUNNING_REF + "f4fe")
    admission.running_marker(lock).unlink()

    # The check starts on the expected code, is stopped when that changes, and starts again on the new one.
    monkeypatch.setattr(admission, "PRECHECK_POLL", 0.02)
    built, removed, started = [], [], []

    def check(checkout):
        process = admission.subprocess.Popen(["sleep", "30"], start_new_session=True)
        started.append(process)
        return process

    def build(base):
        built.append(base)
        return {"path": str(repo)}

    precheck = admission.Precheck(repo, lock, "mine", build, check, removed.append)
    precheck.start()
    deadline = admission.time.monotonic() + 10
    while not started and admission.time.monotonic() < deadline:
        admission.time.sleep(0.02)
    assert built == [dev] and git("rev-parse", f"{admission.PRE_REF}mine^") == dev
    ahead[:] = ["14c7"]
    while len(started) < 2 and admission.time.monotonic() < deadline:
        admission.time.sleep(0.02)
    assert built == [dev, first] and started[0].wait(5) != 0 and len(removed) == 1
    precheck.has_turn.set()  # its turn: the running check goes on, no new guess starts
    ahead[:] = []
    admission.time.sleep(0.2)
    assert started[1].poll() is None and len(built) == 2
    precheck.finish()
    assert started[1].poll() is not None and len(removed) == 2 and not precheck.is_alive()
    assert admission._git(repo, "rev-parse", "--verify", admission.PRE_REF + "mine") == ""

    def broken(base):
        raise RuntimeError("the change does not apply on this code")

    quiet = admission.Precheck(repo, lock, "mine", broken, check, removed.append)
    quiet.start()
    admission.time.sleep(0.2)
    quiet.finish()  # a failed guess only prints a line; the landing goes on as before
    assert len(started) == 2 and not quiet.is_alive()


def test_content_checks_refuse_before_a_landing_takes_its_place(tmp_path, monkeypatch, capsys):
    import scripts.deploy_admission as admission

    lock = tmp_path / "lock"
    monkeypatch.setattr(admission, "_land", lambda *args: admission.subprocess.CompletedProcess(args, 0, "", ""))
    assert not admission.others_wait(lock)  # nobody lands: nothing runs twice
    monkeypatch.setattr(admission, "_land", lambda *args: admission.subprocess.CompletedProcess(args, 0, "39b2\n", ""))
    assert admission.others_wait(lock)

    removed, ran = [], []
    checkout = {"path": str(tmp_path)}
    monkeypatch.setattr(sessions, "_run_cmd", lambda *args, **kwargs: (0, "a" * 40, ""))
    monkeypatch.setattr(sessions, "_prepare_integration_worktree", lambda *args, **kwargs: checkout)
    monkeypatch.setattr(sessions, "_remove_integration_worktree", removed.append)
    monkeypatch.setattr(sessions, "_bootstrap_integration_for_files", lambda *args: None)
    monkeypatch.setattr(sessions, "_regenerate_specification_artifacts_for_deploy", lambda *args, **kwargs: [])
    monkeypatch.setattr(sessions, "_regenerate_rust_migration_artifacts", lambda *args: [])
    monkeypatch.setattr(sessions, "_regenerate_agents_md", lambda *args: [])
    for gate in ("_enforce_embed_registry_validation", "_enforce_generated_sdk_app_skills",
                 "_enforce_rust_sdk_inventory", "_run_test_enforcement_gate", "_enforce_sdk_cleartext_gate",
                 "_check_public_tree"):
        monkeypatch.setattr(sessions, gate, lambda *args, _gate=gate, **kwargs: ran.append(_gate))

    def specification(files, **kwargs):
        raise RuntimeError("two test files lack the required header line")

    monkeypatch.setattr(sessions, "_run_specification_gate", specification)
    with pytest.raises(RuntimeError, match="header line"):
        sessions._content_checks_before_the_queue("de9a", {}, ["a.spec.ts"], "patch", skip_tests_reason=None)
    assert removed == [checkout] and len(ran) == 3  # refused at once, and its checkout is gone

    monkeypatch.setattr(sessions, "_run_specification_gate", lambda files, **kwargs: None)
    sessions._content_checks_before_the_queue("de9a", {}, ["a.spec.ts"], "patch", skip_tests_reason=None)
    assert "PASSED" in capsys.readouterr().out and len(removed) == 2

    def conflict(*args, **kwargs):
        raise RuntimeError("the change does not apply on today's dev")

    monkeypatch.setattr(sessions, "_prepare_integration_worktree", conflict)
    sessions._content_checks_before_the_queue("de9a", {}, ["a.spec.ts"], "patch", skip_tests_reason=None)
    assert "skipped" in capsys.readouterr().out  # left to the landing, which decides on the code of its turn


def test_a_type_check_result_is_reused_only_for_exactly_the_same_code(tmp_path):
    import subprocess

    repo, git = _landing_repo(tmp_path)
    script = Path(__file__).resolve().parents[1] / "lint_changed.sh"
    functions = (
        f"source <(sed -n '/^type_check_cache_file()/,/^# Run TypeScript compiler type checking/p' '{script}'); "
        f"repo_root='{repo}'; type_check_output '{repo}' \"$1\" \"echo ran >> '{tmp_path}/runs'; echo $2\""
    )

    def check(finished="tsc finished", prints="tsc finished", cache="1"):
        done = subprocess.run(["bash", "-c", functions, "check", finished, prints], capture_output=True, text=True,
                              env={**admission_env(), "OPENMATES_TYPE_CHECK_CACHE": cache}, check=True)
        runs = (tmp_path / "runs").read_text().count("ran")
        return done.stdout.strip(), runs

    def admission_env():
        import os
        return {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}

    assert check() == ("tsc finished", 1)
    assert check() == ("tsc finished", 1)  # the same code: the kept result, no second run
    (repo / "a.ts").write_text("export const a: string = 2;\n")
    assert check() == ("tsc finished", 2)  # a changed file: runs
    (repo / "new.ts").write_text("export const b = 1;\n")
    assert check() == ("tsc finished", 3)  # a new file: runs
    assert check() == ("tsc finished", 3)
    assert git("status", "--short") == "M a.ts\n?? new.ts"  # asking changes nothing in the checkout
    assert check(cache="0") == ("tsc finished", 4)  # outside a landing nothing is kept or reused
    (repo / "a.ts").write_text("export const a = 3;\n")
    out, runs = check(prints="killed")
    assert out.startswith("NOT-RUN") and runs == 5
    out, runs = check(prints="killed")
    assert out.startswith("NOT-RUN") and runs == 6  # a check that did not finish is never kept
    log = (repo / ".git" / "openmates-type-checks" / "log").read_text()
    assert log.count(" ran ") == 3 and log.count(" reused ") == 2


def test_deploy_admission_serializes_processes_and_releases_after_error(tmp_path):
    context = multiprocessing.get_context("spawn")
    queue = context.Queue()
    path = tmp_path / "admission.lock"
    with pytest.raises(ValueError):
        with admission_lock(path):
            worker = context.Process(target=_try_admission, args=(str(path), queue))
            worker.start()
            worker.join(10)
            assert worker.exitcode == 0
            assert queue.get(timeout=1) == "timeout"
            raise ValueError("preparation failed")
    with admission_lock(path, timeout=0.1):
        pass


def test_routine_feature_does_not_require_video_but_explicit_scope_does():
    files = ["frontend/packages/ui/src/components/Test.svelte"]
    assert not sessions._requires_proof_video({"mode": "feature"}, files)
    assert sessions._requires_proof_video({"proof_video_required": True}, files)


def test_start_reuses_workspace_with_short_text_and_explicit_json(monkeypatch, capsys, tmp_path):
    data = {"sessions": {"one": {"task": "Existing", "worktree": {"path": str(tmp_path)}}}}
    monkeypatch.setattr(sessions, "_load_sessions", lambda: data)
    monkeypatch.setattr(sessions, "_resolve_repo_id", lambda value: "openmates")
    monkeypatch.setattr(sessions, "_repo_metadata", lambda value: {"repo_id": value, "repo_kind": "control_plane"})
    monkeypatch.setattr(sessions, "_validate_session_repo", lambda repo: None)
    monkeypatch.setattr(sessions, "_agent_task_identity", lambda: "")
    monkeypatch.setattr(sessions, "_resolve_session_id", lambda state: "one")
    monkeypatch.setattr(sessions, "_mutate_sessions", lambda callback: callback(data))
    monkeypatch.setattr(sessions, "ensure_session_worktree", lambda sid: data["sessions"][sid]["worktree"])
    monkeypatch.setattr(sessions, "_session_checkout_root", lambda record: tmp_path)
    args = SimpleNamespace(mode="feature", task="Existing", full=False, json=False)
    sessions.cmd_start(args)
    assert len(capsys.readouterr().out.splitlines()) == 3
    args.json = True
    sessions.cmd_start(args)
    receipt = json.loads(capsys.readouterr().out)
    assert receipt["session_id"] == "one" and receipt["created"] is False
    assert receipt["workspace"] == str(tmp_path)
    assert list(data["sessions"]) == ["one"]


def test_long_diagnostics_keep_complete_evidence(tmp_path):
    from scripts.agent_output import diagnostic
    original = "first error\n" + "detail " * 2000 + "\nlast error"
    shown = diagnostic(original, tmp_path)
    assert len(shown) < 4500
    assert "first error" in shown and "last error" in shown
    retained = list(tmp_path.glob("*.log"))
    assert len(retained) == 1 and retained[0].read_text() == original
    assert retained[0].stat().st_mode & 0o777 == 0o600


def test_task_binding_is_scoped_to_repository():
    state = {"sessions": {"one": {"agent_task_id": "thread", "agent_host": "host", "repo_id": "openmates"},
                          "two": {"agent_task_id": "thread", "agent_host": "host", "repo_id": "openmatescloud"}}}
    assert resolve_session(state, thread_id="thread", host="host", repo_id="openmates") == "one"
    assert resolve_session(state, thread_id="thread", host="host", repo_id="openmatescloud") == "two"
