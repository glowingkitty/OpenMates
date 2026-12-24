# contract-test-file: tooling
"""Exercise CI admission against a deterministic GitHub transport.

These tests verify concurrency, process recovery and ambiguous network sends.
No requests are sent and no shared Docker resources are read or changed.
The queue is shared by all Codex callers rather than polled per task.
See docs/plans/isolated-github-tests/plan.yml.
"""

from concurrent.futures import ThreadPoolExecutor
import datetime as dt

import pytest
from scripts.ci_coordinator import Queue, GitHub, GitHubError, e2b_timeout_minutes, enqueue_submission


@pytest.fixture(autouse=True)
def _legacy_hosted_linux(monkeypatch, request):
    """These tests predate the E2B-only rule and model GitHub-hosted Linux dispatch."""
    if "hosted_linux_off" not in request.node.name:
        monkeypatch.setenv("OPENMATES_CI_ALLOW_HOSTED_LINUX", "1")


class Remote:
    def __init__(self):
        self.sent = []
        self.visible = []
        self.remaining = 5000
        self.fail = False

    def budget(self):
        return {"remaining": self.remaining, "reset": 500}

    def runs(self):
        return self.visible

    def dispatch(self, job):
        self.sent.append(job)
        if self.fail:
            raise GitHubError("ambiguous send", 100)


def test_concurrent_enqueue_is_idempotent(tmp_path):
    q = Queue(tmp_path / "queue.db")
    with ThreadPoolExecutor(max_workers=8) as pool:
        ids = list(
            pool.map(lambda _: q.enqueue("a", "a" * 40, ["x.spec.ts"])["id"], range(16))
        )
    assert len(set(ids)) == 1
    assert len(q.status()) == 1


def test_e2e_submission_splits_specs_into_independent_jobs(tmp_path):
    import json
    import pytest

    queue = Queue(tmp_path / "queue.db")
    jobs = enqueue_submission(
        queue,
        "owner",
        "a" * 40,
        ["second.spec.ts", "first.spec.ts", "first.spec.ts"],
        "e2e",
    )
    assert [json.loads(job["specs"]) for job in jobs] == [
        ["first.spec.ts"],
        ["second.spec.ts"],
    ]
    with pytest.raises(ValueError, match="exactly one spec"):
        queue.enqueue(
            "owner", "a" * 40, ["first.spec.ts", "second.spec.ts"], "e2e"
        )
    with pytest.raises(ValueError, match="explicit specs"):
        enqueue_submission(queue, "owner", "a" * 40, [], "e2e")


def test_component_submission_is_one_spec_per_github_job(tmp_path):
    import json

    queue = Queue(tmp_path / "queue.db")
    jobs = enqueue_submission(
        queue,
        "owner",
        "a" * 40,
        ["components/a.spec.ts", "components/b.spec.ts"],
        "component",
    )
    assert [json.loads(job["specs"]) for job in jobs] == [
        ["components/a.spec.ts"],
        ["components/b.spec.ts"],
    ]


def test_focused_vitest_submission_admits_only_unit_paths(tmp_path):
    import json
    import pytest

    queue = Queue(tmp_path / "queue.db")
    targets = [
        "frontend/packages/ui/src/services/db/__tests__/messageEmbedBundleJournal.test.ts",
        "frontend/apps/web_app/src/lib/selected.test.tsx",
        "frontend/packages/openmates-cli/tests/embedCreatorDurability.test.ts",
    ]
    jobs = enqueue_submission(queue, "owner", "a" * 40, targets, "vitest")
    assert len(jobs) == 1
    assert json.loads(jobs[0]["specs"]) == sorted(targets)
    for rejected in (
        "frontend/apps/web_app/tests/storage-capacity-replay.spec.ts",
        "frontend/packages/openmates-cli/tests/unsupported.test.tsx",
        "frontend/packages/ui/src/../../outside.test.ts",
        "/frontend/packages/ui/src/absolute.test.ts",
    ):
        with pytest.raises(ValueError, match="Invalid spec path"):
            queue.enqueue("owner", "a" * 40, [rejected], "vitest")
    with pytest.raises(ValueError, match="Invalid spec path"):
        queue.enqueue("owner", "a" * 40, [targets[0]], "e2e")


def test_four_slots_and_completion_release(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    q = Queue(tmp_path / "queue.db", max_active=4, lightweight_reserve=0)
    remote = Remote()
    for n in range(6):
        q.enqueue(str(n), "a" * 40, ["x.spec.ts"])
    q.tick(remote, 100)
    assert len(remote.sent) == 4
    job = remote.sent[0]
    remote.visible = [
        dict(
            display_title=job["token"],
            status="completed",
            conclusion="success",
            id=7,
            html_url="https://example.test/7",
        )
    ]
    Queue(q.path, max_active=4, lightweight_reserve=0).tick(remote, 140)
    assert len(remote.sent) == 5
    assert q.status(job["id"])[0]["state"] == "success"


def test_uncertain_dispatch_is_never_resent(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    q = Queue(tmp_path / "queue.db")
    remote = Remote()
    remote.fail = True
    job = q.enqueue("a", "a" * 40, ["x.spec.ts"])
    q.tick(remote, 100)
    Queue(q.path).tick(remote, 800)
    assert len(remote.sent) == 1
    assert q.status(job["id"])[0]["state"] == "attention"


def test_rate_reserve_and_cached_poll(tmp_path):
    q = Queue(tmp_path / "queue.db")
    remote = Remote()
    remote.remaining = 101
    q.enqueue("a", "a" * 40, ["x.spec.ts"])
    q.tick(remote, 100)
    remote.remaining = 5000
    q.tick(remote, 499)
    assert not remote.sent


def test_known_run_outside_listing_uses_persisted_id(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    q = Queue(tmp_path / "queue.db")
    remote = Remote()
    job = q.enqueue("a", "a" * 40, ["x.spec.ts"])
    q.tick(remote, 100)
    with q.connect() as db:
        db.execute("UPDATE jobs SET run_id=7, state='running'")
    remote.run = lambda run_id: dict(
        id=run_id,
        display_title=job["token"],
        status="completed",
        conclusion="success",
        html_url="https://example.test/7",
    )
    q.tick(remote, 140)
    assert q.status(job["id"])[0]["state"] == "success"
    assert len(remote.sent) == 1


def test_result_rate_reserve_and_cached_receipt(tmp_path):
    import json
    import pytest

    q = Queue(tmp_path / "queue.db")
    remote = Remote()
    remote.remaining = 100
    job = q.enqueue("a", "a" * 40, ["x.spec.ts"])
    fetched = []
    with pytest.raises(GitHubError):
        q.result(remote, job["id"], tmp_path, lambda *args: fetched.append(args))
    assert not fetched
    receipt = tmp_path / "test-results/ci-runs" / job["id"] / "receipt.json"
    receipt.parent.mkdir(parents=True)
    receipt.write_text(json.dumps({"cached": True}))
    remote.budget = lambda: pytest.fail("Cached evidence must not query GitHub")
    def validate_cached(github, selected, root):
        assert selected["id"] == job["id"]
        return {**json.loads(receipt.read_text()), "validated": True}
    assert q.result(remote, job["id"], tmp_path, validate_cached) == {"cached": True, "validated": True}


def test_proof_profiles_have_distinct_idempotent_requests(tmp_path):
    q = Queue(tmp_path / "queue.db")
    ordinary = q.enqueue("a", "a" * 40, ["x.spec.ts"])
    phone = q.enqueue("a", "a" * 40, ["x.spec.ts"], proof_profile="web-phone")
    laptop = q.enqueue("a", "a" * 40, ["x.spec.ts"], proof_profile="web-laptop")
    assert len({ordinary["id"], phone["id"], laptop["id"]}) == 3
    assert (
        q.enqueue("a", "a" * 40, ["x.spec.ts"], proof_profile="web-phone")["id"]
        == phone["id"]
    )


def test_private_apple_startup_profile_is_limited_to_the_exact_read_only_tests(tmp_path):
    import base64

    from scripts.ci_apple import MAC_STARTUP_BENCHMARK_SPECS, STARTUP_BENCHMARK_SPECS

    queue = Queue(tmp_path / "queue.db")
    source = "a" * 40
    selectors = sorted(STARTUP_BENCHMARK_SPECS)
    certificate = b"-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----\n"
    profile = "apple-startup:" + base64.b64encode(certificate).decode("ascii")

    job = queue.enqueue("owner", source, selectors, mode="apple-ui", proof_profile=profile)
    assert job["proof_profile"] == profile
    mac_selectors = sorted(MAC_STARTUP_BENCHMARK_SPECS)
    mac_job = queue.enqueue("owner", source, mac_selectors, mode="apple-ui", proof_profile=profile)
    assert mac_job["proof_profile"] == profile
    assert mac_job["id"] != job["id"]
    with pytest.raises(ValueError, match="Private Apple startup"):
        queue.enqueue("owner", source, [selectors[0], mac_selectors[1]], mode="apple-ui", proof_profile=profile)
    with pytest.raises(ValueError, match="Private Apple startup"):
        queue.enqueue("owner", source, selectors[:1], mode="apple-ui", proof_profile=profile)
    with pytest.raises(ValueError, match="Private Apple startup"):
        queue.enqueue("owner", source, selectors, mode="apple-unit", proof_profile=profile)
    with pytest.raises(ValueError, match="Private Apple startup"):
        queue.enqueue("owner", source, selectors, mode="apple-ui", proof_profile="apple-startup:invalid?")


@pytest.mark.parametrize(("profile_name", "attribute"), [
    ("apple-dev-voice", "LIVE_DEV_VOICE_SPEC"),
    ("apple-dev-watch", "LIVE_DEV_WATCH_SPEC"),
])
def test_private_apple_dev_profile_accepts_only_its_published_test(tmp_path, profile_name, attribute):
    import base64

    from scripts import ci_apple

    queue = Queue(tmp_path / "queue.db")
    source = "a" * 40
    certificate = b"-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----\n"
    profile = profile_name + ":" + base64.b64encode(certificate).decode("ascii")
    options = {"mode": "apple-ui", "proof_profile": profile}
    selector = getattr(ci_apple, attribute)

    assert queue.enqueue("owner", source, [selector], **options)["proof_profile"] == profile
    with pytest.raises(ValueError, match="Private Apple dev"):
        queue.enqueue("owner", source, [selector], candidate={"source": source}, **options)
    with pytest.raises(ValueError, match="Private Apple dev"):
        queue.enqueue("owner", source, [selector.rsplit("/", 1)[0]], **options)


def test_owned_prerequisite_runs_first_without_exceeding_four_slots(tmp_path):
    import pytest
    queue = Queue(tmp_path / "queue.db", max_active=4, lightweight_reserve=0)
    jobs = [queue.enqueue("owner", "a" * 40, [f"{n}.spec.ts"]) for n in range(6)]
    with pytest.raises(ValueError, match="owned queued"):
        queue.prioritize(jobs[-1]["id"], "other", "repair")
    queue.prioritize(jobs[-1]["id"], "owner", "verify framework repair")
    with pytest.raises(ValueError, match="still pending"):
        queue.prioritize(jobs[-2]["id"], "owner", "another repair")
    remote = Remote()
    queue.tick(remote, 100)
    assert len(remote.sent) == 4
    assert remote.sent[0]["id"] == jobs[-1]["id"]
    assert queue.status(jobs[-1]["id"])[0]["source"] == "a" * 40


def test_candidate_identity_is_persisted_and_dispatched_from_base(tmp_path, monkeypatch):
    queue = Queue(tmp_path / "queue.db")
    candidate = {
        "source": "c" * 40,
        "base": "b" * 40,
        "tree": "d" * 40,
        "session": "owner",
        "patch_sha256": "e" * 64,
        "patch_url": "https://nbg1.your-objectstorage.com/private.patch?signature=test",
        "artifact_expires_at": (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1)).isoformat(),
    }
    job = queue.enqueue("owner", "c" * 40, ["x.spec.ts"], candidate=candidate)
    assert job["candidate_base"] == "b" * 40
    github = GitHub.__new__(GitHub)
    github.repo = "example/repo"
    requests = []
    github.request = lambda endpoint, payload=None: requests.append((endpoint, payload))
    github.dispatch(job)
    inputs = requests[0][1]["inputs"]
    assert inputs["checkout_ref"] == "b" * 40
    assert inputs["source_commit"] == "c" * 40
    assert inputs["candidate_patch_sha256"] == "e" * 64


def test_isolated_apple_voice_only_admits_the_same_session_candidate(tmp_path):
    import base64

    from scripts.ci_coordinator import APPLE_ISOLATED_VOICE_PROFILE_PREFIX, APPLE_ISOLATED_VOICE_SPEC

    queue = Queue(tmp_path / "queue.db")
    source = "c" * 40
    candidate = {
        "source": source, "base": "b" * 40, "tree": "d" * 40,
        "session": "owner", "patch_sha256": "e" * 64,
        "patch_url": "https://nbg1.your-objectstorage.com/private.patch?signature=test",
        "artifact_expires_at": (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1)).isoformat(),
    }
    certificate = b"-----BEGIN CERTIFICATE-----\nYWJj\n-----END CERTIFICATE-----\n"
    profile = APPLE_ISOLATED_VOICE_PROFILE_PREFIX + base64.b64encode(certificate).decode()
    job = queue.enqueue("owner", source, [APPLE_ISOLATED_VOICE_SPEC], mode="apple-ui",
                        proof_profile=profile, candidate=candidate)
    assert job["candidate_tree"] == candidate["tree"]
    assert job["proof_profile"] == profile
    with pytest.raises(ValueError, match="unreleased candidate"):
        queue.enqueue("owner", source, [APPLE_ISOLATED_VOICE_SPEC], mode="apple-ui", proof_profile=profile)
    with pytest.raises(ValueError, match="queue owner and source"):
        queue.enqueue("other", source, [APPLE_ISOLATED_VOICE_SPEC], mode="apple-ui",
                      proof_profile=profile, candidate=candidate)
    with pytest.raises(ValueError, match="private profile"):
        queue.enqueue("owner", source, [APPLE_ISOLATED_VOICE_SPEC], mode="apple-ui", candidate=candidate)
    with pytest.raises(ValueError, match="exact test"):
        queue.enqueue("owner", source, [APPLE_ISOLATED_VOICE_SPEC, "OpenMatesUITests/OtherTests"],
                      mode="apple-ui", proof_profile=profile, candidate=candidate)


def test_isolated_apple_voice_dispatch_requires_private_workflow_contract():
    import base64

    github = GitHub.__new__(GitHub)
    github.repo = "example/repo"
    yaml = "jobs: {apple: {env: {APPLE_ISOLATED_VOICE_CONTRACT: '1', CI_APPLE_PUBLIC_EVIDENCE: 'true'}}}"
    github.request = lambda endpoint: {"content": base64.b64encode(yaml.encode()).decode()}
    with pytest.raises(ValueError, match="private isolated Apple voice"):
        github.require_isolated_apple_voice_workflow()
    yaml = yaml.replace("'true'", "'contains(inputs.proof_video_profile, apple-isolated-voice: ) == false'")
    github.require_isolated_apple_voice_workflow()


def test_text_receipts_expose_retained_evidence_and_upload_action(tmp_path, capsys):
    from scripts.ci_coordinator import print_receipt
    from scripts.ci_results import attach_visual_evidence

    receipt = attach_visual_evidence({
        "id": "check", "state": "success", "source_commit": "a" * 40,
        "run_id": 9, "selected_specs": ["chat.spec.ts"],
        "directory": str(tmp_path),
        "candidate_patch_url": "https://private.example.test/source",
    }, tmp_path)
    print_receipt(receipt)
    output = capsys.readouterr().out
    assert f"directory: {tmp_path}" in output
    assert f"ci_evidence: {tmp_path / 'ci-evidence.json'}" in output
    assert f"ci_evidence_command: python3 scripts/ci_evidence.py {tmp_path} --upload" in output
    assert "private.example.test" not in output


def test_failed_wait_exposes_recording_retrieval_without_changing_verdict(tmp_path, monkeypatch, capsys):
    import sys
    from scripts import ci_coordinator as coordinator

    queue = Queue(tmp_path / "queue.db")
    job = queue.enqueue("owner", "a" * 40, ["chat.spec.ts"])
    monkeypatch.setattr(coordinator, "canonical_root", lambda path: tmp_path)
    monkeypatch.setattr(coordinator, "Queue", lambda path: queue)
    # Evidence retrieval stays explicit, so missing artifacts cannot hide the
    # original failure and waiting does not consume extra GitHub calls.
    monkeypatch.setattr(coordinator, "GitHub", lambda root: (_ for _ in ()).throw(AssertionError("unexpected network access")))
    for state in ("failure", "cancelled"):
        monkeypatch.setattr(coordinator, "wait_for_job", lambda *a, **kw: {**job, "state": state, "run_id": 9})
        monkeypatch.setattr(sys, "argv", ["ci_coordinator.py", "wait", job["id"]])
        assert coordinator.main() == 1
        output = capsys.readouterr().out
        assert f"{job['id']}: {state}" in output
        assert f"result_command: python3 scripts/ci_coordinator.py result {job['id']}" in output

    monkeypatch.setattr(coordinator, "wait_for_job", lambda *a, **kw: {**job, "state": "cancelled", "run_id": None})
    assert coordinator.main() == 1
    assert "result_command:" not in capsys.readouterr().out


def test_set_wait_returns_once_when_all_final_or_at_first_failure():
    from scripts.ci_coordinator import wait_for_jobs

    class FakeQueue:
        def __init__(self, timeline):
            self.timeline, self.tick = timeline, 0

        def status(self, key):
            return [{"id": key, "state": self.timeline[key][min(self.tick, len(self.timeline[key]) - 1)]}]

    timeline = {"a": ["running", "failure"], "b": ["running", "running", "success"]}
    queue = FakeQueue(timeline)

    def advance(_seconds):
        queue.tick += 1

    rows = wait_for_jobs(queue, ["a", "b"], sleep=advance, clock=lambda: 0)
    assert [row["state"] for row in rows] == ["failure", "success"]
    assert queue.tick == 2

    queue = FakeQueue(timeline)
    rows = wait_for_jobs(queue, ["a", "b"], first_failure=True, sleep=advance, clock=lambda: 0)
    assert [row["state"] for row in rows] == ["failure", "running"]


def test_set_wait_prints_one_summary_with_failures_command(tmp_path, monkeypatch, capsys):
    import sys
    from scripts import ci_coordinator as coordinator

    queue = Queue(tmp_path / "queue.db")
    first = queue.enqueue("owner", "a" * 40, ["chat.spec.ts"])
    second = queue.enqueue("owner", "a" * 40, ["login.spec.ts"])
    monkeypatch.setattr(coordinator, "canonical_root", lambda path: tmp_path)
    monkeypatch.setattr(coordinator, "Queue", lambda path: queue)
    monkeypatch.setattr(coordinator, "GitHub", lambda root: (_ for _ in ()).throw(AssertionError("unexpected network access")))
    monkeypatch.setattr(
        coordinator, "wait_for_jobs",
        lambda *a, **kw: [{**first, "state": "failure", "run_id": 9}, {**second, "state": "cancelled", "run_id": None}],
    )
    monkeypatch.setattr(sys, "argv", ["ci_coordinator.py", "wait", first["id"], second["id"]])
    assert coordinator.main() == 1
    output = capsys.readouterr().out
    assert output.count("CI set:") == 1
    assert "1 cancelled, 1 failure" in output
    assert f"ci_coordinator.py failures {first['id']} {second['id']}" in output


def test_json_receipts_redact_presigned_candidate_url(capsys):
    from scripts.ci_coordinator import print_receipt

    print_receipt({"candidate_patch_url": "https://secret", "source": "a" * 40}, as_json=True)
    value = __import__("json").loads(capsys.readouterr().out)
    assert value["candidate_patch_url"] == "<redacted>"
    assert value["source"] == "a" * 40


def test_preparation_dispatch_uses_private_capability_ticket(tmp_path, monkeypatch):
    import sys
    import types

    queue = Queue(tmp_path / "queue.db")
    job = queue.enqueue(
        "owner",
        "a" * 40,
        [],
        "prepare",
        preparation={"key": "f" * 64, "harness_commit": "b" * 40},
    )
    signed = []
    ticket = '{"private":"capability-not-for-status"}'
    def dispatch_ticket(root, request):
        signed.append((root, request["id"]))
        return ticket
    monkeypatch.setitem(sys.modules, "scripts.ci_preparation_transport", types.SimpleNamespace(dispatch_ticket=dispatch_ticket))
    github = GitHub.__new__(GitHub)
    github.root = tmp_path
    github.repo = "example/repo"
    requests = []
    github.request = lambda endpoint, payload=None: requests.append(payload)
    github.dispatch(job)
    assert signed == [(tmp_path, job["id"])]
    assert requests[0]["inputs"]["preparation_transport"] == ticket
    assert requests[0]["inputs"]["harness_commit"] == "b" * 40
    assert all("preparation_transport" not in row for row in queue.status())


def test_private_transport_failure_is_before_intent_and_does_not_stop_queue(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db")
    producer = queue.enqueue(
        "owner",
        "a" * 40,
        [],
        "prepare",
        preparation={"key": "f" * 64, "harness_commit": "b" * 40},
    )
    light = queue.enqueue("other", "b" * 40, ["components/x.spec.ts"], "component")
    remote = Remote()
    def prepare_dispatch(job):
        if job["mode"] == "prepare":
            raise RuntimeError("do-not-log-private-capability")
        return job
    remote.prepare_dispatch = prepare_dispatch
    queue.tick(remote, 100)
    failed = queue.status(producer["id"])[0]
    assert failed["state"] == "failure"
    assert failed["sent"] is None
    assert "do-not-log" not in failed["error"]
    assert [job["id"] for job in remote.sent] == [light["id"]]


def test_unpublished_candidate_shares_private_preparation(tmp_path, monkeypatch):
    queue = Queue(tmp_path / "queue.db")
    candidate = {
        "source": "c" * 40, "base": "b" * 40, "tree": "d" * 40, "session": "owner",
        "patch_sha256": "e" * 64,
        "patch_url": "https://nbg1.your-objectstorage.com/private.patch?signature=test",
        "artifact_expires_at": (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1)).isoformat(),
    }
    monkeypatch.setattr(
        "scripts.ci_coordinator.subprocess.check_output",
        lambda *args, **kwargs: '{"groups":{"uploads":{"specs":[]}}}',
    )
    monkeypatch.setattr("scripts.ci_coordinator.harness_commit", lambda _: "a" * 40)
    jobs = enqueue_submission(
        queue, "owner", "c" * 40, ["first.spec.ts", "second.spec.ts"], "e2e",
        candidate=candidate, source_root=tmp_path, prepared_builds=True,
    )
    assert len(jobs) == 2
    assert len(queue.status()) == 3
    assert jobs[0]["preparation_id"] == jobs[1]["preparation_id"]
    producer = queue.status(jobs[0]["preparation_id"])[0]
    assert producer["mode"] == "prepare"
    assert all(job["candidate_patch_sha256"] == "e" * 64 for job in jobs)


def test_ordinary_e2es_do_not_depend_on_unverified_preparation(tmp_path):
    queue = Queue(tmp_path / "queue.db")
    jobs = enqueue_submission(
        queue, "owner", "a" * 40, ["first.spec.ts", "second.spec.ts"], "e2e",
        source_root=tmp_path,
    )
    assert len(jobs) == len(queue.status()) == 2
    assert all(not job["preparation_id"] and not job["preparation_key"] for job in jobs)


def test_prepared_canary_rejects_component_mode(tmp_path):
    import pytest

    queue = Queue(tmp_path / "queue.db")
    with pytest.raises(ValueError, match="Prepared builds"):
        enqueue_submission(
            queue, "owner", "a" * 40, ["components/one.spec.ts"], "component",
            source_root=tmp_path, prepared_builds=True,
        )


def test_four_slots_lend_idle_reservation_and_share_owners(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db", max_active=4)
    for n in range(6):
        queue.enqueue("bulk", "a" * 40, [f"{n}.spec.ts"])
    other = queue.enqueue("other", "a" * 40, ["other.spec.ts"])
    remote = Remote()
    queue.tick(remote, 100)
    assert len(remote.sent) == 4
    assert other["id"] in {job["id"] for job in remote.sent}
    fast = queue.enqueue("quick", "b" * 40, ["components/x.spec.ts"], "component")
    released = remote.sent[0]
    remote.visible = [dict(display_title=released["token"], status="completed", conclusion="success", id=7, html_url="https://example.test/7")]
    queue.tick(remote, 140)
    assert len(remote.sent) == 5
    assert remote.sent[-1]["id"] == fast["id"]


def test_default_twenty_slots_lend_idle_lightweight_reservation(tmp_path, monkeypatch):
    import json

    monkeypatch.delenv("OPENMATES_CI_MAX_ACTIVE", raising=False)
    monkeypatch.delenv("OPENMATES_CI_LIGHTWEIGHT_RESERVE", raising=False)
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db")
    assert (queue.max_active, queue.lightweight_reserve) == (20, 1)
    for n in range(22):
        queue.enqueue("bulk", "a" * 40, [f"bulk-{n}.spec.ts"])
    remote = Remote()
    queue.tick(remote, 100)
    assert len(remote.sent) == 20
    assert all(job["mode"] == "e2e" for job in remote.sent)

    fast = queue.enqueue("quick", "b" * 40, ["components/fast.spec.ts"], "component")
    released = remote.sent[0]
    remote.visible = [dict(display_title=released["token"], status="completed", conclusion="success", id=7, html_url="https://example.test/7")]
    queue.tick(remote, 140)
    assert len(remote.sent) == 21
    assert remote.sent[-1]["id"] == fast["id"]
    assert len([job for job in queue.status() if job["state"] == "queued"]) == 2
    with queue.connect() as db:
        assert json.loads(queue.metadata(db, "capacity")) == {
            "total": 20, "lightweight_reserved": 1, "active": 20,
            "external": 0, "selfhosted_total": 1, "selfhosted_active": 0,
            "selfhosted_external": 0,
        }


def test_environment_capacity_override_lends_reservation(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENMATES_CI_MAX_ACTIVE", "6")
    monkeypatch.setenv("OPENMATES_CI_LIGHTWEIGHT_RESERVE", "2")
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db")
    assert (queue.max_active, queue.lightweight_reserve) == (6, 2)
    for n in range(8):
        queue.enqueue("bulk", "a" * 40, [f"bulk-{n}.spec.ts"])
    remote = Remote()
    queue.tick(remote, 100)
    assert len(remote.sent) == 6
    for n in range(2):
        queue.enqueue("quick", "b" * 40, [f"components/fast-{n}.spec.ts"], "component")
    remote.visible = [dict(display_title=job["token"], status="completed", conclusion="success", id=number, html_url="https://example.test/7") for number, job in enumerate(remote.sent[:2], 1)]
    queue.tick(remote, 140)
    assert len(remote.sent) == 8
    assert all(job["mode"] == "component" for job in remote.sent[-2:])


def test_reopened_queue_adopts_higher_cap_without_resending_active_jobs(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENMATES_CI_MAX_ACTIVE", raising=False)
    monkeypatch.delenv("OPENMATES_CI_LIGHTWEIGHT_RESERVE", raising=False)
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    path = tmp_path / "queue.db"
    queue = Queue(path, max_active=4)
    for n in range(12):
        queue.enqueue("bulk", "a" * 40, [f"bulk-{n}.spec.ts"])
    remote = Remote()
    queue.tick(remote, 100)
    assert len(remote.sent) == 4
    before = {job["id"] for job in remote.sent}

    resumed = Queue(path)
    resumed.tick(remote, 140)
    assert len(remote.sent) == 12
    assert before.issubset({job["id"] for job in remote.sent})
    assert len({job["id"] for job in remote.sent}) == 12
    fast = resumed.enqueue("quick", "b" * 40, ["components/fast.spec.ts"], "component")
    released = remote.sent[0]
    remote.visible = [dict(display_title=released["token"], status="completed", conclusion="success", id=7, html_url="https://example.test/7")]
    resumed.tick(remote, 180)
    assert len(remote.sent) == 13
    assert remote.sent[-1]["id"] == fast["id"]


def test_supersession_preserves_other_owners_scopes_and_running_jobs(tmp_path):
    queue = Queue(tmp_path / "queue.db")
    old = queue.enqueue("owner", "a" * 40, ["x.spec.ts"])
    other = queue.enqueue("other", "a" * 40, ["x.spec.ts"])
    different = queue.enqueue("owner", "a" * 40, ["y.spec.ts"])
    running = queue.enqueue("owner", "b" * 40, ["x.spec.ts"])
    with queue.connect() as db:
        db.execute("UPDATE jobs SET state='running',sent=1 WHERE id=?", (running["id"],))
    new = enqueue_submission(queue, "owner", "c" * 40, ["x.spec.ts"], "e2e", supersede=True)[0]
    assert queue.status(old["id"])[0]["state"] == "cancelled"
    assert queue.status(running["id"])[0]["state"] == "running"
    assert all(queue.status(job["id"])[0]["state"] == "queued" for job in (other, different, new))


def test_preparation_gates_consumers_and_records_exact_run(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db")
    preparation = {
        "key": "f" * 64,
        "harness_commit": "b" * 40,
        "cli": True,
        "upload": False,
    }
    producer = queue.enqueue("owner", "a" * 40, [], "prepare", preparation=preparation)
    first = queue.enqueue("owner", "a" * 40, ["first.spec.ts"], preparation={**preparation, "id": producer["id"]})
    second = queue.enqueue("owner", "a" * 40, ["second.spec.ts"], preparation={**preparation, "id": producer["id"]})
    remote = Remote()
    queue.tick(remote, 100)
    assert [job["id"] for job in remote.sent] == [producer["id"]]
    assert queue.status(first["id"])[0]["phase"] == "waiting for preparation"
    remote.visible = [dict(display_title=producer["token"], status="completed", conclusion="success", id=42, html_url="https://example.test/42")]
    queue.tick(remote, 140)
    assert {job["id"] for job in remote.sent[1:]} == {first["id"], second["id"]}
    assert all(job["prepared_run_id"] == 42 for job in remote.sent[1:])


def test_failed_preparation_does_not_dispatch_or_credit_tests(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db")
    preparation = {"key": "f" * 64, "harness_commit": "b" * 40}
    producer = queue.enqueue("owner", "a" * 40, [], "prepare", preparation=preparation)
    child = queue.enqueue("owner", "a" * 40, ["x.spec.ts"], preparation={**preparation, "id": producer["id"]})
    remote = Remote()
    queue.tick(remote, 100)
    remote.visible = [dict(display_title=producer["token"], status="completed", conclusion="failure", id=42, html_url="https://example.test/42")]
    queue.tick(remote, 140)
    assert len(remote.sent) == 1
    assert queue.status(child["id"])[0]["state"] == "failure"


def test_pytest_exact_nodes_are_not_browser_paths(tmp_path):
    import pytest
    queue = Queue(tmp_path / "queue.db")
    node = "backend/tests/test_example.py::test_regression"
    assert __import__("json").loads(queue.enqueue("owner", "a" * 40, [node], "pytest")["specs"]) == [node]
    with pytest.raises(ValueError):
        queue.enqueue("owner", "a" * 40, ["../test_example.py"], "pytest")


def test_interleaved_submission_cannot_cancel_unattached_producer(tmp_path):
    queue = Queue(tmp_path / "queue.db")
    preparation = {"key": "f" * 64, "harness_commit": "b" * 40}
    producer = queue.enqueue("owner", "a" * 40, [], "prepare", preparation=preparation)
    enqueue_submission(queue, "owner", "b" * 40, ["other.spec.ts"], "e2e")
    child = queue.enqueue("owner", "a" * 40, ["x.spec.ts"], preparation={**preparation, "id": producer["id"]})
    assert queue.status(producer["id"])[0]["state"] == "queued"
    assert child["preparation_id"] == producer["id"]


def test_refreshing_candidate_url_retains_logical_request(tmp_path):
    queue = Queue(tmp_path / "queue.db")
    candidate = {
        "source": "c" * 40, "base": "b" * 40, "tree": "d" * 40, "session": "owner",
        "patch_sha256": "e" * 64,
        "patch_url": "https://nbg1.your-objectstorage.com/private.patch?signature=first",
        "artifact_expires_at": (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=1)).isoformat(),
    }
    first = queue.enqueue("owner", "c" * 40, ["x.spec.ts"], candidate=candidate)
    candidate["patch_url"] = "https://nbg1.your-objectstorage.com/private.patch?signature=refreshed"
    candidate["artifact_expires_at"] = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=2)).isoformat()
    second = queue.enqueue("owner", "c" * 40, ["x.spec.ts"], candidate=candidate)
    assert first["id"] == second["id"]
    assert second["candidate_patch_url"] == candidate["patch_url"]
    assert second["candidate_expires"] > first["candidate_expires"]


def test_uncertain_remote_reserves_capacity_but_not_lightweight_slot(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db", max_active=4)
    remote = Remote()
    uncertain = queue.enqueue("owner", "a" * 40, ["x.spec.ts"])
    with queue.connect() as db:
        db.execute("UPDATE jobs SET state='attention',sent=1 WHERE id=?", (uncertain["id"],))
    for n in range(4):
        queue.enqueue("bulk", "a" * 40, [f"bulk-{n}.spec.ts"])
    fast = queue.enqueue("quick", "b" * 40, ["components/x.spec.ts"], "component")
    queue.tick(remote, 100)
    assert len(remote.sent) == 3
    assert fast["id"] in {job["id"] for job in remote.sent}
    assert uncertain["id"] not in {job["id"] for job in remote.sent}


def test_owner_occupancy_deducts_external_hosted_jobs_and_selfhosted_is_separate(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db", max_active=12, max_selfhosted=1)
    remote = Remote()
    remote.account_occupancy = lambda tokens: {"hosted": 3, "selfhosted": 0}
    for n in range(14):
        queue.enqueue(f"owner-{n}", "a" * 40, [f"{n}.spec.ts"])
    target = queue.enqueue("capacity", "a" * 40, ["ordinary.spec.ts"])
    with queue.connect() as db:
        db.execute("UPDATE jobs SET specs=? WHERE id=?", ('["storage-capacity-target.spec.ts"]', target["id"]))
    queue.tick(remote, 100)
    assert len(remote.sent) == 10
    assert sum(job["mode"] == "e2e" and job["id"] != target["id"] for job in remote.sent) == 9
    assert target["id"] in {job["id"] for job in remote.sent}
    assert len({job["id"] for job in remote.sent}) == 10
    queue.tick(remote, 140)
    assert len(remote.sent) == 10


def _sent_with_occupancy(tmp_path, name, occupancy):
    queue = Queue(tmp_path / f"{name}.db", max_active=12, max_selfhosted=1)
    remote = Remote()
    remote.account_occupancy = lambda tokens: dict(occupancy)
    for n in range(14):
        queue.enqueue(f"owner-{n}", "a" * 40, [f"{n}.spec.ts"])
    queue.tick(remote, 100)
    return len(remote.sent)


def test_macos_jobs_waiting_in_githubs_queue_hold_no_linux_slot(tmp_path, monkeypatch):
    """22 Dec: 39 queued macOS jobs in another owner repo held every Linux slot for 80 min.

    GitHub runs at most max_macos (5) of them; the other 34 only wait and must not
    count against hosted capacity. The 5 running ones still do.
    """
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    backlog = _sent_with_occupancy(tmp_path, "backlog", {"hosted": 3 + 39, "selfhosted": 0, "macos": 39})
    running_only = _sent_with_occupancy(tmp_path, "running", {"hosted": 3 + 5, "selfhosted": 0, "macos": 5})
    assert backlog > 0
    assert backlog == running_only


def test_account_scan_runs_only_when_new_admission_is_ready(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    queue = Queue(tmp_path / "queue.db")
    remote = Remote()
    scans = []
    remote.account_occupancy = lambda tokens: (scans.append(tokens) or {"hosted": 2, "selfhosted": 0})
    queue.enqueue("one", "a" * 40, ["one.spec.ts"])
    queue.tick(remote, 100)
    assert len(scans) == 1
    queue.tick(remote, 250)
    assert len(scans) == 1
    queue.enqueue("two", "a" * 40, ["two.spec.ts"])
    queue.tick(remote, 300)
    assert len(scans) == 2
    assert len(remote.sent) == 2


def test_failed_occupancy_discovery_does_not_dispatch(tmp_path):
    queue = Queue(tmp_path / "queue.db")
    remote = Remote()
    remote.account_occupancy = lambda tokens: (_ for _ in ()).throw(GitHubError("discovery unavailable", 200))
    queue.enqueue("owner", "a" * 40, ["x.spec.ts"])
    queue.tick(remote, 100)
    assert remote.sent == []
    with queue.connect() as db:
        assert float(queue.metadata(db, "next_poll")) >= 200


def test_account_occupancy_counts_jobs_and_excludes_managed_runs():
    github = GitHub.__new__(GitHub)
    github.repo = "owner/current"
    calls = []

    def request(endpoint):
        calls.append(endpoint)
        if endpoint == "users/owner":
            return {"type": "User"}
        if endpoint.startswith("user/repos?"):
            return [{"full_name": "owner/current"}, {"full_name": "owner/other"}]
        if "created=%3E%3D" in endpoint:
            if endpoint.startswith("repos/owner/current/"):
                return {"total_count": 1, "workflow_runs": [{"id": 1, "status": "in_progress", "display_title": "managed-token"}]}
            return {"total_count": 1, "workflow_runs": [{"id": 2, "status": "in_progress", "display_title": "other workflow"}]}
        if endpoint == "repos/owner/other/actions/runs/2/jobs?per_page=100":
            return {"total_count": 2, "jobs": [
                {"status": "in_progress", "labels": ["ubuntu-latest"]},
                {"status": "queued", "labels": ["self-hosted", "openmates-capacity"]},
            ]}
        raise AssertionError(endpoint)

    github.request = request
    assert github.account_occupancy({"managed-token"}) == {"hosted": 1, "selfhosted": 1}
    assert not any("runs/1/jobs" in endpoint for endpoint in calls)


def test_hosted_entitlement_requires_explicit_validated_upgrade(tmp_path, monkeypatch):
    import pytest

    monkeypatch.delenv("OPENMATES_CI_HOSTED_ENTITLEMENT", raising=False)
    with pytest.raises(ValueError, match="hosted entitlement"):
        Queue(tmp_path / "invalid.db", max_active=40)
    upgraded = Queue(tmp_path / "upgraded.db", max_active=40, hosted_entitlement=40)
    assert upgraded.max_active == upgraded.hosted_entitlement == 40


def test_owner_discovery_fails_closed_when_inventory_exceeds_bound():
    import pytest

    github = GitHub.__new__(GitHub)
    github.repo = "owner/current"
    github.request = lambda endpoint: (
        {"type": "User"} if endpoint == "users/owner" else
        [{"full_name": "owner/current"}] * 100
    )
    with pytest.raises(ValueError, match="100 repositories"):
        github.account_occupancy(set())


def test_fifty_eight_repo_inventory_uses_one_recent_run_query_each():
    github = GitHub.__new__(GitHub)
    github.repo = "owner/current"
    calls = []
    repos = [{"full_name": "owner/current"}] + [
        {"full_name": f"owner/repo-{n}"} for n in range(57)
    ]

    def request(endpoint):
        calls.append(endpoint)
        if endpoint == "users/owner":
            return {"type": "User"}
        if endpoint.startswith("user/repos?"):
            return repos
        if "created=%3E%3D" in endpoint:
            return {"total_count": 0, "workflow_runs": []}
        raise AssertionError(endpoint)

    github.request = request
    assert github.account_occupancy(set()) == {"hosted": 0, "selfhosted": 0}
    assert len(calls) == 60


def test_busy_repo_falls_back_to_all_active_statuses_for_old_run():
    github = GitHub.__new__(GitHub)
    github.repo = "owner/current"
    statuses = []

    def request(endpoint):
        if endpoint == "users/owner":
            return {"type": "User"}
        if endpoint.startswith("user/repos?"):
            return [{"full_name": "owner/current"}]
        if "created=%3E%3D" in endpoint:
            return {"total_count": 101, "workflow_runs": [{"id": n, "status": "completed"} for n in range(100)]}
        if "status=" in endpoint:
            status = endpoint.split("status=", 1)[1].split("&", 1)[0]
            statuses.append(status)
            return {"total_count": 1 if status == "in_progress" else 0,
                    "workflow_runs": [{"id": 1000, "status": status}] if status == "in_progress" else []}
        if endpoint.endswith("runs/1000/jobs?per_page=100"):
            return {"total_count": 1, "jobs": [{"status": "in_progress", "labels": ["ubuntu-latest"]}]}
        raise AssertionError(endpoint)

    github.request = request
    assert github.account_occupancy(set()) == {"hosted": 1, "selfhosted": 0}
    assert set(statuses) == {"in_progress", "queued", "waiting", "pending", "requested"}


def test_account_discovery_obeys_serialized_rate_reserve(tmp_path):
    queue = Queue(tmp_path / "queue.db")
    queue.enqueue("owner", "a" * 40, ["x.spec.ts"])
    remote = Remote()
    remote.remaining = 100 + 80 + 2 * queue.max_active + 1
    remote.account_occupancy = lambda tokens: (_ for _ in ()).throw(AssertionError("must not discover below reserve"))
    queue.tick(remote, 100)
    assert remote.sent == []


def test_submit_classifies_only_exact_source_manifest(tmp_path, monkeypatch):
    import json
    import subprocess

    from scripts.ci_coordinator import partition_source_specs
    from scripts.ci_coverage import partition

    source = "c" * 40
    candidate_manifest = {
        "groups": {"candidate": {"execution": "e2e", "specs": ["candidate-only.spec.ts"]}},
        "holds": {"local-only.spec.ts": {"next_action": "Candidate says held"}},
    }

    def git_show(command, **kwargs):
        assert command == ["git", "show", f"{source}:scripts/ci_coverage_manifest.json"]
        assert kwargs == {"cwd": tmp_path, "text": True,
                          "stderr": subprocess.DEVNULL, "timeout": 10}
        return json.dumps(candidate_manifest)

    monkeypatch.setattr("scripts.ci_coordinator.subprocess.check_output", git_show)
    assert partition(["cli-recovery-discovery.spec.ts"])[0] == ["cli-recovery-discovery.spec.ts"]
    supported, held = partition_source_specs(
        ["candidate-only.spec.ts", "cli-recovery-discovery.spec.ts",
         "tasks-flow.spec.ts", "security-reporting-email-proof.spec.ts", "local-only.spec.ts"],
        source, tmp_path,
    )
    assert supported == ["candidate-only.spec.ts", "tasks-flow.spec.ts",
                         "security-reporting-email-proof.spec.ts"]
    assert held["cli-recovery-discovery.spec.ts"] == "New spec requires dependency classification before dispatch"
    assert held["local-only.spec.ts"] == "Candidate says held"


def test_source_coverage_manifest_rejects_missing_or_malformed_source(tmp_path, monkeypatch):
    import json
    import subprocess
    import pytest

    from scripts.ci_coordinator import partition_source_specs

    for response in (
        subprocess.CalledProcessError(128, ["git", "show"]),
        "{broken json",
        json.dumps({"groups": []}),
        json.dumps({"groups": {"bad": {"execution": "e2e", "specs": "candidate-only.spec.ts"}}}),
    ):
        def git_show(*_args, **_kwargs):
            if isinstance(response, Exception):
                raise response
            return response

        monkeypatch.setattr("scripts.ci_coordinator.subprocess.check_output", git_show)
        with pytest.raises(RuntimeError, match="Source coverage manifest unavailable or malformed"):
            partition_source_specs(["candidate-only.spec.ts"], "c" * 40, tmp_path)


def test_text_receipts_still_print_legacy_evidence_keys(capsys):
    from scripts.ci_coordinator import print_receipt

    print_receipt({
        "id": "check", "state": "success",
        "codex_evidence": "/results/codex-evidence.json",
        "codex_evidence_command": "python3 scripts/ci_evidence.py /results --upload",
    })
    output = capsys.readouterr().out
    assert "codex_evidence: /results/codex-evidence.json" in output
    assert "codex_evidence_command: python3 scripts/ci_evidence.py /results --upload" in output


def _daily_queue(tmp_path, monkeypatch, **kwargs):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    return Queue(tmp_path / "queue.db", **kwargs)


def test_daily_owner_is_capped_with_idle_capacity(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENMATES_CI_DAILY_MAX_ACTIVE", raising=False)
    queue = _daily_queue(tmp_path, monkeypatch)
    assert queue.daily_max_active == 6
    for n in range(12):
        queue.enqueue("daily", "a" * 40, [f"daily-{n}.spec.ts"])
    remote = Remote()
    queue.tick(remote, 100)
    assert len(remote.sent) == 6
    queue.tick(remote, 101)
    assert len(remote.sent) == 6


def test_other_owners_still_get_slots_beside_capped_daily(tmp_path, monkeypatch):
    monkeypatch.delenv("OPENMATES_CI_DAILY_MAX_ACTIVE", raising=False)
    queue = _daily_queue(tmp_path, monkeypatch)
    for n in range(12):
        queue.enqueue("daily", "a" * 40, [f"daily-{n}.spec.ts"])
    for n in range(20):
        queue.enqueue("dev", "b" * 40, [f"dev-{n}.spec.ts"])
    remote = Remote()
    queue.tick(remote, 100)
    owners = [job["owner"] for job in remote.sent]
    assert owners.count("daily") == 6
    assert owners.count("dev") == 14  # remaining capacity, reserve lent


def test_environment_overrides_daily_cap(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENMATES_CI_DAILY_MAX_ACTIVE", "2")
    queue = _daily_queue(tmp_path, monkeypatch)
    assert queue.daily_max_active == 2
    for n in range(5):
        queue.enqueue("daily", "a" * 40, [f"daily-{n}.spec.ts"])
    remote = Remote()
    queue.tick(remote, 100)
    assert len(remote.sent) == 2


def test_daily_cap_is_larger_overnight_and_shrinks_in_the_morning(tmp_path, monkeypatch):
    from datetime import datetime, timezone

    monkeypatch.delenv("OPENMATES_CI_DAILY_MAX_ACTIVE", raising=False)
    monkeypatch.delenv("OPENMATES_CI_DAILY_NIGHT_MAX_ACTIVE", raising=False)
    queue = _daily_queue(tmp_path, monkeypatch)
    night = datetime(2026, 11, 13, 3, 5, tzinfo=timezone.utc).timestamp()
    morning = datetime(2026, 11, 13, 7, 0, tzinfo=timezone.utc).timestamp()
    assert queue.daily_cap(night) == 14
    assert queue.daily_cap(morning) == 6
    for n in range(30):
        queue.enqueue("daily", "a" * 40, [f"daily-{n}.spec.ts"])
    other = queue.enqueue("dev", "b" * 40, ["dev.spec.ts"])
    remote = Remote()
    queue.tick(remote, night)
    sent = [job["owner"] for job in remote.sent]
    assert sent.count("daily") == 14
    assert "dev" in sent  # the night cap still leaves slots for chats
    assert other["owner"] == "dev"


def test_cancel_owner_only_cancels_undispatched_jobs_of_that_owner(tmp_path, monkeypatch):
    queue = _daily_queue(tmp_path, monkeypatch, daily_max_active=1)
    for n in range(3):
        queue.enqueue("daily", "a" * 40, [f"daily-{n}.spec.ts"])
    other = queue.enqueue("dev", "b" * 40, ["dev.spec.ts"])
    remote = Remote()
    queue.tick(remote, 100)
    sent_daily = [job for job in remote.sent if job["owner"] == "daily"]
    assert len(sent_daily) == 1
    result = queue.cancel_owner("daily", "daily batch disabled")
    assert result["cancelled_queued"] == 2
    assert [job["id"] for job in result["active"]] == [sent_daily[0]["id"]]
    states = {job["id"]: job["state"] for job in queue.status()}
    assert states[sent_daily[0]["id"]] != "cancelled"
    assert states[other["id"]] != "cancelled"


def test_rust_check_admits_all_and_crate_targets(tmp_path):
    import json

    queue = Queue(tmp_path / "queue.db")
    for target in ("all", "openmates-sdk", "openmates-sdk::chat::tests::round_trip"):
        jobs = enqueue_submission(queue, "owner", "a" * 40, [target], "rust-check")
        assert [json.loads(job["specs"]) for job in jobs] == [[target]]


def test_rust_check_refuses_bad_targets_and_extras(tmp_path):
    import pytest

    queue = Queue(tmp_path / "queue.db")
    for bad in (
        [],
        ["all", "openmates-sdk"],
        ["../x"],
        ["Bad_Crate"],
        ["openmates-sdk::a b"],
        ["openmates-sdk::"],
        ["openmates-sdk; rm"],
        ["x.spec.ts"],
    ):
        with pytest.raises(ValueError):
            enqueue_submission(queue, "owner", "a" * 40, bad, "rust-check")
    with pytest.raises(ValueError):
        enqueue_submission(
            queue, "owner", "a" * 40, ["all"], "rust-check", case_title="x"
        )
    with pytest.raises(ValueError):
        enqueue_submission(
            queue, "owner", "a" * 40, ["all"], "rust-check", runtime_seed_job="j"
        )


def test_rust_check_is_lightweight_hosted():
    from scripts.ci_coordinator import LIGHTWEIGHT_MODES, runner_class

    assert "rust-check" in LIGHTWEIGHT_MODES
    assert runner_class({"specs": '["all"]'}) == "hosted"


def test_rust_check_plan_matches_rust_workflow_exclusions():
    from scripts.ci_rust_check import plan

    commands = dict(plan("all"))
    assert list(commands) == [
        "workspace test",
        "openmates sdk-only check",
        "browser-bindings wasm32 check",
    ]
    assert commands["workspace test"] == [
        "cargo", "test", "--workspace", "--locked", "--no-fail-fast", "--lib", "--bins", "--tests",
    ]
    assert "--no-default-features" in commands["openmates sdk-only check"]
    assert "wasm32-unknown-unknown" in commands["browser-bindings wasm32 check"]
    ((_, single),) = plan("openmates-sdk::chat::tests")
    assert single[:4] == ["cargo", "test", "-p", "openmates-sdk"]
    assert single[-2:] == ["--", "chat::tests"]
    # The SDK is tested with the features the CLI ships, or the host modules never compile.
    assert single[single.index("--features") + 1] == "workflow-yaml"
    ((_, other),) = plan("openmates")
    assert "--features" not in other


def test_rust_check_receipt_shows_first_failures_concisely():
    from scripts.ci_coordinator import rust_check_failures

    row = {
        "report": {
            "runtime_profile": "rust-check",
            "results": [
                {"suite": "rust-check:a", "exit_code": 0, "seconds": 3.0},
                {
                    "suite": "rust-check:b",
                    "exit_code": 101,
                    "seconds": 9.5,
                    "failures": [f"line {n}" for n in range(30)],
                },
            ],
        }
    }
    lines = rust_check_failures(row)
    assert lines[0] == "rust-check:a: passed in 3.0s"
    assert lines[1] == "rust-check:b: FAILED (101) in 9.5s"
    assert lines[2] == "| line 0" and len(lines) == 2 + 12
    assert rust_check_failures({"report": {"runtime_profile": "e2e"}}) == []


def test_vitest_accepts_exact_test_file_filters(tmp_path):
    import json

    queue = Queue(tmp_path / "queue.db")
    path = "frontend/packages/ui/src/services/foo.test.ts"
    jobs = enqueue_submission(queue, "owner", "a" * 40, [path], "vitest")
    assert [json.loads(job["specs"]) for job in jobs] == [[path]]


def _attention_job(tmp_path, sent=100):
    q = Queue(tmp_path / "queue.db", max_active=4)
    job = q.enqueue("owner", "a" * 40, ["x.spec.ts"])
    with q.connect() as db:
        db.execute(
            "UPDATE jobs SET state='attention',sent=? WHERE id=?", (sent, job["id"])
        )
    return q, job


def test_attention_job_without_remote_run_is_released_after_window(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    q, job = _attention_job(tmp_path)
    remote = Remote()
    q.tick(remote, 100 + 3600)
    assert q.status(job["id"])[0]["state"] == "attention"
    q.tick(remote, 100 + 7 * 3600)
    row = q.status(job["id"])[0]
    assert row["state"] == "failure"
    assert "released after remote reconciliation" in row["error"]
    assert not remote.sent


def test_attention_job_whose_run_appears_is_adopted(tmp_path, monkeypatch):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    q, job = _attention_job(tmp_path)
    full = q.status(job["id"])[0]
    remote = Remote()
    remote.visible = [
        dict(
            display_title=full["token"],
            status="completed",
            conclusion="success",
            id=9,
            html_url="https://example.test/9",
        )
    ]
    q.tick(remote, 100 + 7 * 3600)
    assert q.status(job["id"])[0]["state"] == "success"


def test_release_attention_refuses_when_run_exists_and_releases_otherwise(tmp_path):
    q, job = _attention_job(tmp_path)
    token = q.status(job["id"])[0]["token"]
    remote = Remote()
    remote.visible = [dict(display_title=token, status="queued", id=3, html_url="u")]
    with pytest.raises(ValueError, match="remote run exists"):
        q.release_attention(remote, job["id"], "operator")
    assert q.status(job["id"])[0]["state"] == "attention"
    remote.visible = []
    assert q.release_attention(remote, job["id"], "operator")["state"] == "failure"
    with pytest.raises(ValueError, match="attention"):
        q.release_attention(remote, job["id"], "operator")


def test_web_rust_core_is_e2e_or_component_only_distinct_and_dispatched(tmp_path):
    q = Queue(tmp_path / "queue.db")
    ordinary = q.enqueue("a", "a" * 40, ["x.spec.ts"])
    rust = q.enqueue("a", "a" * 40, ["x.spec.ts"], web_rust_core=True)
    assert ordinary["id"] != rust["id"]
    assert not ordinary["web_rust_core"] and rust["web_rust_core"] == 1
    assert q.enqueue("a", "a" * 40, ["x.spec.ts"], web_rust_core=True)["id"] == rust["id"]
    with pytest.raises(ValueError, match="requires --mode e2e or component"):
        q.enqueue("a", "a" * 40, ["x.spec.ts"], mode="pytest", web_rust_core=True)
    with pytest.raises(ValueError, match="requires --mode e2e or component"):
        enqueue_submission(q, "a", "a" * 40, ["x.spec.ts"], "visual-smoke", web_rust_core=True)
    component = q.enqueue("a", "a" * 40, ["components/x.spec.ts"], mode="component", web_rust_core=True)
    assert component["web_rust_core"] == 1
    github = GitHub.__new__(GitHub)
    github.repo = "example/repo"
    requests = []
    github.request = lambda endpoint, payload=None: requests.append(payload)
    github.dispatch(rust)
    github.dispatch(ordinary)
    github.dispatch(component)
    assert requests[0]["inputs"]["web_rust_core"] == "true"
    assert "web_rust_core" not in requests[1]["inputs"]
    assert requests[2]["inputs"]["web_rust_core"] == "true"
    assert requests[2]["inputs"]["mode"] == "component"


def test_web_rust_core_supersede_keeps_flag_variants_separate(tmp_path):
    q = Queue(tmp_path / "queue.db")
    plain = q.enqueue("a", "a" * 40, ["x.spec.ts"])
    rust = q.enqueue("a", "a" * 40, ["x.spec.ts"], web_rust_core=True)
    newer = q.enqueue("a", "b" * 40, ["x.spec.ts"], web_rust_core=True)
    assert q.supersede_pending(newer) == 1
    states = {r["id"]: r["state"] for r in q.status()}
    assert states[rust["id"]] == "cancelled" and states[plain["id"]] == "queued"


# contract-test: supporting surface=cli assertions=test-orchestration.candidate.isolated-and-source-bound
def test_new_benchmark_generation_preserves_its_baseline(tmp_path):
    queue = Queue(tmp_path / "queue.db")
    spec = ["real-inference-warm-project-edit.spec.ts"]
    baseline, = enqueue_submission(queue, "owner", "a" * 40, spec, "e2e")
    candidate, = enqueue_submission(queue, "owner", "b" * 40, spec, "e2e")
    assert baseline["id"] != candidate["id"]
    assert {row["state"] for row in queue.status()} == {"queued"}


def test_apple_test_lanes_need_no_separate_compile_job(tmp_path):
    # Each Apple test job compiles first (all Swift errors listed) and tests on that build.
    queue = Queue(tmp_path / "queue.db")
    source = "a" * 40
    assert queue.enqueue("owner", source, ["OpenMatesTests/A"], mode="apple-unit")["id"]
    assert queue.enqueue("owner", source, ["OpenMatesUITests/A"], mode="apple-ui")["id"]
    assert queue.enqueue("owner", source, ["all"], mode="apple-build")["id"]


class E2BRemote(Remote):
    repo = "example/repo"

    def __init__(self, supported=True):
        super().__init__()
        self.supported = supported
        self.deleted = []

    def supports_runner_label(self):
        return self.supported

    def delete_runner(self, runner_id):
        self.deleted.append(runner_id)


class FakeE2B:
    OVERFLOW_MODES = frozenset({"component", "pytest", "e2e"})

    def __init__(self, free=True, accept=True, enabled=True):
        self.free = free
        self.accept = accept
        self.enabled = enabled
        self.started = []

    def overflow_enabled(self):
        return self.enabled

    def available(self):
        return self.free

    def start(self, repo, token, timeout_minutes, root, *, mode="", specs=None, owner="", source=""):
        self.started.append((repo, token, timeout_minutes))
        self.meta = {"mode": mode, "specs": specs}
        if not self.accept:
            return None
        return {
            "label": "e2b-" + token[:8],
            "runner_id": 77,
            "runner_name": "e2b-runner-1",
            "sandbox_id": "sbx",
            "state_file": "/tmp/state",
        }


def _overflow_queue(tmp_path, monkeypatch, fake, owner="dev", mode="component", max_active=1, spec="y.spec.ts"):
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    monkeypatch.setattr("scripts.ci_coordinator.e2b_module", lambda: fake)
    q = Queue(tmp_path / "queue.db", max_active=max_active, lightweight_reserve=0)
    q.enqueue("filler", "a" * 40, ["x.spec.ts"], mode="component")
    q.enqueue(owner, "a" * 40, [spec], mode=mode)
    return q


# contract-test: tooling
def test_overflow_uses_e2b_only_when_hosted_is_full_and_slot_free(tmp_path, monkeypatch):
    fake = FakeE2B()
    q = _overflow_queue(tmp_path, monkeypatch, fake)
    remote = E2BRemote()
    q.tick(remote, 100)
    assert len(remote.sent) == 2 and not remote.sent[0].get("e2b_runner")
    sent = remote.sent[1]
    assert json_label(sent) == "e2b-" + sent["token"][:8]
    assert len(fake.started) == 1
    assert fake.started[0][2] == 60
    row = q.status(sent["id"])[0]
    assert row["state"] == "submitted"


def json_label(job):
    import json

    return json.loads(job["e2b_runner"])["label"]


# contract-test: tooling
def test_no_overflow_while_hosted_capacity_is_free(tmp_path, monkeypatch):
    fake = FakeE2B()
    q = _overflow_queue(tmp_path, monkeypatch, fake, max_active=5)
    remote = E2BRemote()
    q.tick(remote, 100)
    assert len(remote.sent) == 2 and fake.started == []
    assert all(not job.get("e2b_runner") for job in remote.sent)


def test_e2b_first_uses_e2b_when_hosted_capacity_is_free(tmp_path, monkeypatch):
    monkeypatch.setenv("OPENMATES_CI_PREFER_E2B", "1")
    fake = FakeE2B()
    queue = _overflow_queue(tmp_path, monkeypatch, fake, max_active=5)
    remote = E2BRemote()
    queue.tick(remote, 100)
    assert len(remote.sent) == len(fake.started) == 2
    assert all(job.get("e2b_runner") for job in remote.sent)


# contract-test: tooling
@pytest.mark.parametrize("fake", [FakeE2B(free=False), FakeE2B(accept=False)])
def test_refused_e2b_leaves_job_queued_for_github(tmp_path, monkeypatch, fake):
    q = _overflow_queue(tmp_path, monkeypatch, fake)
    remote = E2BRemote()
    q.tick(remote, 100)
    assert len(remote.sent) == 1
    assert [r["state"] for r in q.status(None)].count("queued") == 1


# contract-test: tooling
def test_no_automatic_overflow_while_switch_is_off(tmp_path, monkeypatch):
    fake = FakeE2B(enabled=False)
    q = _overflow_queue(tmp_path, monkeypatch, fake)
    remote = E2BRemote()
    q.tick(remote, 100)
    assert fake.started == []
    assert [r["state"] for r in q.status(None)].count("queued") == 1


# contract-test: tooling
def test_daily_owner_and_unsupported_modes_never_overflow(tmp_path, monkeypatch):
    fake = FakeE2B()
    q = _overflow_queue(tmp_path, monkeypatch, fake, owner="daily")
    remote = E2BRemote()
    q.tick(remote, 100)
    assert fake.started == [] and len(remote.sent) == 1
    fake2 = FakeE2B()
    q2 = _overflow_queue(
        tmp_path / "b", monkeypatch, fake2, mode="vitest", spec="frontend/packages/ui/src/a.test.ts"
    )
    q2.tick(E2BRemote(), 100)
    assert fake2.started == []


# contract-test: tooling
def test_e2e_overflows_only_after_its_preparation_succeeded(tmp_path, monkeypatch):
    import sqlite3

    fake = FakeE2B()
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    monkeypatch.setattr("scripts.ci_coordinator.e2b_module", lambda: fake)
    q = Queue(tmp_path / "queue.db", max_active=1, lightweight_reserve=0)
    q.enqueue("filler", "a" * 40, ["x.spec.ts"], mode="component")
    preparation = {"key": "f" * 64, "harness_commit": "b" * 40, "cli": True, "upload": False}
    producer = q.enqueue("dev", "a" * 40, [], "prepare", preparation=preparation)
    consumer = q.enqueue("dev", "a" * 40, ["first.spec.ts"], preparation={**preparation, "id": producer["id"]})
    remote = E2BRemote()
    q.tick(remote, 100)
    assert fake.started == []
    assert q.status(consumer["id"])[0]["phase"] == "waiting for preparation"
    with sqlite3.connect(tmp_path / "queue.db") as db:
        db.execute("UPDATE jobs SET state='success',run_id=42 WHERE id=?", (producer["id"],))
    q.tick(remote, 200)
    assert len(fake.started) == 1
    assert fake.meta == {"mode": "e2e", "specs": ["first.spec.ts"]}
    sent = [job for job in remote.sent if job["id"] == consumer["id"]]
    assert sent and sent[0]["prepared_run_id"] == 42 and sent[0].get("e2b_runner")


# contract-test: tooling
def test_overflow_requires_harness_workflow_input(tmp_path, monkeypatch):
    fake = FakeE2B()
    q = _overflow_queue(tmp_path, monkeypatch, fake)
    remote = E2BRemote(supported=False)
    q.tick(remote, 100)
    assert fake.started == [] and len(remote.sent) == 1


# contract-test: tooling
def test_forced_e2b_runs_regardless_of_hosted_capacity(tmp_path, monkeypatch):
    fake = FakeE2B()
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    monkeypatch.setattr("scripts.ci_coordinator.e2b_module", lambda: fake)
    q = Queue(tmp_path / "queue.db", max_active=5, lightweight_reserve=0)
    q.enqueue("dev", "a" * 40, ["z.spec.ts"], mode="e2e", force_e2b=True)
    remote = E2BRemote()
    remote.account_occupancy = lambda _: pytest.fail("explicit E2B waited for hosted occupancy")
    q.tick(remote, 100)
    assert len(remote.sent) == 1 and json_label(remote.sent[0])
    with pytest.raises(ValueError):
        q.enqueue("dev", "a" * 40, ["z.spec.ts"], mode="vitest", force_e2b=True)


# contract-test: tooling
def test_failed_e2b_dispatch_deletes_runner_registration(tmp_path, monkeypatch):
    fake = FakeE2B()
    q = _overflow_queue(tmp_path, monkeypatch, fake)
    remote = E2BRemote()

    original = remote.dispatch

    def dispatch(job):
        original(job)
        if job.get("e2b_runner"):
            raise GitHubError("boom", 100)

    remote.dispatch = dispatch
    q.tick(remote, 100)
    assert remote.deleted == [77]


# contract-test: tooling
def test_e2b_runner_outlives_the_workflow_timeout():
    assert e2b_timeout_minutes({"web_rust_core": 1}) == 90
    assert e2b_timeout_minutes({"web_rust_core": 0}) == 60
    assert e2b_timeout_minutes({"mode": "selfhost", "web_rust_core": 0}) == 120
    assert e2b_timeout_minutes({"mode": "e2e", "web_rust_core": 0}) == 60


def _prepared_rust_core_submission(tmp_path, monkeypatch, owner_switch, **kwargs):
    import json as _json

    switch = tmp_path / "speedups.json"
    switch.write_text(_json.dumps({"owners": owner_switch}))
    monkeypatch.setenv("OPENMATES_CI_SPEEDUPS_FILE", str(switch))
    monkeypatch.setattr(
        "scripts.ci_coordinator.subprocess.check_output",
        lambda *args, **kw: '{"groups":{"uploads":{"specs":[]}}}',
    )
    monkeypatch.setattr("scripts.ci_coordinator.harness_commit", lambda _: "a" * 40)
    queue = Queue(tmp_path / "queue.db")
    jobs = enqueue_submission(
        queue, "owner", "c" * 40, ["first.spec.ts"], "e2e",
        source_root=tmp_path, prepared_builds=True, **kwargs,
    )
    return queue, jobs, queue.status(jobs[0]["preparation_id"])[0]


def test_prepared_rust_core_owner_gets_key_bit_and_rust_core_producer(tmp_path, monkeypatch):
    from scripts.ci_coordinator import _speedups_input

    queue, jobs, producer = _prepared_rust_core_submission(
        tmp_path, monkeypatch, {"owner": ["prepared-rust-core"]}, web_rust_core=True
    )
    assert producer["web_rust_core"] == 1
    assert jobs[0]["web_rust_core"] == 1
    assert jobs[0]["preparation_key"] == producer["preparation_key"]
    assert _speedups_input(producer) == {"ci_speedups": "prepared-rust-core"}
    assert _speedups_input(jobs[0]) == {"ci_speedups": "prepared-rust-core"}


def test_prepared_rust_core_off_owner_is_unchanged(tmp_path, monkeypatch):
    from scripts.ci_artifacts import preparation_key
    from scripts.ci_coordinator import _speedups_input

    _, jobs, producer = _prepared_rust_core_submission(
        tmp_path, monkeypatch, {}, web_rust_core=True
    )
    assert producer["web_rust_core"] == 0
    assert producer["preparation_key"] == preparation_key(
        "c" * 40, include_cli=True, include_upload=False
    )
    assert _speedups_input(producer) == {} and _speedups_input(jobs[0]) == {}


def test_prepared_rust_core_switch_change_after_submit_cannot_mismatch(tmp_path, monkeypatch):
    import json as _json
    from scripts.ci_coordinator import _speedups_input

    _, jobs, producer = _prepared_rust_core_submission(
        tmp_path, monkeypatch, {}, web_rust_core=True
    )
    (tmp_path / "speedups.json").write_text(
        _json.dumps({"owners": {"owner": ["prepared-rust-core", "wasm-cache"]}})
    )
    # Key has no bit, so the speedup is withheld even though the owner now has it.
    assert _speedups_input(producer) == {"ci_speedups": "wasm-cache"}
    assert _speedups_input(jobs[0]) == {"ci_speedups": "wasm-cache"}


def test_prepared_rust_core_key_bit_wins_when_dispatch_sees_switch_off(tmp_path, monkeypatch):
    """Canary 22 Nov: submit read a worktree switch file, the daemon read none."""
    from scripts.ci_coordinator import _speedups_input

    _, jobs, producer = _prepared_rust_core_submission(
        tmp_path, monkeypatch, {"owner": ["prepared-rust-core"]}, web_rust_core=True
    )
    (tmp_path / "speedups.json").write_text("{}")
    assert _speedups_input(producer) == {"ci_speedups": "prepared-rust-core"}
    assert _speedups_input(jobs[0]) == {"ci_speedups": "prepared-rust-core"}


def test_speedup_switch_lives_in_the_main_checkout(monkeypatch):
    from scripts import ci_speedups

    monkeypatch.delenv("OPENMATES_CI_SPEEDUPS_FILE", raising=False)
    assert ".openmates-agent-worktrees" not in str(ci_speedups.switch_path())


def test_prepared_rust_core_never_shares_preparation_with_off_key(tmp_path, monkeypatch):
    import json as _json

    queue, jobs, producer = _prepared_rust_core_submission(
        tmp_path, monkeypatch, {"owner": ["prepared-rust-core"]}, web_rust_core=True
    )
    (tmp_path / "speedups.json").write_text(_json.dumps({}))
    again = enqueue_submission(
        queue, "owner", "c" * 40, ["second.spec.ts"], "e2e",
        source_root=tmp_path, prepared_builds=True, web_rust_core=True,
    )
    assert again[0]["preparation_id"] != producer["id"]
    assert again[0]["preparation_key"] != producer["preparation_key"]


def test_apple_run_github_dropped_before_start_is_queued_again(tmp_path, monkeypatch):
    """Owner, 23 Dec 2026: a Mac job GitHub cancels before a runner takes it is resubmitted."""
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    q = Queue(tmp_path / "queue.db", max_active=4, lightweight_reserve=0)
    remote = Remote()
    remote.repo = "example/repo"
    dropped = {"jobs": [{"labels": ["macos-26"], "conclusion": "cancelled", "runner_name": None, "steps": []}]}
    ran = {"jobs": [{"labels": ["macos-26"], "conclusion": "failure", "runner_name": "GitHub Actions 7",
                     "steps": [{"conclusion": "failure"}]}]}
    answers = [dropped, ran]
    remote.request = lambda endpoint: answers.pop(0)
    remote.dispatch = lambda job: remote.sent.append(job) or True
    job = q.enqueue("owner", "a" * 40, ["OpenMatesTests"], mode="apple-unit")
    q.tick(remote, 100)
    first = dict(remote.sent[-1])
    remote.visible = [dict(display_title=first["token"], status="completed", conclusion="cancelled", id=7,
                           html_url="https://example.test/7")]
    q.tick(remote, 140)
    row = next(r for r in q.status() if r["id"] == job["id"])
    assert row["mac_drops"] == 1 and row["token"] != first["token"] and row["state"] in ("queued", "submitted")
    q.tick(remote, 200)
    second = remote.sent[-1]
    assert second["token"] != first["token"]
    remote.visible = [dict(display_title=second["token"], status="completed", conclusion="failure", id=8,
                           html_url="https://example.test/8")]
    q.tick(remote, 260)
    row = next(r for r in q.status() if r["id"] == job["id"])
    assert row["state"] == "failure"  # a real failure with a runner is reported, not retried


def test_hosted_linux_off_a_linux_job_never_falls_back_to_github_hosted(tmp_path, monkeypatch):
    """Owner, 23 Dec 2026: without an E2B runner a Linux job waits and says so."""
    monkeypatch.setattr("scripts.ci_coordinator.time.sleep", lambda _: None)
    q = Queue(tmp_path / "queue.db", max_active=4, lightweight_reserve=0)
    remote = Remote()
    job = q.enqueue("owner", "a" * 40, ["x.spec.ts"])
    q.tick(remote, 100)
    assert remote.sent == []
    row = next(r for r in q.status() if r["id"] == job["id"])
    assert row["state"] == "queued" and "E2B runner" in row["phase"]


def test_hosted_linux_off_every_linux_mode_goes_to_e2b(tmp_path, monkeypatch):
    fake = FakeE2B(enabled=False)
    q = _overflow_queue(tmp_path, monkeypatch, fake, mode="vitest", max_active=5,
                         spec="frontend/packages/ui/src/a.test.ts")
    remote = E2BRemote()
    q.tick(remote, 100)
    assert len(fake.started) == 2  # vitest too, with automatic overflow off
    assert all(job.get("e2b_runner") for job in remote.sent)


def test_hosted_linux_off_prepare_keeps_its_github_hosted_runner(tmp_path, monkeypatch):
    """The schema bundle may only be produced on GitHub-hosted runners (named exception)."""
    from scripts.ci_coordinator import GITHUB_HOSTED_MODES
    assert "prepare" in GITHUB_HOSTED_MODES


def test_reap_orphans_kills_only_runner_sandboxes_of_finished_jobs():
    from scripts import ci_e2b_runner
    calls = []
    sandboxes = [
        {"sandboxID": "a", "metadata": {"purpose": "ci-runner", "label": "done-1"}},
        {"sandboxID": "b", "metadata": {"purpose": "ci-runner", "label": "running-1"}},
        {"sandboxID": "c", "metadata": {"purpose": "repo-tests"}},
    ]

    def request(method, path):
        calls.append((method, path))
        return sandboxes if method == "GET" else None

    assert ci_e2b_runner.reap_orphans({"done-1"}, request=request) == 1
    assert ("DELETE", "/sandboxes/a") in calls and len([c for c in calls if c[0] == "DELETE"]) == 1
