"""Real-inference test models: one setting, two tiers, pinned to one host in CI."""

# contract-test-file: infrastructure

import json
from pathlib import Path

import pytest
import yaml

from backend.apps.ai.utils import llm_utils, self_host_routes
from backend.shared.testing import real_inference_models

ROOT = Path(__file__).parents[2]
PINNED = {
    "OPENMATES_CI_REAL_INFERENCE": "1",
    "OPENMATES_TEST_MODELS": json.dumps({"simple": {"provider": "my_provider", "model": "my-model", "host": "my_host"}}),
}


def _catalog(servers):
    return {"models": [{
        "id": "my-model", "default_server": servers[0]["id"], "servers": servers,
        "external_ids": {"openrouter": "example/my-model"},
    }]}


def _server(server_id):
    return {"id": server_id, "model_id": "my-model", "region": "US", "country": "US"}


@pytest.fixture(autouse=True)
def _reset_credentials():
    yield
    self_host_routes.set_configured_servers_for_tests(None)


def _use(monkeypatch, catalog, env):
    monkeypatch.setattr(llm_utils.config_manager, "get_provider_config", lambda provider: catalog)
    for name in ("OPENMATES_CI_REAL_INFERENCE", "OPENMATES_TEST_MODELS"):
        monkeypatch.delenv(name, raising=False)
    for name, value in env.items():
        monkeypatch.setenv(name, value)


def test_tiers_are_haiku_and_sonnet_on_the_anthropic_api():
    models = real_inference_models.load_real_inference_models({})
    assert models["simple"].model_id == "anthropic/claude-haiku-5-5"
    assert models["complex"].model_id == "anthropic/claude-sonnet-5-6"
    assert {m.host for m in models.values()} == {"anthropic"}
    catalog = yaml.safe_load((ROOT / "backend/providers/anthropic.yml").read_text())["models"]
    for model in models.values():
        entry = next(m for m in catalog if m["id"] == model.model)
        assert model.host in {server["id"] for server in entry["servers"]}


def test_unknown_tier_is_refused():
    with pytest.raises(real_inference_models.RealInferenceModelConfigError):
        real_inference_models.real_inference_model("gemini")


def test_ci_pins_the_test_model_to_its_host_without_fallback(monkeypatch):
    # The catalog default is another host and OpenRouter would be the implicit fallback.
    _use(monkeypatch, _catalog([_server("other_host"), _server("my_host")]), PINNED)
    assert llm_utils.resolve_default_server_from_provider_config("my_provider/my-model") == (
        "my_host", "my_host/my-model"
    )
    assert llm_utils.resolve_fallback_servers_from_provider_config("my_provider/my-model") == []


def test_missing_pinned_host_fails_instead_of_rerouting(monkeypatch):
    _use(monkeypatch, _catalog([_server("other_host")]), PINNED)
    with pytest.raises(real_inference_models.RealInferenceModelConfigError, match="no host 'my_host'"):
        llm_utils.resolve_default_server_from_provider_config("my_provider/my-model")


def test_routing_is_unchanged_outside_real_inference_ci(monkeypatch):
    _use(monkeypatch, _catalog([_server("other_host"), _server("my_host")]), {
        "OPENMATES_TEST_MODELS": PINNED["OPENMATES_TEST_MODELS"],
    })
    assert llm_utils.resolve_fallback_servers_from_provider_config("my_provider/my-model") == [
        "my_host/my-model", "openrouter/example/my-model",
    ]
