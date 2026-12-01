"""Models with an OpenRouter id fall back to OpenRouter when the direct host fails."""

# contract-test-file: infrastructure

import pytest

from backend.apps.ai.utils import llm_utils, self_host_routes


def _catalog(servers, external_ids):
    return {
        "models": [
            {
                "id": "my-model",
                "default_server": servers[0]["id"],
                "servers": servers,
                "external_ids": external_ids,
            }
        ]
    }


def _direct(server_id="my_provider"):
    return {"id": server_id, "model_id": "my-model", "region": "US", "country": "US"}


def _use(monkeypatch, catalog, configured=None):
    monkeypatch.setattr(llm_utils.config_manager, "get_provider_config", lambda provider: catalog)
    self_host_routes.set_configured_servers_for_tests(configured)


@pytest.fixture(autouse=True)
def _reset_credentials():
    yield
    self_host_routes.set_configured_servers_for_tests(None)


def test_implicit_openrouter_fallback_is_appended_last(monkeypatch):
    _use(monkeypatch, _catalog([_direct()], {"openrouter": "example/my-model"}))
    assert llm_utils.resolve_fallback_servers_from_provider_config("my_provider/my-model") == [
        "openrouter/example/my-model"
    ]


def test_explicit_openrouter_server_is_not_duplicated(monkeypatch):
    explicit = {"id": "openrouter", "model_id": "example/my-model", "region": "US", "country": "US"}
    _use(monkeypatch, _catalog([_direct(), explicit], {"openrouter": "example/my-model"}))
    assert llm_utils.resolve_fallback_servers_from_provider_config("my_provider/my-model") == [
        "openrouter/example/my-model"
    ]


def test_no_openrouter_id_means_no_implicit_fallback(monkeypatch):
    _use(monkeypatch, _catalog([_direct()], {"lmarena": "my-model"}))
    assert llm_utils.resolve_fallback_servers_from_provider_config("my_provider/my-model") == []


def test_implicit_fallback_skipped_when_openrouter_key_known_missing(monkeypatch):
    _use(monkeypatch, _catalog([_direct()], {"openrouter": "example/my-model"}), configured={"my_provider"})
    assert llm_utils.resolve_fallback_servers_from_provider_config("my_provider/my-model") == []


def test_catalog_openrouter_ids_exist_for_gemini_flash():
    import yaml
    from pathlib import Path

    models = yaml.safe_load((Path(__file__).parents[1] / "providers/google.yml").read_text())["models"]
    flash = next(m for m in models if m["id"] == "gemini-3.8-flash")
    assert flash["external_ids"]["openrouter"] == "google/gemini-3.8-flash"
