"""Thin adapter of GET /v1/projects/chat-links: switch, Team role, scope and failure codes.

The scoping and paging themselves are Rust and proven on real Postgres
(backend/core/data_layer/tests/parity/project_chat_links.rs).
"""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import HTTPException
from fastapi.routing import APIRoute

from backend.tests.runtime_import_stubs import install_code_route_import_stubs

install_code_route_import_stubs()

from backend.core.api.app.routes import projects  # noqa: E402
from backend.core.api.app.routes.auth_routes.auth_dependencies import get_current_user  # noqa: E402
from backend.core.api.app.services.directus.team_methods import TeamPermissionError  # noqa: E402

ANSWER = {"links": [{"hashed_project_id": "a" * 64, "target_id_hash": "b" * 64}], "next_cursor": None}


def call(monkeypatch, *, on=True, reader=None, team_id=None, cursor=None, team=None):
    flags = {"timeline_project_chat_links": on, "timeline_card_details_allowlist": ["*"]}
    config = SimpleNamespace(get_backend_config=lambda: {"feature_flags": flags})
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(config_manager=config)))
    monkeypatch.setattr(projects, "_chat_links_reader", lambda: reader)
    handler = getattr(projects.list_project_chat_links, "__wrapped__", projects.list_project_chat_links)
    return asyncio.run(handler(
        request=request, team_id=team_id, cursor=cursor, current_user=SimpleNamespace(id="owner"),
        directus_service=SimpleNamespace(team=SimpleNamespace(require_team_role=team or AsyncMock())),
    ))


def reader(status=200, body=None, error=None):
    response = SimpleNamespace(status_code=status, json=lambda: ANSWER if body is None else body)
    return SimpleNamespace(post=AsyncMock(return_value=response, side_effect=error))


# contract-test: direct surface=rest_api assertions=projects.items.chat-links
def test_route_is_static_and_session_only() -> None:
    routes = [route for route in projects.router.routes if isinstance(route, APIRoute)]
    route = next(route for route in routes if route.path == "/v1/projects/chat-links")
    assert route.methods == {"GET"}
    assert routes.index(route) < next(
        index for index, other in enumerate(routes) if other.path == "/v1/projects/{project_id}")
    assert [dependency.call for dependency in route.dependant.dependencies].count(get_current_user) == 1


# contract-test: direct surface=rest_api assertions=projects.items.chat-links
def test_scope_is_the_signed_in_user_or_the_checked_team(monkeypatch) -> None:
    client, team = reader(), AsyncMock()
    assert call(monkeypatch, reader=client, cursor="c") == ANSWER
    assert client.post.await_args.kwargs["json"] == {
        "scope": f"personal:{projects.hash_id('owner')}", "cursor": "c"}
    assert call(monkeypatch, reader=client, team_id="club", team=team) == ANSWER
    assert client.post.await_args.kwargs["json"]["scope"] == f"team:{projects.hash_id('club')}"
    team.assert_awaited_once_with("club", "owner", projects.TEAM_READ_ROLES)


@pytest.mark.parametrize(("options", "status"), [
    ({"on": False, "reader": reader()}, 404),
    ({"reader": None}, 503),
    ({"reader": reader(status=503)}, 503),
    ({"reader": reader(error=httpx.ConnectError("down"))}, 503),
    ({"reader": reader(status=400, body={"error": "invalid_scope"})}, 503),
    ({"reader": reader(status=400, body={"error": "invalid_cursor"})}, 400),
    ({"reader": reader(), "team_id": "club",
      "team": AsyncMock(side_effect=TeamPermissionError("no"))}, 403),
])
# contract-test: direct surface=rest_api assertions=projects.items.chat-links
def test_refusals_and_failures_keep_their_own_status(monkeypatch, options, status) -> None:
    with pytest.raises(HTTPException) as refused:
        call(monkeypatch, **options)
    assert refused.value.status_code == status
    client = options["reader"]
    if status in (403, 404):
        client.post.assert_not_awaited()
