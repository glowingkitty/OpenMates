# contract-test-file: infrastructure
# backend/tests/test_self_host_openrouter_routes.py
#
# Purpose: a self-hosted instance with only an OpenRouter key routes every
# internal LLM step (preprocessing, safety, sanitization, metadata, main
# answer) through OpenRouter instead of failing host by host, and the official
# cloud keeps its catalog routes.
# Architecture: docs/self-hosting/setup.md ("One OpenRouter key")

import pytest

try:
    from backend.apps.ai.llm_providers.openai_shared import (
        ParsedOpenAIToolCall,
        UnifiedOpenAIResponse,
    )
    from backend.apps.ai.utils import llm_utils, self_host_routes
except ImportError as exc:
    pytest.skip(f"Backend AI dependencies not installed: {exc}", allow_module_level=True)


@pytest.fixture(autouse=True)
def _self_host(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "self_host")
    yield
    self_host_routes.set_configured_servers_for_tests(None)


def _only(*servers: str) -> None:
    self_host_routes.set_configured_servers_for_tests(servers)


def test_gemini_routes_move_to_openrouter_when_only_openrouter_has_a_key() -> None:
    _only("openrouter")
    routes = ["google_ai_studio/gemini-3.8-flash", "google/gemini-3.8-flash"]
    assert self_host_routes.adapt_routes("google/gemini-3.8-flash", routes) == [
        "openrouter/google/gemini-3.8-flash"
    ]


def test_permitted_catalog_hosts_still_reach_openrouter() -> None:
    # The main answer passes the model's permitted catalog hosts; OpenRouter is
    # never among them, so filtering after the rewrite left no route at all.
    _only("openrouter")
    routes = ["google_ai_studio/gemini-3.8-flash", "google/gemini-3.8-flash"]
    assert self_host_routes.permit_then_adapt(
        "google/gemini-3.8-flash", routes, {"google_ai_studio", "google"},
    ) == ["openrouter/google/gemini-3.8-flash"]


def test_hosts_the_user_disabled_are_not_carried_over_to_openrouter() -> None:
    _only("openrouter")
    routes = ["google_ai_studio/gemini-3.8-flash", "google/gemini-3.8-flash"]
    assert self_host_routes.permit_then_adapt("google/gemini-3.8-flash", routes, set()) == []


def test_catalog_openrouter_server_is_used_for_the_sanitization_model() -> None:
    _only("openrouter")
    routes = ["groq/openai/gpt-oss-safeguard-20b", "openrouter/openai/gpt-oss-safeguard-20b"]
    assert self_host_routes.adapt_routes("openai/gpt-oss-safeguard-20b", routes) == [
        "openrouter/openai/gpt-oss-safeguard-20b"
    ]


def test_mercury_is_substituted_because_openrouter_does_not_carry_it() -> None:
    _only("openrouter")
    assert self_host_routes.adapt_routes("inception/mercury-3", ["inception/mercury-3"]) == [
        "openrouter/google/gemini-3.5-flash-lite"
    ]


def test_configured_hosts_stay_first_and_unchanged() -> None:
    _only("openrouter", "google_ai_studio")
    routes = ["google_ai_studio/gemini-3.8-flash", "google/gemini-3.8-flash"]
    assert self_host_routes.adapt_routes("google/gemini-3.8-flash", routes) == [
        "google_ai_studio/gemini-3.8-flash", "openrouter/google/gemini-3.8-flash"
    ]


def test_no_rewrite_without_openrouter_key_or_on_the_official_cloud(monkeypatch: pytest.MonkeyPatch) -> None:
    routes = ["google_ai_studio/gemini-3.8-flash", "google/gemini-3.8-flash"]
    _only("google_ai_studio")
    assert self_host_routes.adapt_routes("google/gemini-3.8-flash", routes) == routes
    _only("openrouter")
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "official_cloud")
    assert self_host_routes.adapt_routes("google/gemini-3.8-flash", routes) == routes


@pytest.mark.asyncio
async def test_credential_probe_reads_vault_then_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    class Vault:
        async def get_secret(self, secret_path: str, secret_key: str):
            return "sk-or-test" if secret_path == "kv/data/providers/openrouter" else None

    for _, _, env_key in self_host_routes.SERVER_CREDENTIALS.values():
        if env_key:
            monkeypatch.delenv(env_key, raising=False)
    monkeypatch.setenv("SECRET__GROQ__API_KEY", "IMPORTED_TO_VAULT")
    found = await self_host_routes.refresh_configured_servers(Vault(), force=True)
    assert found == frozenset({"openrouter"})


@pytest.mark.asyncio
async def test_preprocessing_with_only_openrouter_calls_openrouter_once(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, str]] = []

    async def openrouter_provider(**kwargs):
        calls.append(("openrouter", kwargs["model_id"]))
        return UnifiedOpenAIResponse(
            task_id="test", model_id=kwargs["model_id"], success=True,
            tool_calls_made=[ParsedOpenAIToolCall(
                tool_call_id="ok", function_name="expected_tool",
                function_arguments_raw="{}", function_arguments_parsed={},
            )],
        )

    async def must_not_be_called(**kwargs):
        raise AssertionError(f"host without a key was called: {kwargs['model_id']}")

    class CacheServiceWithoutClient:
        @property
        async def client(self):
            return None

    async def keep_state(*_args, **_kwargs):
        return self_host_routes._configured_servers

    _only("openrouter")
    monkeypatch.setattr(self_host_routes, "refresh_configured_servers", keep_state)
    monkeypatch.setattr(
        llm_utils, "_get_provider_client",
        lambda prefix: openrouter_provider if prefix == "openrouter" else must_not_be_called,
    )
    monkeypatch.setattr(llm_utils, "CacheService", CacheServiceWithoutClient)

    result = await llm_utils.call_preprocessing_llm(
        task_id="test",
        model_id="google/gemini-3.5-flash-lite",
        message_history=[{"role": "user", "content": "classify this"}],
        tool_definition={"type": "function", "function": {
            "name": "expected_tool", "parameters": {"type": "object", "properties": {}}}},
        fallback_models=["inception/mercury-3", "google/gemini-3.5-flash-lite"],
    )

    assert result.arguments == {}
    assert calls == [("openrouter", "google/gemini-3.5-flash-lite")]
