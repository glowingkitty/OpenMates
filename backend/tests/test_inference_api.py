# contract-test-file: infrastructure
# backend/tests/test_inference_api.py
#
# Purpose: the official cloud's single-call inference route for self-hosted
# instances (`POST /v1/inference/chat/completions`) and key status route
# (`GET /v1/api-key/status`): API key only, device approval, the ai:inference
# scope, a ceiling quote checked against the key budget and the owner balance
# before any model call, and a final charge from real usage that never exceeds
# the quote. Official cloud only.
# Architecture: docs/architecture/ai/self-host-openmates-cloud-key.md

import json
from typing import Any, Dict, List

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

try:
    from backend.apps.ai.llm_providers.openai_shared import OpenAIUsageMetadata, ParsedOpenAIToolCall
    from backend.core.api.app.routes import inference_api
    from backend.core.api.app.routes import openai_compat as oc
    from backend.core.api.app.utils.api_key_auth import ApiKeyNotFoundError, DeviceNotApprovedError
except ImportError as exc:
    pytest.skip(f"Backend API dependencies not installed: {exc}", allow_module_level=True)

MODEL = "anthropic/claude-haiku-5-5"
PRICING = {"tokens": {"input": {"per_credit_unit": 100}, "output": {"per_credit_unit": 20}}}
MODEL_CONFIG = {"id": "claude-haiku-5-5", "output_types": ["text"], "pricing": PRICING,
                "features": {"max_output_tokens": 1000}}
KEY = "sk-api-example-key"


class FakeAuth:
    def __init__(self, outcome: Any):
        self.outcome = outcome

    async def authenticate_api_key(self, api_key: str, request: Any = None) -> Dict[str, Any]:
        if isinstance(self.outcome, Exception):
            raise self.outcome
        return self.outcome


class FakeCache:
    def __init__(self, credits: int):
        self.credits = credits

    async def get_user_by_id(self, user_id: str) -> Dict[str, Any]:
        return {"credits": self.credits}


def _user(scopes: Dict[str, Any] | None = None, credit_limit: Any = None) -> Dict[str, Any]:
    metadata: Dict[str, Any] = {"full_access": scopes is None}
    if scopes is not None:
        metadata["scopes"] = {"apps": scopes}
    if credit_limit is not None:
        metadata["credit_limit"] = credit_limit
    return {"user_id": "user-1", "api_key_hash": "hash-1", "device_hash": "device-1",
            "api_key_encrypted_name": "enc-name", "api_key_metadata": metadata}


@pytest.fixture
def env(monkeypatch: pytest.MonkeyPatch) -> Dict[str, Any]:
    state: Dict[str, Any] = {
        "auth": FakeAuth(_user()), "charges": [], "calls": [], "budget_error": None,
        "events": ["Hello", " there", OpenAIUsageMetadata(input_tokens=400, output_tokens=60, total_tokens=460)],
        "cloud": True, "balance": 5000,
    }
    monkeypatch.setattr(inference_api.limiter, "enabled", False, raising=False)
    monkeypatch.setattr(inference_api, "is_cloud_billing_enabled", lambda: state["cloud"])
    monkeypatch.setattr(inference_api, "get_api_key_auth_service", lambda request: state["auth"])
    monkeypatch.setattr(oc, "_model_config_for_id",
                        lambda config, model_id: MODEL_CONFIG if model_id == MODEL else None)

    async def budget(directus: Any, *, user_info: Dict[str, Any], requested_credits: int) -> None:
        state["quote"] = requested_credits
        if state["budget_error"]:
            raise state["budget_error"]

    async def charge(**kwargs: Any) -> None:
        state["charges"].append(kwargs)

    async def events(call_body: Dict[str, Any], request_id: str):
        state["calls"].append(call_body)
        for item in state["events"]:
            yield item

    monkeypatch.setattr(inference_api, "require_api_key_budget_for_charge", budget)
    monkeypatch.setattr(inference_api, "charge_credits_via_internal_api", charge)
    monkeypatch.setattr(oc, "_direct_client_tool_events", events)
    app = FastAPI()
    app.state.config_manager = object()
    app.state.directus_service = object()
    app.state.secrets_manager = object()
    app.state.cache_service = FakeCache(state["balance"])
    app.include_router(inference_api.router)
    state["app"] = app
    state["client"] = TestClient(app)
    return state


def _post(env: Dict[str, Any], body: Dict[str, Any] | None = None, key: str | None = KEY):
    headers = {"Authorization": f"Bearer {key}"} if key else {}
    payload = body or {"model": MODEL, "messages": [{"role": "user", "content": "Hi"}], "max_tokens": 200}
    return env["client"].post("/v1/inference/chat/completions", json=payload, headers=headers)


def test_one_call_billed_from_real_usage_and_never_above_quote(env: Dict[str, Any]) -> None:
    response = _post(env)
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["choices"][0]["message"]["content"] == "Hello there"
    assert len(env["calls"]) == 1
    assert env["calls"][0]["max_tokens"] == 200
    # 400 input / 100 + 60 output / 20 = 7 credits, below the ceiling quote.
    assert body["usage"]["total_credits"] == 7
    assert 7 <= env["quote"]
    [charge] = env["charges"]
    assert charge["credits"] == 7 and charge["app_id"] == "ai" and charge["skill_id"] == "inference"
    assert charge["api_key_hash"] == "hash-1" and charge["raise_on_error"] is True
    assert charge["usage_details"]["self_host_inference"] is True


def test_charge_is_capped_by_the_quote(env: Dict[str, Any]) -> None:
    env["events"] = ["x", OpenAIUsageMetadata(input_tokens=10_000_000, output_tokens=10_000_000, total_tokens=0)]
    response = _post(env)
    assert response.status_code == 200
    assert env["charges"][0]["credits"] == env["quote"]


def test_requested_max_tokens_are_capped_by_the_model(env: Dict[str, Any]) -> None:
    _post(env, {"model": MODEL, "messages": [{"role": "user", "content": "Hi"}], "max_tokens": 50_000})
    assert env["calls"][0]["max_tokens"] == 1000


def test_image_parts_count_a_fixed_ceiling_not_their_bytes(env: Dict[str, Any]) -> None:
    image = {"type": "image_url", "image_url": {"url": "data:image/png;base64," + "A" * 400_000}}
    messages: List[Dict[str, Any]] = [{"role": "user", "content": [{"type": "text", "text": "What is this?"}, image]}]
    ceiling = inference_api._input_token_ceiling(messages, [])
    assert inference_api.IMAGE_PART_TOKEN_CEILING <= ceiling < inference_api.IMAGE_PART_TOKEN_CEILING + 500


def test_stream_ends_with_usage_and_done(env: Dict[str, Any]) -> None:
    response = _post(env, {"model": MODEL, "messages": [{"role": "user", "content": "Hi"}], "stream": True})
    assert response.status_code == 200
    data = [line[6:] for line in response.text.splitlines() if line.startswith("data: ")]
    assert data[-1] == "[DONE]"
    final = json.loads(data[-2])
    assert final["choices"] == [] and final["usage"]["total_credits"] == 7
    assert len(env["charges"]) == 1


def test_tool_calls_are_returned_not_executed(env: Dict[str, Any]) -> None:
    env["events"] = [ParsedOpenAIToolCall(tool_call_id="call_1", function_name="web_search",
                                          function_arguments_raw='{"q":"x"}',
                                          function_arguments_parsed={"q": "x"}),
                     OpenAIUsageMetadata(input_tokens=100, output_tokens=20, total_tokens=120)]
    body = _post(env).json()
    assert body["choices"][0]["finish_reason"] == "tool_calls"
    assert body["choices"][0]["message"]["tool_calls"][0]["function"]["name"] == "web_search"


@pytest.mark.parametrize("key,outcome,status,code", [
    (None, None, 401, "invalid_api_key"),
    (KEY, ApiKeyNotFoundError("gone"), 401, "invalid_api_key"),
    (KEY, DeviceNotApprovedError("New device detected"), 403, "device_not_approved"),
])
def test_auth_failures_never_reach_the_model(env: Dict[str, Any], key, outcome, status, code) -> None:
    if outcome is not None:
        env["auth"] = FakeAuth(outcome)
    response = _post(env, key=key)
    assert response.status_code == status
    assert response.json()["error"]["code"] == code
    assert env["calls"] == [] and env["charges"] == []


def test_key_without_inference_scope_is_refused(env: Dict[str, Any]) -> None:
    env["auth"] = FakeAuth(_user(scopes={"mode": "selected", "allowed_apps": [], "allowed_skills": ["web:search"]}))
    response = _post(env)
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "missing_scope"
    assert env["calls"] == []


def test_key_budget_and_owner_balance_are_checked_before_the_call(env: Dict[str, Any]) -> None:
    env["budget_error"] = HTTPException(status_code=402, detail={"error": "api_key_credit_limit_exceeded",
                                                                 "remaining_credits": 3})
    response = _post(env)
    assert response.status_code == 402
    assert response.json()["error"]["code"] == "api_key_credit_limit_exceeded"
    assert env["calls"] == []

    env["budget_error"] = None
    env["app"].state.cache_service = FakeCache(0)
    response = _post(env)
    assert response.status_code == 402
    assert response.json()["error"]["code"] == "insufficient_credits"
    assert env["calls"] == []


def test_unknown_model_is_404(env: Dict[str, Any]) -> None:
    response = _post(env, {"model": "nobody/none", "messages": [{"role": "user", "content": "Hi"}]})
    assert response.status_code == 404
    assert response.json()["error"]["code"] == "model_not_found"


def test_routes_do_not_exist_without_cloud_billing(env: Dict[str, Any]) -> None:
    env["cloud"] = False
    assert _post(env).status_code == 404
    assert env["client"].get("/v1/api-key/status", headers={"Authorization": f"Bearer {KEY}"}).status_code == 404
    assert env["calls"] == []


def test_status_reports_balance_and_key_budget(env: Dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    async def spend(directus: Any, *, user_id: str, api_key_hash: str, period: str) -> int:
        assert (user_id, api_key_hash, period) == ("user-1", "hash-1", "monthly")
        return 120

    monkeypatch.setattr(inference_api, "get_api_key_budget_spend", spend)
    env["auth"] = FakeAuth(_user(credit_limit={"credits": 3000, "period": "monthly"}))
    body = env["client"].get("/v1/api-key/status", headers={"Authorization": f"Bearer {KEY}"}).json()
    assert body["credits"] == 5000
    assert body["key"]["credit_limit"] == {"credits": 3000, "period": "monthly"}
    assert body["key"]["spent_credits"] == 120 and body["key"]["remaining_credits"] == 2880
    assert KEY not in json.dumps(body)


def test_rate_limit_key_is_per_api_key_not_per_ip() -> None:
    from starlette.requests import Request

    from backend.core.api.app.services.limiter import api_key_or_remote_address

    def request(auth: str | None) -> Request:
        headers = [(b"authorization", auth.encode())] if auth else []
        return Request({"type": "http", "headers": headers, "client": ("203.0.113.7", 1234)})

    a, b = api_key_or_remote_address(request("Bearer sk-api-a")), api_key_or_remote_address(request("Bearer sk-api-b"))
    assert a != b and a.startswith("key:") and "sk-api-a" not in a
    assert api_key_or_remote_address(request(None)) == "203.0.113.7"
