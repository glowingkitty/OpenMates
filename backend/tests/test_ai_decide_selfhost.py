"""Self-hosted servers may send larger decide batches; everyone else keeps the public limits."""
from __future__ import annotations

from pathlib import Path

import pytest
import yaml
from fastapi import HTTPException
from pydantic import TypeAdapter, ValidationError

from backend.core.api.app.routes import apps_api
from backend.shared.python_utils.ai_decide import DecideRequest
from backend.shared.python_utils.ai_decide_selfhost import (
    SELF_HOST_MAX_OPTIONS, SELF_HOST_MAX_QUESTIONS, SelfHostDecideRequest, decide_request_model,
    invalid_request_fields, is_self_host_caller,
)

SELF_HOST = {"user_id": "u1", "api_key_id": "k1", "access_type": "selfhost"}
DEVELOPER = {"user_id": "u1", "api_key_id": "k1", "access_type": "rest"}
SESSION = {"user_id": "u1"}


def preprocessing_batch(app_questions: int = 81, options: int = 35) -> dict:
    """The shape a self-hosted server's stage-one routing sends (~81 questions, ~83 KB)."""
    questions: dict = {
        f"app_{index}": {
            "type": "noul",
            "instructions": {
                "question": "Would this app's skills materially help the latest request? " * 14,
                "candidate_id": f"app_{index}",
                "candidate_description": "Searches, reads and summarizes public sources. " * 3,
            },
            "criteria": {"true": "This candidate would help.", "false": "The candidate is unrelated."},
        }
        for index in range(app_questions)
    }
    questions["preview"] = {
        "type": "choice", "instructions": "Which preview fits the answer?",
        "criteria": {f"preview_{index}": f"Preview kind {index}" for index in range(options)},
    }
    return {"state": {"messages": [{"role": "user", "content": "What is 17 times 23?"}]}, "questions": questions}


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.decisions.decide-endpoint
def test_only_an_approved_self_host_api_key_gets_the_larger_limits() -> None:
    assert is_self_host_caller(SELF_HOST)
    assert decide_request_model(SELF_HOST) is SelfHostDecideRequest
    for caller in (None, {}, SESSION, DEVELOPER, {"user_id": "u1", "access_type": "selfhost"}):
        assert decide_request_model(caller) is DecideRequest


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.decisions.decide-endpoint
def test_real_preprocessing_batch_fits_the_self_host_cap_but_not_the_public_one() -> None:
    body = preprocessing_batch()
    assert 60_000 < len(str(body)) < 131_072
    assert SelfHostDecideRequest.model_validate(body).questions["app_0"].instructions["candidate_id"] == "app_0"
    with pytest.raises(ValidationError):
        DecideRequest.model_validate(body)


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.decisions.decide-endpoint
@pytest.mark.parametrize("body", [
    preprocessing_batch(app_questions=SELF_HOST_MAX_QUESTIONS),          # one question too many
    preprocessing_batch(app_questions=10, options=SELF_HOST_MAX_OPTIONS + 1),
    {"state": "x" * 140_000, "questions": {"ok": {"type": "noul", "instructions": "Is it fine?"}}},
    {"state": {}, "questions": {"ok": {"type": "noul", "instructions": {"q": "x" * 9_000}}}},
])
def test_self_host_requests_over_the_hard_cap_are_refused(body: dict) -> None:
    with pytest.raises(ValidationError):
        SelfHostDecideRequest.model_validate(body)


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.decisions.decide-endpoint
def test_rest_preflight_applies_the_callers_limits() -> None:
    body = preprocessing_batch()
    assert apps_api.get_variable_preflight_reserved_credits("ai", "decide", body, SELF_HOST) > 0
    for caller in (None, SESSION, DEVELOPER):
        with pytest.raises(HTTPException) as caught:
            apps_api.get_variable_preflight_reserved_credits("ai", "decide", body, caller)
        assert caught.value.status_code == 422
    with pytest.raises(HTTPException) as caught:
        apps_api.get_variable_preflight_reserved_credits(
            "ai", "decide", preprocessing_batch(app_questions=SELF_HOST_MAX_QUESTIONS), SELF_HOST)
    assert caught.value.status_code == 422
    assert caught.value.detail["code"] == "invalid_decision_request"


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.decisions.decide-endpoint
def test_refused_fields_name_paths_never_values() -> None:
    private_text = "my private request text"
    try:
        SelfHostDecideRequest.model_validate({"state": {}, "questions": {
            "ok": {"type": "choice", "instructions": private_text, "criteria": {"only": private_text}}}})
    except ValidationError as exc:
        fields = invalid_request_fields(exc.errors())
    assert fields and all(private_text not in field for field in fields)
    assert any("criteria" in field for field in fields)


# contract-test: direct surface=rest_api assertions=self-host-cloud-key.decisions.decide-endpoint
def test_typed_rest_body_does_not_reject_the_self_host_batch_before_the_route_checks_it() -> None:
    with open(Path(__file__).resolve().parents[1] / "apps/ai/app.yml", encoding="utf-8") as handle:
        app = yaml.safe_load(handle)
    schema = next(skill for skill in app["skills"] if skill["id"] == "decide")["tool_schema"]
    questions = TypeAdapter(apps_api._json_schema_request_python_type(schema["properties"]["questions"]))
    assert len(questions.validate_python(preprocessing_batch()["questions"])) == 82
