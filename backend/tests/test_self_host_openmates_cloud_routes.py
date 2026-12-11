# contract-test-file: infrastructure
# backend/tests/test_self_host_openmates_cloud_routes.py
#
# Purpose: a self-hosted instance with an OpenMates cloud API key routes keyless
# LLM steps to the cloud (own keys first, then OpenMates, then OpenRouter), the
# cloud client parses chat completions and maps errors, the instance identity
# is stable, and Jev decisions use the cloud's decide skill, never the LLM host.
# Architecture: docs/architecture/ai/self-host-openmates-cloud-key.md

import json

import httpx
import pytest

try:
    from backend.apps.ai.llm_providers import openmates_cloud_client as client_module
    from backend.apps.ai.llm_providers.openai_shared import (
        OpenAIUsageMetadata,
        ParsedOpenAIToolCall,
    )
    from backend.apps.ai.utils import llm_utils, self_host_routes
    from backend.shared.providers.openmates_cloud import client as cloud
    from backend.shared.providers.typesafe.client import (
        DecisionProviderUnavailable,
        JevDecisionClient,
    )
except ImportError as exc:
    pytest.skip(f"Backend AI dependencies not installed: {exc}", allow_module_level=True)

LOGICAL = "google/gemini-3.8-flash"
ROUTES = ["google_ai_studio/gemini-3.8-flash", "google/gemini-3.8-flash"]


# Not a real key: a fixed placeholder with the API key prefix.
PLACEHOLDER_KEY = "sk-api-" + "placeholder"


class Vault:
    def __init__(self, data=None):
        self.data = dict(data or {})
        self.stores = 0

    async def get_secret(self, secret_path, secret_key, log_missing=True):
        return self.data.get((secret_path, secret_key))

    async def store_secrets_at_path(self, secret_path, data):
        self.stores += 1
        for key, value in data.items():
            self.data[(secret_path, key)] = value
        return True


class FakeCache:
    def __init__(self):
        self.data = {}

    async def get(self, key):
        return self.data.get(key)

    async def set(self, key, value, ttl=None):
        self.data[key] = value
        return True

    async def delete(self, key):
        return self.data.pop(key, None) is not None


@pytest.fixture(autouse=True)
def _self_host(monkeypatch: pytest.MonkeyPatch):
    fake_cache = FakeCache()
    monkeypatch.setattr(cloud, "_cache", lambda: fake_cache)
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "self_host")
    monkeypatch.delenv(cloud.API_KEY_ENV, raising=False)
    monkeypatch.setenv(cloud.INSTANCE_SEED_ENV, "test-install-seed")
    cloud.reset_instance_identity_cache_for_tests()
    yield
    self_host_routes.set_configured_servers_for_tests(None)
    client_module.set_transport_for_tests(None)
    cloud.reset_instance_identity_cache_for_tests()


def _only(*servers: str) -> None:
    self_host_routes.set_configured_servers_for_tests(servers)


def _vault_with_key() -> Vault:
    return Vault({(cloud.API_KEY_PATH, "api_key"): "om-key"})


# --- routing precedence ---

def test_openmates_key_routes_keyless_hosts_to_the_cloud() -> None:
    _only("openmates")
    assert self_host_routes.adapt_routes(LOGICAL, ROUTES) == ["openmates/google/gemini-3.8-flash"]


def test_openmates_beats_openrouter_and_own_keys_stay_first() -> None:
    _only("openmates", "openrouter", "google_ai_studio")
    assert self_host_routes.adapt_routes(LOGICAL, ROUTES) == [
        "google_ai_studio/gemini-3.8-flash", "openmates/google/gemini-3.8-flash",
    ]


def test_openrouter_only_is_unchanged() -> None:
    _only("openrouter")
    assert self_host_routes.adapt_routes(LOGICAL, ROUTES) == ["openrouter/google/gemini-3.8-flash"]


def test_official_cloud_never_rewrites(monkeypatch: pytest.MonkeyPatch) -> None:
    _only("openmates")
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "official_cloud")
    assert self_host_routes.adapt_routes(LOGICAL, ROUTES) == ROUTES
    assert cloud.cloud_enabled() is False


def test_primary_and_fallbacks_use_the_cloud_and_openrouter_gap_stays_known(monkeypatch: pytest.MonkeyPatch) -> None:
    # The test environment has no provider catalog; name the cross-model fallback as a catalog model.
    real_model_config = self_host_routes._model_config
    monkeypatch.setattr(self_host_routes, "_model_config",
                        lambda model_id: {"id": "mercury-3"} if model_id == "inception/mercury-3"
                        else real_model_config(model_id))
    _only("openmates")
    primary, fallbacks = self_host_routes.adapt_primary_and_fallbacks(LOGICAL, ["inception/mercury-3"])
    assert primary == "openmates/google/gemini-3.8-flash"
    assert fallbacks == ["openmates/inception/mercury-3"]
    assert self_host_routes.openrouter_credential_known_missing() is True


def test_route_logical_model_and_registry() -> None:
    assert self_host_routes._logical_model_for_route("openmates/openai/gpt-oss-20b", LOGICAL) == "openai/gpt-oss-20b"
    assert "openmates" in llm_utils.PROVIDER_CLIENT_REGISTRY


@pytest.mark.asyncio
async def test_credential_probe_finds_the_openmates_key() -> None:
    found = await self_host_routes.refresh_configured_servers(_vault_with_key(), force=True)
    assert "openmates" in found


# --- instance identity and settings ---

def test_every_process_derives_the_same_instance_identity(monkeypatch: pytest.MonkeyPatch) -> None:
    """api, workers and the status helper are separate processes; all must be one approved device."""
    monkeypatch.delenv(cloud.INSTANCE_ID_ENV, raising=False)
    monkeypatch.setenv(cloud.INSTANCE_SEED_ENV, "install-random-seed")
    first = cloud.instance_identity()
    cloud.reset_instance_identity_cache_for_tests()  # a new process
    second = cloud.instance_identity()
    assert first == second and len(first) == 32
    assert "install-random-seed" not in first
    monkeypatch.setenv(cloud.INSTANCE_SEED_ENV, "another-install")
    cloud.reset_instance_identity_cache_for_tests()
    assert cloud.instance_identity() != first


def test_explicit_instance_identity_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(cloud.INSTANCE_ID_ENV, "chosen-id")
    monkeypatch.setenv(cloud.INSTANCE_SEED_ENV, "install-random-seed")
    assert cloud.instance_identity() == "chosen-id"


@pytest.mark.asyncio
async def test_key_ignores_imported_sentinel_and_reads_env(monkeypatch: pytest.MonkeyPatch) -> None:
    vault = Vault({(cloud.API_KEY_PATH, "api_key"): "IMPORTED_TO_VAULT"})
    monkeypatch.setenv(cloud.API_KEY_ENV, "env-key")
    assert await cloud.get_cloud_api_key(vault) == "env-key"
    monkeypatch.delenv(cloud.API_KEY_ENV)
    assert await cloud.get_cloud_api_key(vault) is None
    assert await cloud.load_cloud_settings(vault) is None


@pytest.mark.asyncio
async def test_decryption_suffix_never_leaves_the_server(monkeypatch: pytest.MonkeyPatch) -> None:
    """Keys are `sk-api-<bearer>.<suffix>`; the suffix unwraps the account key, so only the bearer is sent."""
    monkeypatch.delenv(cloud.API_KEY_ENV, raising=False)
    vault = Vault({(cloud.API_KEY_PATH, "api_key"): "sk-api-bearer123.localSetupSuffix"})
    settings = await cloud.load_cloud_settings(vault)
    assert settings is not None
    assert settings.headers()["Authorization"] == "Bearer sk-api-bearer123"
    assert "localSetupSuffix" not in json.dumps(settings.headers())


# --- chat completions client ---

def _transport(handler):
    return httpx.MockTransport(handler)


@pytest.mark.asyncio
async def test_non_stream_parses_content_tool_calls_usage_and_sends_headers() -> None:
    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["headers"] = request.headers
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"id": "r1", "choices": [{"message": {
            "content": "hi", "tool_calls": [{"id": "c1", "type": "function",
                                             "function": {"name": "t", "arguments": "{\"a\": 1}"}}]}}],
            "usage": {"prompt_tokens": 5, "completion_tokens": 3, "total_tokens": 8, "total_credits": 2}})

    client_module.set_transport_for_tests(_transport(handler))
    result = await client_module.invoke_openmates_chat_completions(
        "t", LOGICAL, [{"role": "user", "content": "x"}], secrets_manager=_vault_with_key(), max_tokens=10)
    assert result.success and result.direct_message_content == "hi"
    assert result.tool_calls_made[0].function_arguments_parsed == {"a": 1}
    assert (result.usage.input_tokens, result.usage.output_tokens) == (5, 3)
    assert seen["headers"]["authorization"] == "Bearer om-key"
    assert seen["headers"]["x-openmates-sdk"] == "selfhost"
    assert len(seen["headers"]["x-openmates-device-identity"]) == 32
    assert seen["url"].endswith("/v1/inference/chat/completions")
    assert seen["body"]["model"] == LOGICAL and seen["body"]["stream"] is False


@pytest.mark.asyncio
async def test_stream_yields_text_tool_call_then_usage() -> None:
    chunks = [
        {"id": "r", "choices": [{"delta": {"content": "Hel"}}]},
        {"id": "r", "choices": [{"delta": {"content": "lo"}}]},
        {"id": "r", "choices": [{"delta": {"tool_calls": [
            {"id": "c1", "type": "function", "function": {"name": "t", "arguments": "{}"}}]}}]},
        {"id": "r", "choices": [], "usage": {"prompt_tokens": 4, "completion_tokens": 2, "total_tokens": 6}},
    ]
    body = "".join(f"data: {json.dumps(c)}\n\n" for c in chunks) + "data: [DONE]\n\n"
    client_module.set_transport_for_tests(_transport(lambda r: httpx.Response(
        200, content=body.encode(), headers={"content-type": "text/event-stream"})))
    stream = await client_module.invoke_openmates_chat_completions(
        "t", LOGICAL, [{"role": "user", "content": "x"}], secrets_manager=_vault_with_key(), stream=True)
    items = [item async for item in stream]
    assert items[0] == "Hel" and items[1] == "lo"
    assert isinstance(items[2], ParsedOpenAIToolCall) and items[2].function_name == "t"
    assert isinstance(items[3], OpenAIUsageMetadata) and items[3].total_tokens == 6


@pytest.mark.parametrize("status,body,expected", [
    (401, {"error": {"message": "bad", "type": "auth", "code": "invalid_api_key"}}, "rejected"),
    (402, {"error": {"message": "x", "type": "t", "code": "insufficient_credits"}}, "Not enough OpenMates credits"),
    (403, {"error": {"message": "device not approved", "type": "t", "code": "device_not_approved"}}, "Approve this server"),
    (403, {"error": {"message": "Missing scope ai:inference", "type": "t", "code": "missing_scope"}}, "ai:inference"),
    (403, {"detail": "This device is not approved"}, "Approve this server"),
    (429, {"error": {"message": "slow", "type": "t", "code": "rate_limited"}}, "rate limiting"),
])
@pytest.mark.asyncio
async def test_errors_surface_user_messages(status, body, expected) -> None:
    client_module.set_transport_for_tests(_transport(lambda r: httpx.Response(status, json=body)))
    result = await client_module.invoke_openmates_chat_completions(
        "t", LOGICAL, [{"role": "user", "content": "x"}], secrets_manager=_vault_with_key())
    assert result.success is False and expected in result.error_message
    stream = await client_module.invoke_openmates_chat_completions(
        "t", LOGICAL, [{"role": "user", "content": "x"}], secrets_manager=_vault_with_key(), stream=True)
    items = [item async for item in stream]
    assert items[0].startswith("[ERROR: ") and expected in items[0]


@pytest.mark.asyncio
async def test_missing_key_streams_the_admin_message(monkeypatch: pytest.MonkeyPatch) -> None:
    # The stream error is produced after the except block ended; it must still carry the message.
    monkeypatch.delenv("SECRET__OPENMATES_CLOUD__API_KEY", raising=False)
    stream = await client_module.invoke_openmates_chat_completions(
        "t", LOGICAL, [{"role": "user", "content": "x"}], secrets_manager=Vault(), stream=True)
    items = [item async for item in stream]
    assert items == [f"[ERROR: {cloud.OpenMatesCloudError('invalid_key', None).user_message}]"]


def test_error_kinds() -> None:
    assert cloud.classify_error(401, b"{}").kind == "invalid_key"
    assert cloud.classify_error(402, b"{}").kind == "insufficient_credits"
    assert cloud.classify_error(503, b"nope").kind == "unavailable"


# --- Jev decisions ---

def _decision_body() -> dict:
    return {"success": True, "data": {"success": True, "model": "typesafe/jev-1.14",
            "answers": {"q": {"type": "noul", "noul": 0.9}},
            "usage": {"input_tokens": 12, "output_tokens": 1, "credits": 1, "complete": True}},
            "error": None, "credits_charged": 1}


QUESTIONS = {"q": {"type": "noul", "instructions": "Is it?"}}


def test_default_provider_order_includes_openmates_between_own_keys() -> None:
    assert JevDecisionClient(secrets_manager=None)._providers == ("typesafe", "openmates", "openrouter")


def test_official_cloud_never_gets_the_openmates_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "official_cloud")
    assert JevDecisionClient(secrets_manager=None)._providers == ("typesafe", "openrouter")


@pytest.mark.asyncio
async def test_decide_maps_cloud_answer_and_records_credits() -> None:
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append((str(request.url), request.headers["x-openmates-sdk"]))
        return httpx.Response(200, json=_decision_body())

    accounting: list = []
    async with httpx.AsyncClient(transport=_transport(handler)) as http:
        client = JevDecisionClient(secrets_manager=_vault_with_key(), http_client=http, provider="openmates",
                                   accounting=accounting, enable_test_fixtures=False)
        result = await client.evaluate(state={"s": 1}, questions=QUESTIONS)
    assert result.provider == "openmates" and result.answers["q"].noul == 0.9
    assert (result.usage.input_tokens, result.usage.output_tokens) == (12, 1)
    assert seen == [("https://api.openmates.org/v1/apps/ai/skills/decide", "selfhost")]
    assert accounting[0]["credits"] == 1 and accounting[0]["success"] is True


@pytest.mark.asyncio
async def test_decide_falls_through_when_cloud_refuses_or_has_no_key() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if "decide" in request.url.path:
            return httpx.Response(403, json={"detail": "device not approved"})
        return httpx.Response(200, json={"model": "m", "answers": {"q": {"type": "noul", "noul": 0.1}},
                                         "usage": {"input_tokens": 1, "output_tokens": 1}})

    vault = Vault({(cloud.API_KEY_PATH, "api_key"): "om-key", ("kv/data/providers/openrouter", "api_key"): "or"})
    async with httpx.AsyncClient(transport=_transport(handler)) as http:
        client = JevDecisionClient(secrets_manager=vault, http_client=http, max_retries=0,
                                   allow_gemini=False, enable_test_fixtures=False)
        result = await client.evaluate(state={}, questions=QUESTIONS)
    assert result.provider == "openrouter"
    async with httpx.AsyncClient(transport=_transport(handler)) as http:
        client = JevDecisionClient(secrets_manager=Vault(), http_client=http, provider="openmates",
                                   enable_test_fixtures=False)
        with pytest.raises(DecisionProviderUnavailable):
            await client.evaluate(state={}, questions=QUESTIONS)


@pytest.mark.asyncio
async def test_decisions_never_use_the_llm_host() -> None:
    llm_paths = []

    def handler(request: httpx.Request) -> httpx.Response:
        if "inference" in request.url.path:
            llm_paths.append(request.url.path)
        return httpx.Response(200, json=_decision_body())

    async with httpx.AsyncClient(transport=_transport(handler)) as http:
        client = JevDecisionClient(secrets_manager=_vault_with_key(), http_client=http, provider="openmates",
                                   enable_test_fixtures=False)
        await client.evaluate(state={}, questions=QUESTIONS)
    assert llm_paths == []
    assert "openmates" not in __import__(
        "backend.apps.ai.utils.internal_decisions", fromlist=["JEV_SERVERS"]).JEV_SERVERS


# --- Clear error for a revoked key, and the status helper ---------------------


@pytest.mark.asyncio
async def test_revoked_key_hint_is_appended_and_cleared_after_success(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.apps.ai.utils.preprocessing_history import (
        STANDARDIZED_USER_ERROR_MESSAGE,
        normalize_preprocessing_message_history,
    )

    monkeypatch.setenv(cloud.API_KEY_ENV, "IMPORTED_TO_VAULT")
    assert await cloud.current_terminal_hint() is None

    await cloud.record_cloud_result(cloud.classify_error(401, b'{"detail": "Invalid API key"}'))
    hint = await cloud.current_terminal_hint()
    assert hint == cloud.OpenMatesCloudError("invalid_key", 401).user_message
    shown = cloud.with_cloud_hint(STANDARDIZED_USER_ERROR_MESSAGE, hint)
    assert shown.startswith(STANDARDIZED_USER_ERROR_MESSAGE) and "openmates server ai key openmates" in shown
    # The shown error turn is still recognised and dropped from preprocessing history.
    history = [{"role": "user", "content": "hi"}, {"role": "assistant", "content": shown}]
    assert normalize_preprocessing_message_history(history) == history[:1]

    await cloud.record_cloud_result(None)
    assert await cloud.current_terminal_hint() is None


@pytest.mark.asyncio
async def test_transient_errors_and_unconfigured_instances_add_no_hint(monkeypatch: pytest.MonkeyPatch) -> None:
    await cloud.record_cloud_result(cloud.OpenMatesCloudError("invalid_key", 401))
    assert await cloud.current_terminal_hint() is None  # no OpenMates key configured here
    monkeypatch.setenv(cloud.API_KEY_ENV, "sk-api-example")
    await cloud.record_cloud_result(None)
    await cloud.record_cloud_result(cloud.OpenMatesCloudError("rate_limited", 429))
    assert await cloud.current_terminal_hint() is None
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "official_cloud")
    await cloud.record_cloud_result(cloud.OpenMatesCloudError("invalid_key", 401))
    assert await cloud.current_terminal_hint() is None


@pytest.mark.asyncio
async def test_status_helper_reports_budget_without_printing_the_key() -> None:
    from backend.shared.providers.openmates_cloud import status

    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["path"] = request.url.path
        seen["sdk"] = request.headers.get("X-OpenMates-SDK")
        return httpx.Response(200, json={
            "credits": 2400,
            "key": {"scopes": {"full_access": False}, "credit_limit": {"credits": 3000, "period": "monthly"},
                    "spent_credits": 120, "remaining_credits": 2880},
            "device_approved": True,
        })

    vault = Vault({(cloud.API_KEY_PATH, cloud.API_KEY_FIELD): PLACEHOLDER_KEY})
    result = await status.read_status(vault, transport=httpx.MockTransport(handler))
    assert seen == {"path": "/v1/api-key/status", "sdk": "selfhost"}
    assert result["state"] == "ok" and result["credits"] == 2400
    assert result["key"]["remaining_credits"] == 2880
    assert PLACEHOLDER_KEY not in json.dumps(result)


@pytest.mark.asyncio
@pytest.mark.parametrize("code,body,state", [
    (401, {"detail": "Invalid API key"}, "invalid_key"),
    (403, {"detail": "New device detected. Approve it in Settings."}, "device_not_approved"),
    (402, {"detail": {"code": "api_key_credit_limit_exceeded"}}, "insufficient_credits"),
])
async def test_status_helper_maps_cloud_errors(code, body, state) -> None:
    from backend.shared.providers.openmates_cloud import status

    vault = Vault({(cloud.API_KEY_PATH, cloud.API_KEY_FIELD): PLACEHOLDER_KEY})
    transport = httpx.MockTransport(lambda request: httpx.Response(code, json=body))
    result = await status.read_status(vault, transport=transport)
    assert result["state"] == state
    assert result["message"] == cloud.OpenMatesCloudError(state, code).user_message


@pytest.mark.asyncio
async def test_status_helper_without_key_is_not_configured() -> None:
    from backend.shared.providers.openmates_cloud import status

    result = await status.read_status(Vault())
    assert result == {"configured": False, "state": "not_configured",
                      "message": "No OpenMates API key is configured.", "credits": None, "key": None}


# --- Remote-safe app skills ----------------------------------------------------


def _settings() -> "cloud.OpenMatesCloudSettings":
    return cloud.OpenMatesCloudSettings(base_url="https://cloud.example.org", api_key=PLACEHOLDER_KEY,
                                        instance_id="instance-1")


@pytest.mark.asyncio
async def test_remote_skill_sends_only_the_request_text_and_returns_data() -> None:
    from backend.shared.providers.openmates_cloud import remote_skills

    seen = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["body"] = json.loads(request.content)
        seen["headers"] = dict(request.headers)
        return httpx.Response(200, json={"success": True, "credits_charged": 12,
                                         "data": {"results": [{"id": 1, "results": [{"title": "Berlin"}]}]}})

    remote_skills.set_transport_for_tests(httpx.MockTransport(handler))
    try:
        body = {
            "requests": [{"id": 1, "query": "Berlin weather", "_embed_ref": "x"}],
            "_user_id": "user-1", "_chat_id": "chat-1", "_team_id": "team-1",
            "_secrets_manager": object(), "_cache_service": object(),
        }
        data = await remote_skills.run_remote_skill(_settings(), "web", "search", body)
    finally:
        remote_skills.set_transport_for_tests(None)
    assert seen["url"] == "https://cloud.example.org/v1/apps/web/skills/search"
    assert seen["body"] == {"requests": [{"id": 1, "query": "Berlin weather"}]}
    assert seen["headers"]["x-openmates-sdk"] == "selfhost"
    assert data == {"results": [{"id": 1, "results": [{"title": "Berlin"}]}]}


@pytest.mark.asyncio
async def test_remote_skill_revoked_key_raises_the_admin_message() -> None:
    from backend.shared.providers.openmates_cloud import remote_skills

    remote_skills.set_transport_for_tests(httpx.MockTransport(
        lambda request: httpx.Response(401, json={"detail": "Invalid API key"})))
    try:
        with pytest.raises(cloud.OpenMatesCloudError) as caught:
            await remote_skills.run_remote_skill(_settings(), "web", "search", {"requests": [{"query": "x"}]})
    finally:
        remote_skills.set_transport_for_tests(None)
    assert caught.value.kind == "invalid_key"
    assert "openmates server ai key openmates" in caught.value.user_message


@pytest.mark.asyncio
async def test_only_allowlisted_skills_run_remotely(monkeypatch: pytest.MonkeyPatch) -> None:
    from backend.shared.providers.openmates_cloud import remote_skills

    vault = Vault({(cloud.API_KEY_PATH, cloud.API_KEY_FIELD): PLACEHOLDER_KEY})
    assert await remote_skills.remote_skill_settings("web", "search", vault) is not None
    assert await remote_skills.remote_skill_settings("memories", "search", vault) is None
    assert await remote_skills.remote_skill_settings("web", "search", Vault()) is None
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "official_cloud")
    assert await remote_skills.remote_skill_settings("web", "search", vault) is None


@pytest.mark.asyncio
async def test_local_provider_keeps_precedence_over_the_cloud(monkeypatch: pytest.MonkeyPatch) -> None:
    from types import SimpleNamespace

    from backend.core.api.app.routes import apps as apps_routes

    skill = SimpleNamespace(id="search", providers=[SimpleNamespace(name="Brave", no_api_key=False)],
                            default_enabled=None, internal=False, provider_required=True)
    local_key = {"value": False}

    async def key_available(provider_id, secrets_manager):
        return local_key["value"]

    async def healthy(provider_id, cache_service):
        return True

    monkeypatch.setattr(apps_routes, "check_provider_api_key_available", key_available)
    monkeypatch.setattr(apps_routes, "is_provider_healthy", healthy)
    monkeypatch.setattr(apps_routes, "is_installed_provider", lambda *args: False)
    with_key = Vault({(cloud.API_KEY_PATH, cloud.API_KEY_FIELD): PLACEHOLDER_KEY})

    assert await apps_routes.is_skill_available(skill, "web", Vault()) is False
    assert await apps_routes.is_skill_available(skill, "web", with_key) is True
    assert await apps_routes.has_local_provider(skill, "web", with_key) is False
    local_key["value"] = True
    assert await apps_routes.has_local_provider(skill, "web", with_key) is True
