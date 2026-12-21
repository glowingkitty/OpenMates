"""Request-only reads overlap Stage 1 and keep their results and errors."""
# contract-test-file: infrastructure

import asyncio
from types import SimpleNamespace

import pytest

from backend.apps.ai.processing import preprocessor
from backend.apps.ai.processing.catalog_prefetch import CatalogPrefetch


@pytest.mark.asyncio
async def test_claim_or_returns_started_read_once_and_builds_inline_otherwise():
    prefetch = CatalogPrefetch()
    started = []

    async def read():
        started.append("started")
        return "value"

    prefetch.start("client_details", read(), SimpleNamespace(), touches_flags=False)
    await asyncio.sleep(0)
    assert started == ["started"]
    assert await prefetch.claim_or("client_details", lambda: read()) == "value"
    assert started == ["started"]
    assert await prefetch.claim_or("client_details", lambda: read()) == "value"
    assert started == ["started", "started"]


@pytest.mark.asyncio
async def test_started_read_error_surfaces_where_it_is_claimed():
    prefetch = CatalogPrefetch()

    async def broken():
        raise ValueError("details unavailable")

    prefetch.start("client_details", broken(), SimpleNamespace(), touches_flags=False)
    await asyncio.sleep(0)
    with pytest.raises(ValueError):
        await prefetch.claim_or("client_details", lambda: broken())


@pytest.mark.asyncio
async def test_discard_keeps_flags_set_by_claimed_reads_when_only_flagless_reads_remain():
    request = SimpleNamespace(_workflow_metadata_discovery_complete=False)
    prefetch = CatalogPrefetch()
    gate = asyncio.Event()

    async def workflow():
        request._workflow_metadata_discovery_complete = True

    async def slow():
        await gate.wait()

    prefetch.start("workflow_metadata", workflow(), request)
    prefetch.start("eligible_skills", slow(), request, touches_flags=False)
    await prefetch.claim("workflow_metadata")
    pending = prefetch._tasks["eligible_skills"]
    await asyncio.sleep(0)
    await prefetch.discard()
    assert pending.cancelled()
    assert request._workflow_metadata_discovery_complete is True


def test_skill_resolver_map_is_cached_but_callers_get_independent_copies():
    ids = ["events-search", "code-search_repos"]
    first = preprocessor._build_skill_resolver_map(ids)
    first["events-search"] = "mutated"
    second = preprocessor._build_skill_resolver_map(list(ids))
    assert second["events-search"] == "events-search"
    assert second["code.search-repos"] == "code-search_repos"
    assert second == preprocessor._cached_skill_resolver_map(tuple(ids))


def _request(**overrides):
    values = dict(
        project_focus_candidates=[{"project_id": "p1", "name": "Kitchen renovation"}],
        client_capabilities=["project_file_jobs"], active_project_focus=None,
        project_access_declined=False, is_incognito=False, is_external=False,
        user_preferences={}, project_routing_focus_id=None,
        current_user_content="Open the Kitchen renovation project",
    )
    values.update(overrides)
    return SimpleNamespace(**values)


@pytest.mark.parametrize("change", [
    {"project_focus_candidates": []}, {"client_capabilities": []},
    {"active_project_focus": {"id": "p1"}}, {"project_access_declined": True},
    {"is_incognito": True}, {"is_external": True},
    {"user_preferences": {"apps_enabled": False}},
])
def test_project_validation_starts_only_where_compact_routing_would_use_it(change):
    assert preprocessor._project_validation_wanted(_request(), None, None, False, None) is True
    assert preprocessor._project_validation_wanted(_request(**change), None, None, False, None) is False


def test_project_validation_not_started_for_overrides_or_a_shortlisted_turn():
    overrides = SimpleNamespace(focus_modes=[("code", "plan")], skills=[])
    assert preprocessor._project_validation_wanted(_request(), overrides, None, False, None) is False
    assert preprocessor._project_validation_wanted(_request(), None, ["code"], False, None) is False
    assert preprocessor._project_validation_wanted(
        _request(project_routing_focus_id="project-p1"), None, ["code"], False, None) is True
