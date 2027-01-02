"""Verify real-inference recovery activates only inside the selected private runner."""
# contract-test-file: infrastructure

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from scripts.ci_environment import CODEX_REAL_INFERENCE_SPECS
from scripts.ci_real_inference_recovery_epoch import (
    EXPECTED_ENV,
    FIXTURE_FLAG,
    READY,
    WARM_SESSIONS_RECEIPT_FLAG,
    activate_real_inference_recovery,
)


@pytest.fixture
def profile():
    return {
        "name": "openmates-ci",
        "networks": {"default": {"internal": True}},
        "services": {
            "api": {"environment": dict(EXPECTED_ENV)},
            "runner-gateway": {"environment": {"OPENMATES_CI_REAL_INFERENCE_PROXY": "1"}},
        },
    }


@pytest.mark.parametrize("spec", [
    "real-inference-task-inline-embeds.spec.ts",
    "real-inference-warm-project-edit.spec.ts",
    "real-inference-web-reply-speed.spec.ts",
    "real-inference-cli-project-inline-context.spec.ts",
    "real-inference-agentic-coding-look.spec.ts",
    "real-inference-agentic-coding-look-machine.spec.ts",
    "real-inference-timeline-card-details.spec.ts",
    "real-inference-timeline-answer-visuals.spec.ts",
    "real-inference-timeline-typed-answer.spec.ts",
    "real-inference-local-agent-hand-over.spec.ts",
    "real-inference-tui-artifact-steering.spec.ts",
    "real-inference-tui-chat-processing.spec.ts",
])
# contract-test: tooling
def test_recovery_requires_private_profile_and_exact_spec(tmp_path, profile, spec):
    path = tmp_path / "compose.json"
    path.write_text(json.dumps(profile))
    calls = []

    def compose(*args, **kwargs):
        calls.append(args)
        return SimpleNamespace(stdout=json.dumps(READY))

    options = {"compose_path": path, "require_runner": lambda: None, "compose": compose}
    with pytest.raises(RuntimeError, match="approved real-inference spec"):
        activate_real_inference_recovery("other.spec.ts", **options)
    profile["services"]["api"]["ports"] = ["8000:8000"]
    path.write_text(json.dumps(profile))
    with pytest.raises(RuntimeError, match="private real-inference profile"):
        activate_real_inference_recovery(spec, **options)
    assert calls == []
    del profile["services"]["api"]["ports"]
    if spec in CODEX_REAL_INFERENCE_SPECS:
        path.write_text(json.dumps(profile))
        with pytest.raises(RuntimeError, match="private real-inference profile"):
            activate_real_inference_recovery(spec, **options)
        assert calls == []
        profile["services"]["runner-gateway"]["environment"]["OPENMATES_CI_REAL_INFERENCE_PROXY"] = "codex"
    path.write_text(json.dumps(profile))
    assert activate_real_inference_recovery(spec, **options) == READY
    assert calls[0][:5] == ("exec", "-T", "-e", f"{FIXTURE_FLAG}=1", "api")


@pytest.mark.parametrize("warm_sessions", [False, True])
def test_reply_speed_reads_warm_setting_inside_private_api(tmp_path, profile, warm_sessions):
    path = tmp_path / "compose.json"
    path.write_text(json.dumps(profile))
    expected = dict(READY, warm_sessions=warm_sessions)

    def compose(*args, **kwargs):
        assert args[:7] == (
            "exec", "-T", "-e", f"{FIXTURE_FLAG}=1", "-e", f"{WARM_SESSIONS_RECEIPT_FLAG}=1", "api",
        )
        compile(args[-1], "<recovery fixture>", "exec")
        return SimpleNamespace(stdout=json.dumps(expected))

    assert activate_real_inference_recovery(
        "real-inference-web-reply-speed.spec.ts", compose_path=path, require_runner=lambda: None,
        compose=compose, report_warm_sessions=True,
    ) == expected


def test_reply_speed_requires_typed_warm_setting(tmp_path, profile):
    path = tmp_path / "compose.json"
    path.write_text(json.dumps(profile))
    with pytest.raises(RuntimeError, match="omitted the warm session setting"):
        activate_real_inference_recovery(
            "real-inference-web-reply-speed.spec.ts", compose_path=path, require_runner=lambda: None,
            compose=lambda *args, **kwargs: SimpleNamespace(stdout=json.dumps(dict(READY, warm_sessions=0))),
            report_warm_sessions=True,
        )
