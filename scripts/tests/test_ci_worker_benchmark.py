# contract-test-file: tooling
"""Verify the benchmark never leaves its existing protected E2B lane."""
import asyncio
import json
from pathlib import Path
import runpy
import sys
from types import ModuleType, SimpleNamespace

import pytest

from scripts.ci_environment import (
    compose_profile,
    selected_worker_benchmark,
    validate_real_inference_start,
    verify_scoped_timing,
)
from scripts.ci_worker_benchmark import (
    BENCHMARK_CASES,
    CASES,
    FIXTURE_MODULE,
    FIXTURE_TARGET,
    VOICE_SPEC,
    install_speech_fixture,
    layout,
)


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


def test_speech_fixture_is_bound_read_only_to_the_interactive_worker(tmp_path):
    profile = compose_profile("a" * 40, real_inference=True, codex_web_voice=True, worker_benchmark="lite")
    fixture = install_speech_fixture(profile, tmp_path)
    assert fixture.is_file()
    assert ("real-inference-web-voice-processing.spec.ts", "worker benchmark lite") in BENCHMARK_CASES
    for name, service in profile["services"].items():
        mounts = [mount for mount in service.get("volumes", [])
                  if isinstance(mount, dict) and mount.get("target") == FIXTURE_TARGET]
        assert bool(mounts) == (name == "ai-worker")
        command = service.get("command", [])
        assert (FIXTURE_MODULE in command) == (name == "ai-worker")
        if mounts:
            assert mounts == [{
                "type": "bind", "source": str(fixture), "target": FIXTURE_TARGET,
                "read_only": True, "bind": {"create_host_path": False},
            }]


def test_speech_fixture_delegates_other_text_and_untrusted_inputs(monkeypatch):
    class Safeguard:
        async def classify_audio_speech(self, **kwargs):
            return SimpleNamespace(approved=False, delegated=True)

    module = ModuleType("backend.shared.providers.groq.safeguard")
    module.GroqSafeguardClient = Safeguard
    module.AudioSpeechSafeguardResult = SimpleNamespace
    monkeypatch.setitem(sys.modules, module.__name__, module)
    fixture = Path(__file__).parents[1] / "ci_worker_speech_fixture.py"
    monkeypatch.delenv("CI", raising=False)
    with pytest.raises(RuntimeError, match="requires the protected worker benchmark"):
        runpy.run_path(fixture)
    for key, value in {
        "CI": "true", "OPENMATES_CI_ISOLATED": "1", "OPENMATES_CI_REAL_WEB_VOICE": "1",
        "OPENMATES_CI_REAL_INFERENCE": "1", "SERVER_ENVIRONMENT": "development",
        "OPENMATES_CI_AI_FIXTURES": "0",
    }.items():
        monkeypatch.setenv(key, value)
    runpy.run_path(fixture)
    common = {"voice": "preset", "accent": "en_us", "style": "natural"}
    classify = Safeguard().classify_audio_speech
    assert asyncio.run(classify(text="The capital of France is Paris.", trusted_narration=True, **common)).approved
    for text, trusted in (("The capital of France is Paris.", False), ("Paris. Additional text.", True)):
        assert asyncio.run(classify(text=text, trusted_narration=trusted, **common)).delegated
