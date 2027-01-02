# contract-test-file: tooling
"""Only the reviewed web voice case receives the separate runner credentials."""

import json
from pathlib import Path

import pytest
import yaml

from scripts import ci_environment as ci
from scripts import ci_results
from scripts import ci_tcp_gateway as gateway

SPEC = ci.CODEX_WEB_VOICE_SPEC
SELECTED = {"CI_CODEX_WEB_VOICE": "1", "CI_TEST_MODE": "e2e", "CI_SPECS_JSON": json.dumps([SPEC])}
KEY_NAMES = {name for _, name in ci.CODEX_WEB_VOICE_PROVIDERS.values()}
NARROW_KEYS = {name for _, name in ci.CODEX_REAL_INFERENCE_PROVIDERS.values()}
LEGACY_KEYS = {name for _, name in ci.REAL_INFERENCE_PROVIDERS.values()}


@pytest.mark.parametrize("selected,environ", [
    ([SPEC], {"CI_TEST_MODE": "e2e"}),
    ([SPEC, "another.spec.ts"], SELECTED),
    (["another.spec.ts"], SELECTED),
    ([SPEC], {**SELECTED, "CI_TEST_MODE": "visual-smoke"}),
    ([SPEC], {**SELECTED, "CI_CODEX_REAL_INFERENCE": "1"}),
])
def test_only_exact_signed_in_web_voice_spec_enters_the_lane(selected, environ):
    assert ci.selects_codex_web_voice([SPEC], {SPEC}, SELECTED)
    with pytest.raises(RuntimeError, match="one exact"):
        ci.selects_codex_web_voice(selected, {SPEC}, environ)
    with pytest.raises(RuntimeError, match="one exact"):
        ci.selects_codex_web_voice([SPEC], set(), SELECTED)


def test_provider_credentials_need_all_four_separate_names_and_live_speech_worker():
    profile = ci.compose_profile("a" * 40, real_inference=True, codex_web_voice=True)
    services = profile["services"]
    vault = services["vault-init"]["environment"]
    assert vault["CI_CODEX_VAULT_PRESEEDED"] == "1"
    assert "CI_REAL_INFERENCE_PROVIDERS" not in vault
    assert (KEY_NAMES | NARROW_KEYS | LEGACY_KEYS).isdisjoint(
        name for service in services.values() for name in service.get("environment", {})
    )
    assert set(ci.CODEX_WEB_VOICE_PROVIDERS) == {
        "assemblyai", "anthropic", "typesafe", "mistral_ai", "elevenlabs", "openai",
    }
    assert not (LEGACY_KEYS | NARROW_KEYS) & set(vault)
    assert services["speech-worker"]["environment"]["CELERY_QUEUES"] == "app_music"
    assert ci.verify_web_voice_services(services)
    assert services["ai-worker"]["environment"]["OPENMATES_CI_REAL_WEB_VOICE"] == "1"
    # Calls are timed on the fast voice path dev and production run, with the test model.
    for name in ("api", "ai-worker", "speech-worker"):
        environment = services[name]["environment"]
        assert environment["OPENMATES_FAST_VOICE_ENABLED"] == "1"
        assert environment["OPENMATES_FAST_VOICE_EARLY_OPENING"] == "1"
        assert "OPENMATES_FAST_VOICE_DIRECT_ANSWER" not in environment
        assert environment["OPENMATES_FAST_VOICE_MODEL"] == "haiku"
    assert "images-worker" not in services
    assert profile["networks"]["default"]["internal"] is True
    supplied = {**SELECTED, **dict.fromkeys(KEY_NAMES, "synthetic-protected-credential")}
    ci.validate_real_inference_start(profile, supplied, {SPEC})
    for key in KEY_NAMES:
        with pytest.raises(RuntimeError, match=key):
            ci.validate_real_inference_start(profile, {**supplied, key: ""}, {SPEC})
    services["speech-worker"]["environment"]["OPENMATES_CI_AI_FIXTURES"] = "1"
    with pytest.raises(RuntimeError, match="dedicated isolated provider profile"):
        ci.validate_real_inference_start(profile, supplied, {SPEC})


def test_web_voice_connect_is_closed_to_other_providers_and_redacts_all_values():
    env = {"OPENMATES_CI_REAL_INFERENCE_PROXY": "codex-web-voice"}
    assert gateway.provider_proxy_hosts(env) == {
        "api.anthropic.com", "api.typesafe.ai", "api.mistral.ai", "api.elevenlabs.io", "tts.eu.assemblyai.com",
        "api.openai.com",
    }
    assert gateway.provider_proxy_hosts({"OPENMATES_CI_REAL_INFERENCE_PROXY": "codex"}) == {
        "api.inceptionlabs.ai", "api.typesafe.ai",
    }
    with pytest.raises(RuntimeError, match="never share"):
        gateway.provider_proxy_hosts({**env, "OPENMATES_CI_PUBLIC_PROVIDER_PROXY": "1"})
    profile = ci.compose_profile("a" * 40, real_inference=True, codex_web_voice=True)
    synthetic = {name: "synthetic-secret-" + str(i) for i, name in enumerate(sorted(KEY_NAMES))}
    text = ci.redact_real_inference_logs(" ".join(synthetic.values()), profile, synthetic)
    assert text == " ".join(["<REDACTED>"] * len(synthetic))


def test_verified_workflow_pins_tooling_and_keeps_speech_secrets_in_one_step():
    root = Path(__file__).resolve().parents[2]
    job = yaml.safe_load((root / ".github/workflows/isolated-tests.yml").read_text())["jobs"]["test"]
    steps = job["steps"]
    exact = f"inputs.specs_json == '[{json.dumps(SPEC)}]'"
    dedicated = next(step for step in steps if step.get("name") == "Start isolated signed-in web voice backend")
    assert exact in dedicated["if"] and exact in job["environment"] and "'codex-web-voice'" in job["environment"]
    assert exact in job["env"]["CI_HARNESS_COMMIT"] and exact in job["env"]["CI_CODEX_WEB_VOICE"]
    assert {name for name in dedicated["env"] if name.endswith("_API_KEY")} == KEY_NAMES
    assert "refs/heads/dev" in dedicated["run"] and '"$GITHUB_SHA"' in dedicated["run"]
    assert "OPENMATES_CODEX_WEB_VOICE" not in repr([step for step in steps if step is not dedicated])
    assert any(step.get("name") == "Start isolated terminal real-inference backend" for step in steps)


def test_web_voice_evidence_requires_the_workflow_sha_and_its_own_runtime():
    source, preparation, workflow = "a" * 40, "b" * 40, "c" * 40
    job = {"mode": "e2e", "specs": json.dumps([SPEC]), "source": source,
           "preparation_harness_commit": preparation}
    evidence = {
        "source_commit": source, "harness_commit": workflow,
        "frontend": {"source_commit": source}, "shared_dev_https": "rejected",
        "services": {"speech-worker": {"running": True}},
        "provider_egress": "real-inference-allowlist", "real_inference_profile": "codex-real-web-voice",
        "real_inference_providers": ["anthropic", "assemblyai", "elevenlabs", "mistral_ai", "openai", "typesafe"],
    }
    assert ci_results.expected_job_harness_commit(job, workflow) == workflow
    assert ci_results.green_e2e_source_and_egress_verified(evidence, job, expected_harness_commit=workflow)
    evidence["real_inference_profile"] = "codex-real-inference"
    assert not ci_results.green_e2e_source_and_egress_verified(evidence, job, expected_harness_commit=workflow)


# contract-test: tooling
def test_production_path_case_turns_the_dev_warm_chat_transport_off(monkeypatch):
    from scripts.ci_worker_benchmark import BENCHMARK_CASES, PRODUCTION_PATH_CASE, VOICE_SPEC

    assert (VOICE_SPEC, PRODUCTION_PATH_CASE) in BENCHMARK_CASES
    default = ci.compose_profile("a" * 40, real_inference=True, codex_web_voice=True)["services"]
    monkeypatch.setenv("CI_CASE_TITLE", PRODUCTION_PATH_CASE)
    services = ci.compose_profile("a" * 40, real_inference=True, codex_web_voice=True)["services"]
    for name in ("api", "ai-worker", "speech-worker"):
        assert "OPENMATES_DEV_WARM_PROJECT_TRANSPORT" not in default[name]["environment"]
        assert services[name]["environment"]["OPENMATES_DEV_WARM_PROJECT_TRANSPORT"] == "false"
        assert services[name]["environment"]["OPENMATES_FAST_VOICE_ENABLED"] == "1"
    assert ci.verify_web_voice_services(services)


# contract-test: tooling
def test_only_the_engine_case_switches_the_voice_engine_on(monkeypatch):
    from scripts import ci_worker_benchmark as benchmark

    for title in benchmark.PRODUCTION_PATH_CASES:
        monkeypatch.setenv("CI_CASE_TITLE", title)
        services = ci.compose_profile("a" * 40, real_inference=True, codex_web_voice=True)["services"]
        for name in ("api", "ai-worker", "speech-worker"):
            environment = services[name]["environment"]
            assert environment["OPENMATES_DEV_WARM_PROJECT_TRANSPORT"] == "false"
            assert (environment.get("OPENMATES_FAST_VOICE_DIRECT_ANSWER") == "1") == (title in benchmark.VOICE_ENGINE_CASES)
            assert ("OPENMATES_TIMELINE_SERVICE_URL" in environment) == (title in benchmark.VOICE_ENGINE_CASES)
        assert ci.verify_web_voice_services(services)


def _quality_rows(**change):
    row = {"id": "en_fact", "path": "engine", "heard": "When did Einstein die?", "firstSpoken": "He died in 1955.",
           "answer": "He died in 1955.\nMore: https://en.wikipedia.org/wiki/Albert_Einstein", "model": None}
    return {"schemaVersion": 1, "answers": [{**row, **change}]}


def test_quality_answers_are_handed_out_only_for_the_fixed_questions(tmp_path):
    source = Path(__file__).resolve().parents[2]
    receipt = tmp_path / "quality-answers.json"
    for path in ("engine", "handed over", "ordinary", "typed"):
        receipt.write_text(json.dumps(_quality_rows(path=path)))
        ci.verify_quality_answers(receipt, source)
    refused = [
        {"id": "not_in_the_set"}, {"id": "F03"}, {"path": "other"}, {"answer": "x" * 6001}, {"answer": None},
        {"answer": "the key is sk-ant-example"}, {"heard": "A1b2" * 12}, {"extra": "field"},
    ]
    for change in refused:
        receipt.write_text(json.dumps(_quality_rows(**change)))
        with pytest.raises(ValueError):
            ci.verify_quality_answers(receipt, source)


def _conversation_record(**change):
    turn = {"scene": "english follow-ups", "turn": 1, "question": "What is the capital of Portugal?", "heard": "What is the capital of Portugal?",
            "answer": "Lisbon.", "firstSoundMs": 1800, "substantiveMs": None, "stored": 0, "charges": 1, "ok": 7,
            "path": "ordinary", "left": "voice_direct_history_unanswered", "answerMs": None, "marks": {"voice_stt_final_ready": -12}}
    return {"schemaVersion": 1, "turns": [{**turn, **change}], "failures": []}


# contract-test: tooling
def test_conversation_record_is_handed_out_only_in_its_fixed_shape(tmp_path):
    receipt = tmp_path / "voice-conversations.json"
    receipt.write_text(json.dumps(_conversation_record()))
    ci.verify_voice_conversations(receipt)
    full = {f"mark_{place}": place for place in range(ci.TURN_MARKS)}
    receipt.write_text(json.dumps(_conversation_record(marks=full)))
    ci.verify_voice_conversations(receipt)
    for change in ({"marks": {**full, "one_more": 1}}, {"answer": "x" * 6001}, {"answer": None}, {"turn": 0}, {"firstSoundMs": "fast"}, {"heard": "A1b2" * 12},
                   {"answer": "the key is sk-ant-example"}, {"extra": 1}, {"path": "somewhere else"}, {"marks": []},
                   {"marks": {"Any text": 1}}, {"marks": {"voice_stt_final_ready": "words"}}):
        receipt.write_text(json.dumps(_conversation_record(**change)))
        with pytest.raises(ValueError, match="^Voice conversation") as refused:
            ci.verify_voice_conversations(receipt)
        # The reason is printed in the public log, so it must not repeat anything from the record.
        assert not any(str(value) in str(refused.value) for value in change.values() if isinstance(value, str))
