# backend/tests/test_feature_availability_service.py
#
# Contract tests for the simplified feature availability model. Features are
# enabled by default unless metadata explicitly marks them off or an admin
# override disables them.
#
# Spec: docs/specs/simplified-feature-availability/spec.yml

from pathlib import Path

from fastapi import FastAPI
from fastapi.testclient import TestClient
import yaml

from backend.core.api.app.routes import features as features_route
from backend.core.api.app.services.feature_availability_service import (
    FeatureAvailabilityService,
    FeatureDefinition,
    PLATFORM_FEATURES,
    migrate_legacy_disabled_apps,
)
from backend.core.api.app.routes.features import _definitions_from_raw_manifests


BACKEND_CONFIG_DIR = Path(__file__).resolve().parents[1] / "config"
UNRELEASED_PLATFORM_FEATURES = {
    "platform:teams",
    "platform:plans",
}
UNRELEASED_AI_APPS = {
    "app:plans",
}


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_features_are_enabled_by_default() -> None:
    service = FeatureAvailabilityService(
        definitions=[FeatureDefinition(id="skill:web:search", kind="skill")],
        config={},
    )

    assert service.is_enabled("skill:web:search") is True
    assert service.explain("skill:web:search").effective_enabled is True


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_default_enabled_false_requires_admin_enable() -> None:
    feature = FeatureDefinition(id="embed:code:application", kind="embed", default_enabled=False)

    disabled_service = FeatureAvailabilityService(definitions=[feature], config={})
    enabled_service = FeatureAvailabilityService(
        definitions=[feature],
        config={"feature_overrides": {"enabled": ["embed:code:application"], "disabled": []}},
    )

    assert disabled_service.is_enabled("embed:code:application") is False
    assert enabled_service.is_enabled("embed:code:application") is True


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_disabled_parent_disables_children_unless_child_explicitly_enabled() -> None:
    definitions = [
        FeatureDefinition(id="app:videos", kind="app"),
        FeatureDefinition(id="skill:videos:create", kind="skill", parent_id="app:videos"),
        FeatureDefinition(id="embed:videos:video", kind="embed", parent_id="app:videos"),
    ]
    service = FeatureAvailabilityService(
        definitions=definitions,
        config={
            "feature_overrides": {
                "enabled": ["skill:videos:create"],
                "disabled": ["app:videos"],
            }
        },
    )

    assert service.is_enabled("app:videos") is False
    assert service.is_enabled("skill:videos:create") is True
    assert service.is_enabled("embed:videos:video") is False


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_sparse_disabled_feature_ids_do_not_list_enabled_defaults() -> None:
    definitions = [
        FeatureDefinition(id="app:web", kind="app"),
        FeatureDefinition(id="embed:code:application", kind="embed", default_enabled=False),
        FeatureDefinition(id="platform:projects", kind="platform", default_enabled=False),
    ]
    service = FeatureAvailabilityService(
        definitions=definitions,
        config={"feature_overrides": {"enabled": ["platform:projects"], "disabled": ["app:videos"]}},
    )

    assert service.list_disabled_feature_ids() == ["app:videos", "embed:code:application"]


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_unfinished_platform_features_are_default_disabled() -> None:
    disabled_platform_ids = {
        definition.id
        for definition in PLATFORM_FEATURES
        if definition.kind == "platform" and definition.default_enabled is False
    }

    assert disabled_platform_ids >= {
        "platform:apple-watch",
        "platform:ios",
        "platform:macos",
        "platform:plans",
        "platform:teams",
    }


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_released_workflows_and_event_search_are_on_by_default() -> None:
    # Owner decision 22 Nov: Workflows and event search are released, so they are
    # on through their own defaults, not through an enabled override.
    workflows = next(definition for definition in PLATFORM_FEATURES if definition.id == "platform:workflows")
    assert workflows.default_enabled is True
    # Owner decision 30 Nov: Projects are released the same way.
    projects = next(definition for definition in PLATFORM_FEATURES if definition.id == "platform:projects")
    assert projects.default_enabled is True
    # Owner decision 30 Nov: Tasks are released together with Projects.
    tasks = next(definition for definition in PLATFORM_FEATURES if definition.id == "platform:tasks")
    assert tasks.default_enabled is True
    events_manifest = yaml.safe_load((BACKEND_CONFIG_DIR.parent / "apps" / "events" / "app.yml").read_text(encoding="utf-8"))
    search = next(skill for skill in events_manifest["skills"] if skill["id"] == "search")
    assert search.get("default_enabled", True) is True


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_release_config_disables_unreleased_surfaces_while_dev_enables_them() -> None:
    release_config = yaml.safe_load((BACKEND_CONFIG_DIR / "backend_config.yml").read_text(encoding="utf-8"))
    dev_config = yaml.safe_load((BACKEND_CONFIG_DIR / "backend_config.dev.yml").read_text(encoding="utf-8"))

    release_overrides = release_config["feature_overrides"]
    dev_overrides = dev_config["feature_overrides"]

    assert UNRELEASED_PLATFORM_FEATURES.isdisjoint(release_overrides["enabled"])
    assert UNRELEASED_PLATFORM_FEATURES | UNRELEASED_AI_APPS <= set(release_overrides["disabled"])
    # Released features need no override: neither listed as enabled nor disabled.
    for released in ("platform:workflows", "skill:events:search", "platform:projects", "app:projects"):
        assert released not in (release_overrides.get("enabled") or [])
        assert released not in release_overrides["disabled"]
    assert "app:workflows" not in release_overrides["disabled"]
    assert UNRELEASED_PLATFORM_FEATURES <= set(dev_overrides["enabled"])
    assert UNRELEASED_AI_APPS.isdisjoint(dev_overrides["disabled"])


PREPARED_FEATURES = (
    "skill:openmates:start-chat",
    "skill:openmates:list-spawned-chats",
    "skill:openmates:read-spawned-chat",
    "skill:openmates:send-to-spawned-chat",
    "skill:openmates:report-to-creator",
    "embed:slides:template",
    "focus:slides:design_template",
    "focus:slides:plan_presentation",
    "skill:design:get_design",
)


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_prepared_features_are_off_in_release_config_and_on_in_dev() -> None:
    """Features prepared for a later release stay unreachable on production and self-hosted."""
    apps_dir = Path(__file__).resolve().parents[1] / "apps"
    definitions = _definitions_from_raw_manifests(str(apps_dir))
    known = {definition.id for definition in definitions}
    assert set(PREPARED_FEATURES) <= known

    release = FeatureAvailabilityService(
        definitions, yaml.safe_load((BACKEND_CONFIG_DIR / "backend_config.yml").read_text(encoding="utf-8"))
    )
    dev = FeatureAvailabilityService(
        definitions, yaml.safe_load((BACKEND_CONFIG_DIR / "backend_config.dev.yml").read_text(encoding="utf-8"))
    )
    for feature_id in PREPARED_FEATURES:
        assert release.is_enabled(feature_id) is False, feature_id
        assert dev.is_enabled(feature_id) is True, feature_id


# contract-test: supporting surface=rest_api assertions=app-skills.execution.registered-validated
def test_browse_and_existing_web_tools_are_enabled_in_production_and_dev() -> None:
    from backend.core.api.app.services.skill_registry import filter_app_components_by_availability

    apps_dir = Path(__file__).resolve().parents[1] / "apps"
    definitions = _definitions_from_raw_manifests(str(apps_dir))
    web_config = yaml.safe_load((apps_dir / "web" / "app.yml").read_text(encoding="utf-8"))

    for config_name in ("backend_config.yml", "backend_config.dev.yml"):
        config = yaml.safe_load((BACKEND_CONFIG_DIR / config_name).read_text(encoding="utf-8"))
        service = FeatureAvailabilityService(definitions, config)
        for feature_id in ("skill:web:browse", "embed:web:browse", "app:web", "skill:web:search", "skill:web:read", "embed:web:search", "embed:web:read"):
            assert service.is_enabled(feature_id) is True

        filtered = filter_app_components_by_availability("web", web_config, service)
        assert filtered is not None
        assert "browse" in {skill["id"] for skill in filtered["skills"]}
        assert "browse" in {embed["id"] for embed in filtered["embed_types"]}
        assert {"search", "read"} <= {skill["id"] for skill in filtered["skills"]}


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_availability_route_returns_sparse_disabled_ids(monkeypatch) -> None:
    definitions = [
        FeatureDefinition(id="app:web", kind="app"),
        FeatureDefinition(id="platform:projects", kind="platform", default_enabled=False),
    ]
    monkeypatch.setattr(features_route, "_definitions_from_raw_manifests", lambda: definitions)

    app = FastAPI()
    app.include_router(features_route.router)

    response = TestClient(app).get("/v1/features/availability")

    assert response.status_code == 200
    assert response.json() == {"disabled": ["platform:projects"]}
    assert "features" not in response.json()


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_legacy_disabled_apps_migrate_to_feature_overrides() -> None:
    config = {"disabled_apps": ["images", "videos"], "feature_overrides": {"disabled": ["app:web"]}}

    migrated = migrate_legacy_disabled_apps(config)

    assert migrated["feature_overrides"]["disabled"] == ["app:web", "app:images", "app:videos"]
    assert "disabled_apps" not in migrated


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_raw_manifest_definitions_include_default_disabled_embeds(tmp_path) -> None:
    app_dir = tmp_path / "code"
    app_dir.mkdir()
    (app_dir / "app.yml").write_text(
        """
name_translation_key: code
description_translation_key: code.description
embed_types:
  - id: application
    default_enabled: false
    frontend_type: code-application
    backend_type: application
""".strip(),
        encoding="utf-8",
    )

    definitions = _definitions_from_raw_manifests(str(tmp_path))

    application = next(definition for definition in definitions if definition.id == "embed:code:application")
    assert application.default_enabled is False


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_raw_manifest_definitions_include_default_disabled_apps(tmp_path) -> None:
    app_dir = tmp_path / "workflows"
    app_dir.mkdir()
    (app_dir / "app.yml").write_text(
        """
name_translation_key: workflows
description_translation_key: workflows.description
default_enabled: false
""".strip(),
        encoding="utf-8",
    )

    definitions = _definitions_from_raw_manifests(str(tmp_path))

    workflows = next(definition for definition in definitions if definition.id == "app:workflows")
    assert workflows.default_enabled is False


# contract-test: supporting surface=rest_api assertions=projects.local-agents.switch
def test_local_agents_are_off_until_an_operator_names_them(monkeypatch) -> None:
    from backend.core.api.app.services.feature_availability_service import PLATFORM_FEATURES
    from backend.core.api.app.utils.config_manager import ConfigManager

    def enabled() -> bool:
        config: dict = {"feature_overrides": {"enabled": ["platform:projects"]}}
        ConfigManager._enable_features_from_environment(config)
        return FeatureAvailabilityService(PLATFORM_FEATURES, config).is_enabled("platform:local-agents")

    monkeypatch.delenv("OPENMATES_ENABLED_FEATURES", raising=False)
    assert enabled() is False
    monkeypatch.setenv("OPENMATES_ENABLED_FEATURES", "platform:local-agents")
    assert enabled() is True
