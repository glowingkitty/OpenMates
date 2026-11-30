# backend/tests/test_feature_availability_enforcement.py
#
# Route-level contract tests for simplified feature availability enforcement.
# These tests call lightweight dependency guards directly so they avoid booting
# the full FastAPI app, Redis, Directus, or Celery while still proving disabled
# features are blocked before execution paths run.
#
# Spec: docs/specs/simplified-feature-availability/spec.yml

from types import SimpleNamespace

import pytest
from fastapi import HTTPException

from backend.core.api.app.services.feature_availability_guards import (
    ensure_application_preview_enabled,
    ensure_plans_enabled,
    ensure_projects_enabled,
    ensure_tasks_enabled,
    ensure_teams_enabled,
    ensure_workflows_enabled,
)


class FakeConfigManager:
    def __init__(self, config: dict) -> None:
        self.config = config

    def get_backend_config(self) -> dict:
        return self.config


def make_request(config: dict) -> SimpleNamespace:
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config_manager=FakeConfigManager(config))))


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_application_preview_route_allows_default_enabled_embed() -> None:
    ensure_application_preview_enabled(make_request({}))


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_application_preview_route_allows_admin_enabled_embed() -> None:
    ensure_application_preview_enabled(
        make_request({"feature_overrides": {"enabled": ["embed:code:application"], "disabled": []}})
    )


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_application_preview_route_blocks_admin_disabled_embed() -> None:
    with pytest.raises(HTTPException) as exc_info:
        ensure_application_preview_enabled(
            make_request({"feature_overrides": {"enabled": [], "disabled": ["embed:code:application"]}})
        )

    assert exc_info.value.status_code == 403
    assert exc_info.value.detail == "FEATURE_DISABLED"


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_released_projects_guard_allows_by_default_and_blocks_disabled_override() -> None:
    # Owner decision 30 Nov: Projects are released, so they are on by default.
    ensure_projects_enabled(make_request({}))

    with pytest.raises(HTTPException) as exc_info:
        ensure_projects_enabled(make_request({"feature_overrides": {"enabled": [], "disabled": ["platform:projects"]}}))

    assert exc_info.value.status_code == 404
    assert exc_info.value.detail == "FEATURE_DISABLED"


@pytest.mark.parametrize(
    ("guard", "feature_id"),
    [
        (ensure_plans_enabled, "platform:plans"),
        (ensure_teams_enabled, "platform:teams"),
    ],
)
# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_unfinished_platform_guards_block_by_default_and_allow_admin_override(guard, feature_id: str) -> None:
    with pytest.raises(HTTPException) as exc_info:
        guard(make_request({}))

    assert exc_info.value.status_code == 404
    assert exc_info.value.detail == "FEATURE_DISABLED"

    guard(make_request({"feature_overrides": {"enabled": [feature_id], "disabled": []}}))


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_released_tasks_guard_allows_by_default_and_blocks_disabled_override() -> None:
    # Owner decision 30 Nov: Tasks are released together with Projects.
    ensure_tasks_enabled(make_request({}))

    with pytest.raises(HTTPException) as exc_info:
        ensure_tasks_enabled(make_request({"feature_overrides": {"enabled": [], "disabled": ["platform:tasks"]}}))

    assert exc_info.value.status_code == 404
    assert exc_info.value.detail == "FEATURE_DISABLED"


# contract-test: supporting surface=rest_api assertions=workspace-shell.nav.released-surfaces-visible
def test_released_workflows_guard_allows_by_default_and_blocks_disabled_override() -> None:
    ensure_workflows_enabled(make_request({}))

    with pytest.raises(HTTPException) as exc_info:
        ensure_workflows_enabled(make_request({"feature_overrides": {"enabled": [], "disabled": ["platform:workflows"]}}))

    assert exc_info.value.status_code == 404
    assert exc_info.value.detail == "FEATURE_DISABLED"
