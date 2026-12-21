# backend/tests/test_apps_api.py
# contract-test-file: infrastructure
#
# Focused tests for custom app-skill routes registered by apps_api.py. These
# verify route wiring and auth/dependency integration without starting external
# providers or Celery tasks.

from __future__ import annotations

import base64
import hashlib
import importlib
import inspect
import re
import sys
import types
from pathlib import Path

import pytest
import yaml
from fastapi import FastAPI, HTTPException, Request, Response
from fastapi.testclient import TestClient
from pydantic import BaseModel, Field, TypeAdapter


class _StubLimiter:
    def limit(self, *_args, **_kwargs):
        def decorator(func):
            return func

        return decorator


limiter_stub = types.ModuleType("backend.core.api.app.services.limiter")
limiter_stub.limiter = _StubLimiter()
limiter_stub.api_key_or_remote_address = lambda _request: "test-client"
sys.modules.setdefault("backend.core.api.app.services.limiter", limiter_stub)

googleapiclient_stub = types.ModuleType("googleapiclient")
googleapiclient_discovery_stub = types.ModuleType("googleapiclient.discovery")
googleapiclient_errors_stub = types.ModuleType("googleapiclient.errors")
googleapiclient_discovery_stub.build = lambda *_args, **_kwargs: None
googleapiclient_errors_stub.HttpError = Exception
sys.modules.setdefault("googleapiclient", googleapiclient_stub)
sys.modules.setdefault("googleapiclient.discovery", googleapiclient_discovery_stub)
sys.modules.setdefault("googleapiclient.errors", googleapiclient_errors_stub)

tasks_stub = types.ModuleType("backend.core.api.app.tasks")
tasks_stub.__path__ = []
celery_config_stub = types.ModuleType("backend.core.api.app.tasks.celery_config")
celery_config_stub.app = types.SimpleNamespace(send_task=lambda *_args, **_kwargs: None)
sys.modules.setdefault("backend.core.api.app.tasks", tasks_stub)
sys.modules.setdefault("backend.core.api.app.tasks.celery_config", celery_config_stub)

cache_stub = types.ModuleType("backend.core.api.app.services.cache")
cache_stub.CacheService = object
directus_stub = types.ModuleType("backend.core.api.app.services.directus")
directus_stub.DirectusService = object
encryption_stub = types.ModuleType("backend.core.api.app.utils.encryption")
encryption_stub.EncryptionService = object
sys.modules.setdefault("backend.core.api.app.services.cache", cache_stub)
sys.modules.setdefault("backend.core.api.app.services.directus", directus_stub)
sys.modules.setdefault("backend.core.api.app.utils.encryption", encryption_stub)
sys.modules.setdefault("regex", re)


class CodeRunDirectFile(BaseModel):
    path: str
    content_base64: str
    language: str = ""
    is_target: bool = False


class CodeRunAppSkillRunItem(BaseModel):
    mode: str = "direct"
    entry_path: str | None = None
    files: list[CodeRunDirectFile] = Field(default_factory=list)
    chat_id: str | None = None
    target_embed_id: str | None = None
    selected_embed_ids: list[str] | None = None
    dependency_installs: list[object] = Field(default_factory=list)
    enable_internet: bool = True


class CodeRunAppSkillRequest(BaseModel):
    # Mirrors code_execution.CodeRunAppSkillRequest (explicit per-request E2B consent).
    allow_e2b_upload: bool = False
    requests: list[CodeRunAppSkillRunItem]


class CodeRunClientFile(BaseModel):
    embed_id: str
    code: str
    language: str = ""
    filename: str
    is_target: bool = False


class CodeRunAppSkillResult(BaseModel):
    execution_id: str
    status: str
    target_filename: str
    files: list[str]
    credits_per_minute: int = 5
    persisted_output: bool = False
    stream_path: str
    status_path: str


class CodeRunAppSkillResponseData(BaseModel):
    results: list[CodeRunAppSkillResult]


class CodeRunAppSkillResponse(BaseModel):
    success: bool = True
    data: CodeRunAppSkillResponseData


class CodeRunStartResponse(BaseModel):
    execution_id: str
    status: str
    target_filename: str
    files: list[str]
    credits_per_minute: int = 5


def collect_direct_code_run_files(item: CodeRunAppSkillRunItem):
    target_path = item.entry_path or (item.files[0].path if item.files else "main.py")
    return [file.model_dump() for file in item.files], target_path


async def start_code_run_execution(**_kwargs):
    raise AssertionError("test must patch start_code_run_execution")


async def _collect_code_files(*_args, **_kwargs):
    return [], "main.py"


async def _get_embed_metadata(*_args, **_kwargs):
    return {}


code_execution = types.ModuleType("backend.core.api.app.routes.code_execution")
code_execution.CODE_RUN_START_RATE_LIMIT = "10/minute"
code_execution.RUN_CREDITS_PER_MINUTE = 5
code_execution.CodeRunAppSkillRequest = CodeRunAppSkillRequest
code_execution.CodeRunAppSkillResponse = CodeRunAppSkillResponse
code_execution.CodeRunAppSkillResponseData = CodeRunAppSkillResponseData
code_execution.CodeRunAppSkillResult = CodeRunAppSkillResult
code_execution.CodeRunClientFile = CodeRunClientFile
code_execution.CodeRunStartResponse = CodeRunStartResponse
code_execution.collect_direct_code_run_files = collect_direct_code_run_files
code_execution._collect_code_files = _collect_code_files
code_execution._get_embed_metadata = _get_embed_metadata
code_execution.start_code_run_execution = start_code_run_execution

User = importlib.import_module("backend.core.api.app.models.user").User
apps_api = importlib.import_module("backend.core.api.app.routes.apps_api")
AppYAML = importlib.import_module("backend.shared.python_schemas.app_metadata_schemas").AppYAML
AppSkillDefinition = importlib.import_module("backend.shared.python_schemas.app_metadata_schemas").AppSkillDefinition
ProviderRef = importlib.import_module("backend.shared.python_schemas.app_metadata_schemas").ProviderRef
get_current_user_or_api_key = importlib.import_module(
    "backend.core.api.app.routes.auth_routes.auth_dependencies"
).get_current_user_or_api_key

REPO_ROOT = Path(__file__).resolve().parents[1]

for module_name, stub in (
    ("backend.core.api.app.services.limiter", limiter_stub),
    ("googleapiclient", googleapiclient_stub),
    ("googleapiclient.discovery", googleapiclient_discovery_stub),
    ("googleapiclient.errors", googleapiclient_errors_stub),
    ("backend.core.api.app.tasks", tasks_stub),
    ("backend.core.api.app.tasks.celery_config", celery_config_stub),
    ("backend.core.api.app.services.cache", cache_stub),
    ("backend.core.api.app.services.directus", directus_stub),
    ("backend.core.api.app.utils.encryption", encryption_stub),
):
    if sys.modules.get(module_name) is stub:
        sys.modules.pop(module_name)


def _b64(value: str) -> str:
    return base64.b64encode(value.encode("utf-8")).decode("ascii")


@pytest.mark.asyncio
# contract-test: direct surface=rest_api assertions=ai-decide.billing.bounded
async def test_decide_rest_billing_uses_only_server_result_native_credits() -> None:
    metadata = AppYAML.model_validate({"id": "ai", "name_translation_key": "ai", "description_translation_key": "ai.description", "skills": []})
    result = {"success": True, "model": "jev-1.14.0", "answers": {"ok": {"type": "noul", "noul": .9}},
              "usage": {"input_tokens": 15800, "output_tokens": 3, "credits": 2, "complete": True}}
    assert await apps_api.calculate_skill_credits(metadata, "decide", {"usage": {"credits": 0}}, result, app_id="ai") == 2
    with pytest.raises(HTTPException) as caught:
        await apps_api.calculate_skill_credits(metadata, "decide", {"usage": {"credits": 0}}, {}, app_id="ai")
    assert caught.value.status_code == 503


# contract-test: direct surface=rest_api assertions=ai-decide.request.bounded,ai-decide.billing.bounded
def test_decide_rest_preflight_validates_entire_request_and_quotes_fallback() -> None:
    body = {"state": "hello", "questions": {"ok": {"type": "noul", "instructions": "Is this a greeting?"}}}
    assert apps_api.get_variable_preflight_reserved_credits("ai", "decide", body) == 22
    with pytest.raises(HTTPException) as caught:
        apps_api.get_variable_preflight_reserved_credits("ai", "decide", {**body, "model": "other/model"})
    assert caught.value.status_code == 422


# contract-test: direct surface=rest_api assertions=app-skills.surface.semantic-parity,app-skills.search-relevance.optional-and-inferred
def test_dynamic_rest_schema_preserves_app_yml_field_constraints(monkeypatch) -> None:
    module_name = "backend.apps.rest_schema_contract"
    skill_module = types.ModuleType(module_name)
    monkeypatch.setitem(sys.modules, module_name, skill_module)

    app_yml = AppYAML.model_validate({
        "id": "rest_schema_contract",
        "name_translation_key": "apps.rest_schema_contract",
        "description_translation_key": "apps.rest_schema_contract.description",
        "skills": [{
            "id": "search",
            "name_translation_key": "app_skills.rest_schema_contract.search",
            "description_translation_key": "app_skills.rest_schema_contract.search.description",
            "class_path": "rest_schema_contract.ContractSkill",
            "tool_schema": {
                "type": "object",
                "properties": {
                    "countries": {
                        "type": "array", "items": {"type": "string"},
                        "minItems": 1, "maxItems": 2, "default": ["DE"],
                    },
                    "provider": {"type": "string", "enum": ["auto", "JobTech"]},
                    "requests": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "query": {"type": "string", "minLength": 2},
                                "count": {"type": "integer", "minimum": 1, "maximum": 20},
                                "relevance_criteria": {"type": "string", "maxLength": 1000},
                                "reference_images": {
                                    "type": "array", "items": {"type": "string"}, "maxItems": 3,
                                },
                                "legs": {
                                    "type": "array", "items": {
                                        "type": "object", "properties": {"origin": {"type": "string"}},
                                        "required": ["origin"],
                                    },
                                },
                                "model": {
                                    "type": "string", "enum": ["eleven_v4", "eleven_v4_turbo"],
                                    "default": "eleven_v4_turbo",
                                },
                            },
                            "required": ["query"],
                        },
                    },
                },
                "required": ["requests"],
            },
        }],
    })
    app = FastAPI()

    apps_api.register_app_and_skill_routes(app, {"rest_schema_contract": app_yml})

    openapi = app.openapi()
    operation = openapi["paths"]["/v1/apps/rest_schema_contract/skills/search"]["post"]
    request_ref = operation["requestBody"]["content"]["application/json"]["schema"]["$ref"]
    request_schema = openapi["components"]["schemas"][request_ref.rsplit("/", 1)[-1]]
    item_ref = request_schema["properties"]["requests"]["items"]["$ref"]
    item_schema = openapi["components"]["schemas"][item_ref.rsplit("/", 1)[-1]]
    count_schema = next(
        option for option in item_schema["properties"]["count"]["anyOf"]
        if option.get("type") == "integer"
    )
    relevance_schema = next(
        option for option in item_schema["properties"]["relevance_criteria"]["anyOf"]
        if option.get("type") == "string"
    )

    assert item_schema["properties"]["query"]["minLength"] == 2
    assert count_schema["minimum"] == 1
    assert count_schema["maximum"] == 20
    assert relevance_schema["maxLength"] == 1000
    assert item_schema["properties"]["model"]["enum"] == ["eleven_v4", "eleven_v4_turbo"]
    assert item_schema["properties"]["model"]["default"] == "eleven_v4_turbo"
    assert "relevance_criteria" not in item_schema["required"]
    references_schema = next(option for option in item_schema["properties"]["reference_images"]["anyOf"]
                             if option.get("type") == "array")
    assert references_schema["items"] == {"type": "string"}
    assert references_schema["maxItems"] == 3
    assert "reference_images" not in item_schema["required"]
    legs_schema = next(option for option in item_schema["properties"]["legs"]["anyOf"]
                       if option.get("type") == "array")
    leg_schema = openapi["components"]["schemas"][legs_schema["items"]["$ref"].rsplit("/", 1)[-1]]
    assert leg_schema["properties"]["origin"]["type"] == "string"
    assert leg_schema["required"] == ["origin"]

    route = next(route for route in app.routes if getattr(route, "path", None) ==
                 "/v1/apps/rest_schema_contract/skills/search" and "POST" in getattr(route, "methods", set()))
    request_model = inspect.signature(route.endpoint).parameters["request_body"].annotation
    assert set(request_model.model_fields) == {"requests", "countries", "provider"}
    parsed = request_model.model_validate({
        "countries": ["SE"], "provider": "JobTech", "requests": [{"query": "hi"}],
        "unexpected": "ignored", "_user_id": "forged", "api_key_hash": "forged",
    })
    serialized = parsed.model_dump()
    assert serialized["countries"] == ["SE"] and serialized["provider"] == "JobTech"
    assert serialized["requests"][0]["query"] == "hi"
    assert not {"unexpected", "_user_id", "api_key_hash"}.intersection(serialized)
    assert request_model.model_validate({"requests": [{"query": "hi"}]}).countries == ["DE"]
    with pytest.raises(ValueError):
        request_model.model_validate({"countries": [], "requests": [{"query": "hi"}]})
    assert request_model.model_validate({"requests": [{
        "query": "hi", "reference_images": ["first", "second", "third"], "legs": [{"origin": "Berlin"}],
    }]}).model_dump()["requests"][0]["reference_images"] == ["first", "second", "third"]
    for invalid_references in [[123], [True], [{"url": "forged"}], ["one", "two", "three", "four"]]:
        with pytest.raises(ValueError):
            request_model.model_validate({"requests": [{"query": "hi", "reference_images": invalid_references}]})
    with pytest.raises(ValueError):
        request_model.model_validate({"requests": [{"query": "hi", "legs": [{}]}]})


@pytest.mark.parametrize("schema_type,values", [
    ("string", ["first", "second"]), ("integer", [1, 2]),
    ("number", [1.5, 2.5]), ("boolean", [True, False]),
])
def test_dynamic_rest_primitive_array_types(schema_type, values) -> None:
    adapter = TypeAdapter(apps_api._json_schema_request_python_type({
        "type": "array", "items": {"type": schema_type},
    }))
    assert adapter.json_schema() == {"type": "array", "items": {"type": schema_type}}
    assert adapter.validate_python(values) == values


# contract-test: supporting surface=rest_api assertions=maps-search.discovery.bounded-provider-routing,maps-search.compatibility.regular-search
def test_maps_discovery_error_envelope_keeps_group_and_skips_charge(monkeypatch) -> None:
    captured: dict[str, object] = {"charges": [], "priced": []}
    user_info = {
        "user_id": "user-1",
        "api_key_encrypted_name": "key-name",
        "api_key_hash": "api-key-hash",
        "api_key_metadata": {"allowed_app_skills": ["maps.search"]},
        "device_hash": "device-hash",
    }

    async def fake_call_app_skill(**kwargs):
        request = kwargs["input_data"]["requests"][0]
        if request.get("categories") is not None:
            return {
                "provider": "Geoapify",
                "results": [{
                    "id": request["id"], "results": [], "provider": "Geoapify",
                    "status": "invalid_request", "error": "area.latitude: Input should be less than or equal to 90",
                }],
                "error": "area.latitude: Input should be less than or equal to 90",
            }
        return {"provider": "Google Maps", "results": [{"id": request["id"], "results": [{"name": "Cafe"}]}]}

    async def fake_calculate_skill_credits(**kwargs):
        captured["priced"].append(kwargs["result_data"]["provider"])
        return 0

    async def fake_charge_credits_via_internal_api(**kwargs):
        captured["charges"].append(kwargs)

    app_yml_data = yaml.safe_load((REPO_ROOT / "apps/maps/app.yml").read_text(encoding="utf-8"))
    app_yml_data["icon_image"] = app_yml_data["icon_image"].strip()
    app_yml = AppYAML.model_validate(app_yml_data)
    app = FastAPI()
    app.dependency_overrides[apps_api.get_session_or_api_key_info] = lambda: user_info
    app.dependency_overrides[apps_api.get_cache_service] = lambda: object()
    app.dependency_overrides[apps_api.get_directus_service] = lambda: object()
    monkeypatch.setattr(apps_api, "call_app_skill", fake_call_app_skill)
    monkeypatch.setattr(apps_api, "calculate_skill_credits", fake_calculate_skill_credits)
    monkeypatch.setattr(apps_api, "charge_credits_via_internal_api", fake_charge_credits_via_internal_api)
    apps_api.register_app_and_skill_routes(app, {"maps": app_yml})
    client = TestClient(app)

    failed = client.post("/v1/apps/maps/skills/search", json={"requests": [{
        "id": "invalid-area", "query": "Ruins near Berlin", "categories": ["ruins"],
        "area": {"latitude": 91, "longitude": 13.405, "radiusMeters": 10000},
    }]})
    assert failed.status_code == 200
    body = failed.json()
    assert body["success"] is False
    assert body["credits_charged"] == 0
    assert "latitude" in body["error"]
    assert body["data"]["provider"] == "Geoapify"
    assert "latitude" in body["data"]["error"]
    assert body["data"]["results"] == [{
        "id": "invalid-area", "results": [], "provider": "Geoapify",
        "status": "invalid_request", "error": "area.latitude: Input should be less than or equal to 90",
    }]
    assert captured == {"charges": [], "priced": []}

    regular = client.post("/v1/apps/maps/skills/search", json={"requests": [{
        "id": "regular", "query": "cafes in Berlin",
    }]})
    assert regular.status_code == 200
    regular_body = regular.json()
    assert regular_body["success"] is True
    assert regular_body["error"] is None
    assert regular_body["data"]["provider"] == "Google Maps"
    assert regular_body["data"]["results"][0]["id"] == "regular"
    assert captured == {"charges": [], "priced": ["Google Maps"]}


# contract-test: direct surface=rest_api assertions=billing.credits.idempotent-charge
def test_image_to_html_processing_response_defers_billing_to_worker() -> None:
    credits = apps_api.get_variable_result_credits(
        "code",
        "image_to_html",
        {"results": [{"task_id": "task-1", "embed_id": "embed-1", "status": "processing"}]},
    )

    assert credits == 0


@pytest.mark.asyncio
async def test_skill_provider_pricing_uses_provider_ref_display_name(monkeypatch) -> None:
    class FakeConfigManager:
        def get_provider_config(self, provider_id: str):
            assert provider_id == "google"
            return {"name": "Google Vertex AI", "description": "Google provider metadata",
                    "pricing": {"tokens": {"input": {"per_credit_unit": 200}}}}

    async def fake_fetch_provider_pricing(provider_id: str):
        assert provider_id == "google"
        return {"tokens": {"input": {"per_credit_unit": 200}}}

    monkeypatch.setattr(apps_api, "fetch_provider_pricing", fake_fetch_provider_pricing)

    providers = await apps_api.get_skill_providers_with_pricing(
        AppSkillDefinition(
            id="image_to_html",
            name_translation_key="app_skills.code.image_to_html",
            description_translation_key="app_skills.code.image_to_html.description",
            providers=[ProviderRef(name="google", display_name="Google")],
        ),
        "code",
        FakeConfigManager(),
    )

    assert providers[0].provider == "google"
    assert providers[0].name == "Google"


@pytest.mark.asyncio
@pytest.mark.parametrize("provider_id", ["openmates", "google"])
# contract-test: supporting surface=rest_api assertions=operational-monitoring.alerts.actionable-low-noise,app-skills.surface.semantic-parity
async def test_catalog_skips_absent_provider_level_pricing(monkeypatch, provider_id) -> None:
    class FakeConfigManager:
        def get_provider_config(self, requested_id: str):
            assert requested_id == provider_id
            return {"name": provider_id.title(), "description": "Provider metadata",
                    "models": [{"id": "model", "pricing": {"tokens": {"input": 1}}}]}

    async def unexpected_fetch(_provider_id: str):
        raise AssertionError("Absent provider pricing must not trigger an internal HTTP request")

    monkeypatch.setattr(apps_api, "fetch_provider_pricing", unexpected_fetch)
    providers = await apps_api.get_skill_providers_with_pricing(
        AppSkillDefinition(
            id="search", name_translation_key="test", description_translation_key="test",
            providers=[ProviderRef(name=provider_id)],
        ),
        "tasks", FakeConfigManager(),
    )
    assert len(providers) == 1
    assert providers[0].provider == provider_id
    assert providers[0].name == provider_id.title()
    assert providers[0].description == "Provider metadata"
    assert providers[0].pricing == {}


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=billing.surface.semantic-parity,app-skills.surface.semantic-parity
async def test_weather_direct_api_uses_flat_price_and_executed_provider() -> None:
    skill = AppSkillDefinition(
        id="forecast",
        name_translation_key="apps.weather.forecast",
        description_translation_key="apps.weather.forecast.description",
        pricing={"fixed": 1},
        providers=[
            ProviderRef(name="deutscher_wetterdienst", display_name="Deutscher Wetterdienst (DWD)"),
            ProviderRef(name="open_meteo", display_name="Open-Meteo"),
        ],
    )
    app = AppYAML(
        id="weather",
        name_translation_key="apps.weather",
        description_translation_key="apps.weather.description",
        skills=[skill],
    )

    class FakeConfigManager:
        def get_provider_config(self, provider_id: str):
            return {
                "provider_id": provider_id,
                "name": "Open-Meteo" if provider_id == "open_meteo" else "DWD",
                "region": "EU",
            }

    result = {
        "provider_id": "open_meteo",
        "results": [{"date": "day-1"}, {"date": "day-2"}, {"date": "day-3"}],
    }
    provider_info = apps_api.resolve_skill_provider_info(
        skill,
        "weather",
        FakeConfigManager(),
        result,
    )

    assert provider_info == {
        "model_used": None,
        "server_provider": "Open-Meteo",
        "server_region": "EU",
    }
    assert await apps_api.calculate_skill_credits(
        app_metadata=app,
        skill_id="forecast",
        input_data={"location": "London", "days": 3},
        result_data=result,
        app_id="weather",
    ) == 1


# contract-test: supporting surface=rest_api assertions=app-skills.surface.semantic-parity
def test_weather_direct_api_provider_attribution_fails_safe() -> None:
    skill = AppSkillDefinition(
        id="forecast",
        name_translation_key="apps.weather.forecast",
        description_translation_key="apps.weather.forecast.description",
        providers=[
            ProviderRef(name="deutscher_wetterdienst"),
            ProviderRef(name="open_meteo"),
        ],
    )

    class UnexpectedConfigManager:
        def get_provider_config(self, _provider_id: str):
            raise AssertionError("Unknown or mixed weather providers must not be looked up")

    for result_data in (
        {"provider_id": "unknown_weather", "results": []},
        [
            {"provider_id": "open_meteo", "results": []},
            {"provider_id": "deutscher_wetterdienst", "results": []},
        ],
        {"results": []},
    ):
        assert apps_api.resolve_skill_provider_info(
            skill,
            "weather",
            UnexpectedConfigManager(),
            result_data,
        ) == {
            "model_used": None,
            "server_provider": None,
            "server_region": None,
        }


@pytest.mark.asyncio
async def test_session_or_api_key_auth_preserves_device_approval_errors(monkeypatch) -> None:
    api_key_auth_module = importlib.import_module("backend.core.api.app.utils.api_key_auth")

    class FakeApiKeyAuthService:
        async def authenticate_api_key(self, api_key, request):
            assert api_key == "sk-api-test"
            raise api_key_auth_module.DeviceNotApprovedError("New device detected")

    monkeypatch.setattr(
        api_key_auth_module,
        "get_api_key_auth_service",
        lambda _request: FakeApiKeyAuthService(),
    )

    request = types.SimpleNamespace(headers={"Authorization": "Bearer sk-api-test"})

    with pytest.raises(HTTPException) as exc:
        await apps_api.get_session_or_api_key_info(
            request=request,
            response=Response(),
            cache_service=object(),
            directus_service=object(),
            refresh_token=None,
        )

    assert exc.value.status_code == 403
    assert exc.value.detail == "New device detected"


@pytest.mark.asyncio
# contract-test: direct surface=rest_api assertions=billing.surface.semantic-parity
async def test_session_auth_tags_apple_client_with_device_hash(monkeypatch) -> None:
    user = User(id="user-apple", username="alice", vault_key_id="vault-1", credits=10)

    async def fake_get_current_user(**_kwargs):
        return user

    monkeypatch.setattr(apps_api, "get_current_user", fake_get_current_user)

    request = types.SimpleNamespace(
        headers={
            "User-Agent": "OpenMates-Apple/1.2.3",
            "X-OpenMates-Client": "ios",
            "X-OpenMates-Bundle-ID": "org.openmates.app",
        }
    )

    result = await apps_api.get_session_or_api_key_info(
        request=request,
        response=Response(),
        cache_service=object(),
        directus_service=object(),
        refresh_token="session-token",
    )

    expected_hash = hashlib.sha256("user-apple:ios:org.openmates.app".encode()).hexdigest()
    assert result["user_id"] == "user-apple"
    assert result["api_key_hash"] is None
    assert result["device_hash"] == f"apple-ios:{expected_hash}"
    assert result["is_cli"] is False


@pytest.mark.asyncio
# contract-test: direct surface=rest_api assertions=billing.surface.semantic-parity
async def test_usage_summaries_use_apple_device_identifier(monkeypatch) -> None:
    usage_module = importlib.import_module("backend.core.api.app.services.directus.usage")
    usage = usage_module.UsageMethods(sdk=object(), encryption_service=object())
    monthly_calls: list[dict[str, object]] = []
    daily_calls: list[dict[str, object]] = []

    async def fake_update_summary(**kwargs):
        monthly_calls.append(kwargs)

    async def fake_update_daily_summary(**kwargs):
        daily_calls.append(kwargs)

    monkeypatch.setattr(usage, "_update_summary", fake_update_summary)
    monkeypatch.setattr(usage, "_update_daily_summary", fake_update_daily_summary)
    usage.sdk = types.SimpleNamespace(cache=types.SimpleNamespace(delete=lambda *_args, **_kwargs: None))

    async def fake_cache_delete(*_args, **_kwargs):
        return None

    usage.sdk.cache.delete = fake_cache_delete
    device_hash = "apple-ios:" + "a" * 64

    await usage._update_monthly_summaries(
        user_id_hash="user-hash",
        timestamp=1_720_000_000,
        credits_charged=2,
        chat_id=None,
        app_id="events",
        api_key_hash=None,
        device_hash=device_hash,
    )
    await usage._update_daily_summaries(
        user_id_hash="user-hash",
        timestamp=1_720_000_000,
        credits_charged=2,
        chat_id=None,
        app_id="events",
        api_key_hash=None,
        device_hash=device_hash,
    )

    assert any(call["identifier_value"] == device_hash for call in monthly_calls)
    assert any(call["identifier_value"] == device_hash for call in daily_calls)


@pytest.mark.asyncio
# contract-test: direct surface=rest_api assertions=billing.surface.semantic-parity
async def test_usage_details_filter_apple_device_identifier() -> None:
    usage_module = importlib.import_module("backend.core.api.app.services.directus.usage")
    captured_params: dict[str, object] = {}
    device_hash = "apple-ios:" + "b" * 64

    class FakeSDK:
        async def get_items(self, collection_name, params, no_cache=False):
            if collection_name == "usage_monthly_api_key_summaries":
                return [{
                    "id": "summary-1",
                    "user_id_hash": "user-hash",
                    "api_key_hash": device_hash,
                    "year_month": "2024-07",
                    "total_credits": 0,
                    "entry_count": 1,
                    "is_archived": False,
                    "archive_s3_key": None,
                }]
            captured_params.update(params)
            return []

    usage = usage_module.UsageMethods(sdk=FakeSDK(), encryption_service=object())

    entries = await usage.get_usage_entries_for_summary(
        user_id_hash="user-hash",
        user_vault_key_id="vault-1",
        summary_type="api_key",
        identifier=device_hash,
        year_month="2024-07",
    )

    assert entries == []
    assert captured_params["filter"]["device_hash"] == {"_eq": device_hash}
    assert "api_key_hash" not in captured_params["filter"]


def test_code_run_app_skill_route_starts_direct_run(monkeypatch) -> None:
    captured: dict[str, object] = {}

    async def fake_start_code_run_execution(**kwargs):
        captured.update(kwargs)
        return code_execution.CodeRunStartResponse(
            execution_id="exec-1",
            status="queued",
            target_filename="main.py",
            files=["main.py"],
        )

    user = User(id="user-1", username="alice", vault_key_id="vault-1", credits=10)
    app = FastAPI()
    monkeypatch.setitem(sys.modules, "backend.core.api.app.routes.code_execution", code_execution)
    app.dependency_overrides[get_current_user_or_api_key] = lambda: user
    app.dependency_overrides[apps_api.get_cache_service] = lambda: object()
    app.dependency_overrides[apps_api.get_directus_service] = lambda: object()
    app.dependency_overrides[apps_api.get_encryption_service] = lambda: object()

    monkeypatch.setattr(code_execution, "start_code_run_execution", fake_start_code_run_execution)
    apps_api._register_code_custom_routes(app, "code")

    response = TestClient(app).post(
        "/v1/apps/code/skills/run",
        json={
            "requests": [{
                "entry_path": "main.py",
                "files": [{"path": "main.py", "content_base64": _b64("print('ok')\n"), "language": "python"}],
            }]
        },
    )

    assert response.status_code == 200
    assert response.json() == {
        "success": True,
        "data": {
            "results": [{
                "execution_id": "exec-1",
                "status": "queued",
                "target_filename": "main.py",
                "files": ["main.py"],
                "credits_per_minute": code_execution.RUN_CREDITS_PER_MINUTE,
                "persisted_output": False,
                "stream_path": "/v1/code/run/exec-1/stream",
                "status_path": "/v1/code/run/exec-1",
            }]
        },
    }
    assert captured["current_user"] is user
    assert captured["chat_id"] is None
    assert captured["target_embed_id"] is None
    assert captured["target_path"] == "main.py"
    assert captured["enable_internet"] is True


# contract-test: direct surface=rest_api assertions=billing.access.authenticated-first-party,billing.credits.idempotent-charge
def test_code_run_app_skill_route_preserves_api_key_attribution(monkeypatch) -> None:
    captured: dict[str, object] = {}
    user = User(id="user-1", username="alice", vault_key_id="vault-1", credits=10)
    user_info = {
        "auth_source": "api_key",
        "user_id": user.id,
        "api_key_encrypted_name": "key-name",
        "api_key_hash": "api-key-hash",
        "api_key_metadata": {
            "full_access": False,
            "scopes": {"apps": {"mode": "selected", "allowed_skills": ["code:run"]}},
        },
        "device_hash": "device-hash",
    }

    async def fake_auth(request: Request):
        request.state.auth_info = user_info
        request.state.auth_source = "api_key"
        request.state.api_key_metadata = user_info["api_key_metadata"]
        return user

    async def fake_start_code_run_execution(**kwargs):
        captured["start"] = kwargs
        return code_execution.CodeRunStartResponse(
            execution_id="exec-1",
            status="queued",
            target_filename="main.py",
            files=["main.py"],
        )

    async def fake_require_api_key_budget_for_charge(_directus_service, *, user_info, requested_credits):
        captured["budget"] = {"user_info": user_info, "requested_credits": requested_credits}

    app = FastAPI()
    monkeypatch.setitem(sys.modules, "backend.core.api.app.routes.code_execution", code_execution)
    app.dependency_overrides[get_current_user_or_api_key] = fake_auth
    app.dependency_overrides[apps_api.get_cache_service] = lambda: object()
    app.dependency_overrides[apps_api.get_directus_service] = lambda: object()
    app.dependency_overrides[apps_api.get_encryption_service] = lambda: object()

    monkeypatch.setattr(code_execution, "start_code_run_execution", fake_start_code_run_execution)
    monkeypatch.setattr(apps_api, "require_api_key_budget_for_charge", fake_require_api_key_budget_for_charge)
    apps_api._register_code_custom_routes(app, "code")

    response = TestClient(app).post(
        "/v1/apps/code/skills/run",
        json={
            "requests": [{
                "entry_path": "main.py",
                "files": [{"path": "main.py", "content_base64": _b64("print('ok')\n"), "language": "python"}],
            }]
        },
    )

    assert response.status_code == 200
    budget = captured["budget"]
    assert budget["requested_credits"] == code_execution.RUN_CREDITS_PER_MINUTE
    assert budget["user_info"]["api_key_hash"] == "api-key-hash"
    assert budget["user_info"]["api_key_metadata"] == user_info["api_key_metadata"]
    assert budget["user_info"]["device_hash"] == "device-hash"
    assert captured["start"]["api_key_hash"] == "api-key-hash"
    assert captured["start"]["device_hash"] == "device-hash"


def test_internal_skill_omits_generic_rest_routes() -> None:
    app_yml = AppYAML.model_validate({
        "id": "workflows",
        "name_translation_key": "apps.workflows",
        "description_translation_key": "apps.workflows.description",
        "skills": [{
            "id": "run",
            "name_translation_key": "app_skills.workflows.run",
            "description_translation_key": "app_skills.workflows.run.description",
            "internal": True,
            "tool_schema": {
                "type": "object",
                "properties": {"workflow_id": {"type": "string"}},
                "required": ["workflow_id"],
            },
        }],
    })
    app = FastAPI()

    apps_api.register_app_and_skill_routes(app, {"workflows": app_yml})

    internal_skill_routes = [route for route in app.routes if route.path == "/v1/apps/workflows/skills/run"]
    assert internal_skill_routes == []


def test_internal_skill_policy_blocks_direct_rest_dispatch() -> None:
    registry = types.SimpleNamespace(
        get_metadata=lambda _app_id: types.SimpleNamespace(
            skills=[types.SimpleNamespace(id="run", internal=True, api_config=None)]
        )
    )

    with pytest.raises(HTTPException) as exc_info:
        apps_api.assert_rest_skill_execution_allowed(registry, "workflows", "run")

    assert exc_info.value.status_code == 403


# contract-test: direct surface=rest_api assertions=billing.credits.idempotent-charge
def test_apps_api_uses_image_to_html_result_declared_credits() -> None:
    result = {
        "results": [
            {"usage": {"model": "gemini", "credits_charged": 31, "e2b_render_seconds": 12.5}},
            {"usage": {"model": "gemini", "credits_charged": 42, "e2b_render_seconds": 61.0}},
        ]
    }

    assert apps_api.get_variable_result_credits("code", "image_to_html", result) == 73
    assert apps_api.get_variable_result_credits("code", "run", result) is None
    assert apps_api.get_variable_result_usage_details("code", "image_to_html", result, 1) == {
        "image_to_html_model": "gemini",
        "image_to_html_credits_charged": 42,
        "image_to_html_e2b_render_seconds": 61.0,
        "model_used": "gemini",
        "duration_second": 61.0,
    }


# contract-test: direct surface=rest_api assertions=billing.credits.idempotent-charge,audio-generate.billing.success-only,audio-speak.billing.success-only
def test_apps_api_uses_audio_result_declared_credits() -> None:
    generate_result = {
        "results": [
            {"status": "error", "credits_charged": None},
            {"status": "finished", "model": "eleven_text_to_sound_v2", "duration_seconds": 0.679, "credits_charged": 14},
        ]
    }
    speak_result = {
        "results": [
            {"status": "finished", "model": "eleven_flash_v2_5", "duration_seconds": 4.968, "credits_charged": 10},
        ]
    }
    processing_result = {
        "status": "processing",
        "results": [
            {"status": "processing", "task_id": "task-audio-1", "embed_id": "embed-audio-1"},
        ],
    }

    assert apps_api.get_variable_result_credits("audio", "generate", generate_result) == 14
    assert apps_api.get_variable_result_charge_items("audio", "generate", generate_result) == [(1, 14)]
    assert apps_api.get_variable_result_credits("audio", "speak", speak_result) == 10
    assert apps_api.get_variable_result_credits("audio", "speak", processing_result) == 0
    assert apps_api.get_variable_result_charge_items("audio", "speak", processing_result) == []
    assert apps_api.get_variable_result_credits("audio", "transcribe", generate_result) is None
    assert apps_api.get_variable_result_usage_details("audio", "generate", generate_result, 1) == {
        "model_used": "elevenlabs/eleven_text_to_sound_v2",
        "duration_second": 0.679,
    }
    assert apps_api.get_variable_preflight_reserved_credits(
        "audio",
        "generate",
        {"requests": [{"prompt": "success"}, {"prompt": "alert"}]},
    ) == 30
    assert apps_api.get_variable_preflight_reserved_credits(
        "audio",
        "speak",
        {"requests": [{"text": "  Hi  "}, {"text": "  Ok  ", "model": "eleven_multilingual_v2"}]},
    ) == 2


# contract-test: direct surface=rest_api assertions=billing.credits.idempotent-charge
def test_apps_api_calculates_image_to_html_preflight_reservation() -> None:
    assert apps_api.get_variable_preflight_reserved_credits(
        "code",
        "image_to_html",
        {"requests": [{"max_correction_passes": 0}, {"max_correction_passes": 2}]},
    ) == 2_000
    assert apps_api.get_variable_preflight_reserved_credits(
        "code",
        "run",
        {"requests": [{"max_correction_passes": 2}]},
    ) == 0


# contract-test: direct surface=rest_api assertions=billing.credits.idempotent-charge,audio-generate.billing.success-only
def test_audio_generate_route_charges_successful_result_indices(monkeypatch) -> None:
    captured: dict[str, object] = {"budget_checks": [], "charges": [], "sequence": []}
    user_info = {
        "user_id": "user-1",
        "api_key_encrypted_name": "key-name",
        "api_key_hash": "api-key-hash",
        "api_key_metadata": {"allowed_app_skills": ["audio.generate"]},
        "device_hash": "device-hash",
    }

    async def fake_call_app_skill(**kwargs):
        captured["sequence"].append("call")
        captured["input_data"] = kwargs["input_data"]
        return {
            "results": [
                {
                    "id": "failed",
                    "status": "error",
                    "prompt": "bad speech",
                    "duration_seconds": 1.0,
                    "byte_length": 0,
                    "credits_charged": None,
                    "error": "rejected",
                },
                {
                    "id": "ok",
                    "status": "finished",
                    "prompt": "soft success tick",
                    "model": "eleven_text_to_sound_v2",
                    "duration_seconds": 0.679,
                    "byte_length": 1234,
                    "credits_charged": 14,
                },
            ]
        }

    async def fake_require_api_key_budget_for_charge(_directus_service, *, user_info, requested_credits):
        captured["sequence"].append(f"budget:{requested_credits}")
        captured["budget_checks"].append({"user_info": user_info, "requested_credits": requested_credits})

    async def fake_charge_credits_via_internal_api(**kwargs):
        captured["charges"].append(kwargs)

    app_yml_data = yaml.safe_load((REPO_ROOT / "apps/audio/app.yml").read_text(encoding="utf-8"))
    app_yml_data["icon_image"] = app_yml_data["icon_image"].strip()
    app_yml = AppYAML.model_validate(app_yml_data)
    app = FastAPI()
    app.state.config_manager = types.SimpleNamespace(
        get_model_pricing=lambda *_args, **_kwargs: None,
        get_provider_config=lambda provider_id: {"name": provider_id, "region": None},
    )
    app.dependency_overrides[apps_api.get_session_or_api_key_info] = lambda: user_info
    app.dependency_overrides[apps_api.get_cache_service] = lambda: object()
    app.dependency_overrides[apps_api.get_directus_service] = lambda: object()
    monkeypatch.setattr(apps_api, "call_app_skill", fake_call_app_skill)
    monkeypatch.setattr(apps_api, "require_api_key_budget_for_charge", fake_require_api_key_budget_for_charge)
    monkeypatch.setattr(apps_api, "charge_credits_via_internal_api", fake_charge_credits_via_internal_api)
    apps_api.register_app_and_skill_routes(app, {"audio": app_yml})

    response = TestClient(app).post(
        "/v1/apps/audio/skills/generate",
        json={"requests": [{"prompt": "bad speech"}, {"prompt": "soft success tick"}]},
    )

    assert response.status_code == 200
    assert response.json()["credits_charged"] == 14
    assert captured["sequence"][:2] == ["budget:30", "call"]
    assert captured["budget_checks"][-1]["requested_credits"] == 14
    assert captured["charges"] == [{
        "user_id": "user-1",
        "user_id_hash": hashlib.sha256("user-1".encode()).hexdigest(),
        "credits": 14,
        "app_id": "audio",
        "skill_id": "generate",
        "usage_details": {
            "api_key_name": "key-name",
            "external_request": True,
            "units_processed": 1,
            "model_used": "elevenlabs/eleven_text_to_sound_v2",
            "server_provider": "elevenlabs",
            "server_region": None,
            "duration_second": 0.679,
        },
        "api_key_hash": "api-key-hash",
        "device_hash": "device-hash",
    }]


# contract-test: direct surface=rest_api assertions=billing.credits.idempotent-charge
def test_generated_image_to_html_route_preserves_base64_request(monkeypatch) -> None:
    captured: dict[str, object] = {}
    user_info = {
        "user_id": "user-1",
        "api_key_encrypted_name": "key-name",
        "api_key_hash": "api-key-hash",
        "api_key_metadata": {"allowed_app_skills": ["code.image_to_html"]},
        "device_hash": "device-hash",
    }

    async def fake_call_app_skill(**kwargs):
        captured.update(kwargs)
        return {"results": [{"task_id": "task-1", "embed_id": "embed-1", "status": "processing"}], "task_id": "task-1", "embed_id": "embed-1"}

    async def fake_require_api_key_budget_for_charge(_directus_service, *, user_info, requested_credits):
        captured["budget"] = {"user_info": user_info, "requested_credits": requested_credits}

    app_yml_data = yaml.safe_load((REPO_ROOT / "apps/code/app.yml").read_text(encoding="utf-8"))
    app_yml_data["icon_image"] = app_yml_data["icon_image"].strip()
    app_yml = AppYAML.model_validate(app_yml_data)
    app = FastAPI()
    app.state.config_manager = types.SimpleNamespace(get_model_pricing=lambda *_args, **_kwargs: None)
    app.dependency_overrides[apps_api.get_session_or_api_key_info] = lambda: user_info
    app.dependency_overrides[apps_api.get_cache_service] = lambda: object()
    app.dependency_overrides[apps_api.get_directus_service] = lambda: object()
    monkeypatch.setattr(apps_api, "call_app_skill", fake_call_app_skill)
    monkeypatch.setattr(apps_api, "require_api_key_budget_for_charge", fake_require_api_key_budget_for_charge)
    monkeypatch.setattr(apps_api, "_register_code_custom_routes", lambda *_args, **_kwargs: None)
    apps_api.register_app_and_skill_routes(app, {"code": app_yml})

    encoded = _b64("png-bytes")
    response = TestClient(app).post(
        "/v1/apps/code/skills/image_to_html",
        json={
            "requests": [{
                "image_base64": encoded,
                "mime_type": "image/png",
                "filename": "fixture.png",
                "max_correction_passes": 0,
            }]
        },
    )

    assert response.status_code == 200
    assert captured["input_data"] == {
        "requests": [{
            "image_base64": encoded,
            "mime_type": "image/png",
            "filename": "fixture.png",
            "max_correction_passes": 0,
            "source_image": None,
            "id": None,
        }]
    }
    assert captured["budget"] == {"user_info": user_info, "requested_credits": 500}


def test_models3d_custom_route_resolves_only_the_callers_uploaded_image(monkeypatch) -> None:
    captured: dict[str, object] = {}
    user = User(id="user-1", username="alice", vault_key_id="vault-1", credits=10)
    expected_user_hash = hashlib.sha256(user.id.encode()).hexdigest()
    user_info = {
        "user_id": user.id,
        "api_key_encrypted_name": "",
        "api_key_hash": "api-key-hash",
        "api_key_metadata": {"allowed_app_skills": ["models3d.generate"]},
        "device_hash": None,
    }

    class FakeCache:
        async def get_user_vault_key_id(self, user_id):
            assert user_id == user.id
            return "vault-1"

        async def get_embed_from_cache(self, embed_id):
            assert embed_id == "embed-chair"
            return {
                "embed_id": embed_id,
                "user_id": user.id,
                "vault_wrapped_aes_key": "wrapped-aes-key",
                "aes_nonce": "nonce-b64",
                "aes_key": "plaintext-must-not-forward",
                "files": {"original": {"s3_key": "inputs/chair.png", "format": "png"}},
            }

    class FakeEmbedService:
        called = False

        async def get_embed_by_id(self, embed_id):
            self.called = True
            assert embed_id == "embed-chair"
            return {"embed_id": embed_id, "hashed_user_id": expected_user_hash}

    async def fake_call_app_skill(**kwargs):
        captured.update(kwargs)
        return {"task_id": "task-model-1", "status": "processing"}

    async def fake_require_api_key_budget_for_charge(directus_service, *, user_info, requested_credits):
        captured["budget"] = {
            "directus_service": directus_service,
            "user_info": user_info,
            "requested_credits": requested_credits,
        }

    fake_embed_service = FakeEmbedService()
    app = FastAPI()
    app.dependency_overrides[apps_api.get_session_or_api_key_info] = lambda: user_info
    app.dependency_overrides[apps_api.get_cache_service] = lambda: FakeCache()
    app.dependency_overrides[apps_api.get_directus_service] = lambda: types.SimpleNamespace(embed=fake_embed_service)
    monkeypatch.setattr(apps_api, "call_app_skill", fake_call_app_skill)
    monkeypatch.setattr(apps_api, "require_api_key_budget_for_charge", fake_require_api_key_budget_for_charge)
    apps_api._register_models3d_custom_routes(app, "models3d")
    route = next(route for route in app.routes if route.path == "/v1/apps/models3d/skills/generate")
    assert "request" in inspect.signature(route.endpoint).parameters

    response = TestClient(app).post(
        "/v1/apps/models3d/skills/generate",
        json={"image_embed_refs": ["embed-chair"]},
    )

    assert response.status_code == 200
    assert response.json() == {
        "success": True,
        "data": {"task_id": "task-model-1", "status": "processing"},
        "error": None,
        "credits_charged": None,
    }
    assert captured["input_data"] == {
        "image_embed_refs": ["embed-chair"],
        "_file_path_index": {"embed-chair": "embed-chair"},
        "_user_vault_key_id": "vault-1",
        "input_embed_records": {
            "embed-chair": {
                "embed_id": "embed-chair",
                "vault_wrapped_aes_key": "wrapped-aes-key",
                "aes_nonce": "nonce-b64",
                "files": {"original": {"s3_key": "inputs/chair.png", "format": "png"}},
            }
        },
    }
    assert "plaintext-must-not-forward" not in str(captured["input_data"])
    assert captured["enforce_rest_exposure_policy"] is False
    assert captured["user_info"] is user_info
    assert captured["budget"]["user_info"] is user_info
    assert captured["budget"]["requested_credits"] == 25
    assert fake_embed_service.called is False


@pytest.mark.asyncio
@pytest.mark.parametrize("provider_name,provider_id,configured,priced", [
    ("MissingCatalog", "missingcatalog", False, False),
    ("LicensedCatalog", "licensedcatalog", True, True),
    ("Remotion", "remotion", False, False),
    ("OptionalCatalog", "optionalcatalog", False, False),
    ("PublicTimetable", "publictimetable", True, False),
    ("ProductCatalog", "productcatalog", True, False),
])
# contract-test: supporting surface=rest_api assertions=operational-monitoring.alerts.actionable-low-noise,app-skills.surface.semantic-parity
async def test_catalog_optional_pricing_keeps_provider_ids_and_skill_tariffs(
    monkeypatch, provider_name, provider_id, configured, priced,
):
    class ConfigManager:
        def get_provider_config(self, requested_id):
            assert requested_id == provider_id
            if not configured:
                return None
            return {"name": provider_name, "description": "Provider metadata",
                    **({"pricing": {"per_request_credits": 5}} if priced else {})}

    calls = []

    async def fetch(requested_id):
        calls.append(requested_id)
        assert priced
        return {"per_unit": {"credits": 5}}

    monkeypatch.setattr(apps_api, "fetch_provider_pricing", fetch)
    providers = await apps_api.get_skill_providers_with_pricing(
        AppSkillDefinition(
            id="search", name_translation_key="test", description_translation_key="test",
            pricing={"fixed": 5}, providers=[ProviderRef(name=provider_name)],
        ), "test", ConfigManager(),
    )
    assert providers[0].provider == "skill"
    assert providers[0].pricing == {"fixed": 5}
    assert providers[1].provider == provider_id
    assert providers[1].name == provider_name
    assert providers[1].description == ("Provider metadata" if configured else "")
    assert providers[1].pricing == ({"per_unit": {"credits": 5}} if priced else {})
    assert calls == ([provider_id] if priced else [])
