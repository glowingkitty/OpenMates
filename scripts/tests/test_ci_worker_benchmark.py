# contract-test-file: tooling
"""Verify the benchmark never leaves its existing protected E2B lane."""
import json

import pytest

from scripts.ci_environment import (
    compose_profile,
    selected_worker_benchmark,
    validate_real_inference_start,
    verify_scoped_timing,
)
from scripts.ci_worker_benchmark import CASES, VOICE_SPEC, layout


@pytest.mark.parametrize("title,mode", CASES.items())
def test_worker_benchmark_preserves_protected_voice_boundary(title, mode):
    env = {
        "CI_CASE_TITLE": title,
        "CI_TEST_MODE": "e2e",
        "CI_SPECS_JSON": json.dumps([VOICE_SPEC]),
        "CI_CODEX_WEB_VOICE": "1",
        "RUNNER_ENVIRONMENT": "self-hosted",
        "RUNNER_NAME": "openmates-e2b-test",
    }
    assert selected_worker_benchmark(env) == mode
    profile = compose_profile("a" * 40, real_inference=True, codex_web_voice=True, worker_benchmark=mode)
    allowed = {VOICE_SPEC}
    validate_real_inference_start(profile, env, allowed, check_credentials=False)
    ai_environment = profile["services"]["ai-worker"]["environment"]
    assert ai_environment.pop("OPENMATES_CI_REAL_WEB_VOICE") == "1"
    with pytest.raises(RuntimeError, match="dedicated isolated provider profile"):
        validate_real_inference_start(profile, env, allowed, check_credentials=False)
    ai_environment["OPENMATES_CI_REAL_WEB_VOICE"] = "1"
    for invalid in (
        {"CI_CODEX_WEB_VOICE": ""},
        {"RUNNER_ENVIRONMENT": "github-hosted"},
        {"RUNNER_NAME": "other-runner"},
    ):
        with pytest.raises(RuntimeError, match="protected voice lane on E2B|one exact trusted signed-in spec"):
            validate_real_inference_start(profile, env | invalid, allowed, check_credentials=False)
    profile["services"]["ai-worker"]["environment"]["CELERY_QUEUES"] = "app_music"
    with pytest.raises(RuntimeError, match="dedicated isolated provider profile"):
        validate_real_inference_start(profile, env, allowed, check_credentials=False)


def test_same_work_has_exactly_one_consumer_in_every_mode():
    sizes = {"baseline": 15, "lite": 2, "standard": 4}
    queues = {}
    for mode, count in sizes.items():
        workers = layout(mode)
        claimed = [name for names, _, _ in workers.values() for name in names.split(",")]
        assert len(workers) == count
        assert len(claimed) == len(set(claimed))
        queues[mode] = set(claimed)
    assert queues["lite"] == queues["standard"] == queues["baseline"] | {"app_speech"}


def test_only_bounded_numeric_measurements_and_admitted_mode_leave_runner(tmp_path):
    receipt = tmp_path / "timing.json"
    commit = "b" * 40
    good = {
        "sourceCommit": commit, "sampleRate": 48000, "sameEncryptedChat": True,
        "lastVoicedToCueMs": 1500, "lastVoicedToSubstantiveMs": 2000,
        "workerProfile": "lite", "concurrentTextFirstTokenMs": 120,
        "followUpFirstTokenMs": 144, "requests": 3, "errors": 0,
    }
    receipt.write_text(json.dumps(good))
    verify_scoped_timing(receipt, commit, "lite")
    for fields in ({"workerProfile": "standard"}, {"requests": 2},
                   {"concurrentTextFirstTokenMs": None}, {"unexpected": True},
                   {"followUpFirstTokenMs": -1}):
        receipt.write_text(json.dumps(good | fields))
        with pytest.raises(ValueError):
            verify_scoped_timing(receipt, commit, "lite")
    receipt.write_text(json.dumps(good | {"errors": 1, "concurrentTextFirstTokenMs": None}))
    verify_scoped_timing(receipt, commit, "lite")


def test_scoped_voice_timing_admits_observed_playback_milestones(tmp_path):
    commit = "b" * 40
    receipt = tmp_path / "real-web-voice-timing.json"
    good = {
        "sourceCommit": commit, "lastVoicedToCueMs": 4203, "lastVoicedToSubstantiveMs": 6278,
        "sampleRate": 48000, "sameEncryptedChat": True, "lastVoicedToPlaybackMs": 6278,
        "lastVoicedToVerifiedSilenceMs": 560, "lastVoicedToMediaAppendMs": 6100,
        "lastVoicedToMediaPlayingMs": 6200, "lastVoicedToPlaybackEndMs": 12400,
    }
    receipt.write_text(json.dumps(good))
    verify_scoped_timing(receipt, commit)
    for fields in ({"lastVoicedToPlaybackEndMs": -1}, {"lastVoicedToMediaPlayingMs": 45001},
                   {"lastVoicedToPlaybackMs": 6000}, {"lastVoicedToUnknownMs": 1}):
        receipt.write_text(json.dumps(good | fields))
        with pytest.raises(ValueError):
            verify_scoped_timing(receipt, commit)
