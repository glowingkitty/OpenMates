"""Red contract tests for encrypted Task Activity persistence and API routes.

TASK-1 defines a first-party-only Activity transport with no plaintext storage.
These tests intentionally name the pending schema, persistence, and route APIs.
They cover personal and Team scope, source attribution, and deletion tombstones.
"""

import sys
import types
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException
from pydantic import ValidationError


class _FakeLimiter:
    def limit(self, _rate: str):
        def decorator(func):
            return func

        return decorator


limiter_stub = types.ModuleType("backend.core.api.app.services.limiter")
limiter_stub.limiter = _FakeLimiter()
sys.modules.setdefault("backend.core.api.app.services.limiter", limiter_stub)

from backend.core.api.app.routes import user_tasks  # noqa: E402
from backend.core.api.app.services.directus.team_methods import TeamPermissionError  # noqa: E402
from backend.core.api.app.services.directus.user_task_methods import UserTaskMethods, hash_id  # noqa: E402
from backend.core.api.app.services.user_task_service import UserTaskConflictError, UserTaskService  # noqa: E402


def activity_payload(**overrides: object) -> dict[str, object]:
    payload = {
        "entry_id": "activity-1",
        "encrypted_message": "cipher-message",
        "encrypted_embed_key_material": "cipher-embed-key",
        "embed_refs": ["embed-1"],
        "created_at": 100,
    }
    payload.update(overrides)
    return payload


def activity_request(**overrides: object):
    return user_tasks.UserTaskActivityCreateRequest(**activity_payload(**overrides))


def route_request(*, role: str = "member", client_surface: str = "web") -> SimpleNamespace:
    async def require_team_role(_team_id: str, _user_id: str, allowed_roles: set[str]):
        if role not in allowed_roles:
            raise TeamPermissionError("Team permission denied")
        return {"role": role}

    return SimpleNamespace(
        headers={"x-openmates-client": client_surface},
        app=SimpleNamespace(
            state=SimpleNamespace(
                directus_service=SimpleNamespace(
                    team=SimpleNamespace(require_team_role=AsyncMock(side_effect=require_team_role))
                )
            )
        ),
    )


# contract-test: direct surface=rest_api assertions=tasks.content.client-encrypted,tasks.activity.client-encrypted
def test_activity_create_request_rejects_plaintext_and_unknown_private_extras() -> None:
    with pytest.raises(ValidationError):
        activity_request(plaintext_message="do not persist me")

    with pytest.raises(ValidationError):
        activity_request(raw_entry_key="do not persist me")

    with pytest.raises(ValidationError):
        activity_request(encrypted_entry_key="obsolete-wrapped-key")

    request = activity_request()
    assert request.model_dump() == activity_payload()
    assert "plaintext_message" not in request.model_dump()
    assert "raw_entry_key" not in request.model_dump()


# contract-test: direct surface=rest_api assertions=tasks.activity.context-attribution
@pytest.mark.parametrize(
    ("client_surface", "expected_surface"),
    [("web", "web"), ("cli", "cli"), ("rust", "sdk_rust"), ("npm", "sdk_npm"), ("pip", "sdk_pip")],
)
def test_activity_source_surface_is_derived_only_from_allowlisted_authenticated_client_identity(
    client_surface: str,
    expected_surface: str,
) -> None:
    request = route_request(client_surface=client_surface)

    assert user_tasks.derive_task_activity_source_surface(request) == expected_surface

    request.headers["x-openmates-client"] = "spoofed-client"
    with pytest.raises(HTTPException) as exc_info:
        user_tasks.derive_task_activity_source_surface(request)

    assert exc_info.value.status_code == 400


# contract-test: direct surface=rest_api assertions=tasks.activity.client-encrypted,tasks.activity.task-scoped-authorization
@pytest.mark.asyncio
@pytest.mark.parametrize("team_id", [None, "team-1"])
async def test_create_activity_persists_only_ciphertext_with_personal_or_team_task_scope(team_id: str | None) -> None:
    directus = SimpleNamespace(
        get_items=AsyncMock(return_value=[]),
        create_item=AsyncMock(return_value=(True, {"id": "row-1", **activity_payload()})),
    )
    methods = UserTaskMethods(directus)

    created = await methods.create_task_activity(
        "user-1",
        "task-1",
        activity_payload(),
        team_id=team_id,
        source_surface="web",
    )

    assert created is not None
    collection, record = directus.create_item.await_args.args
    assert collection == "user_task_activity"
    assert record["hashed_task_id"] == hash_id("task-1")
    assert record["hashed_user_id"] == hash_id("user-1")
    assert record["hashed_team_id"] == (hash_id(team_id) if team_id else None)
    assert record["encrypted_message"] == "cipher-message"
    assert record["encrypted_embed_key_material"] == "cipher-embed-key"
    assert record["embed_refs"] == ["embed-1"]
    assert record["source_surface"] == "web"
    assert "plaintext_message" not in record
    assert "raw_entry_key" not in record
    assert "encrypted_entry_key" not in record
    assert "raw_embed_key" not in record


# contract-test: direct surface=rest_api assertions=tasks.activity.updates-task-time
@pytest.mark.asyncio
async def test_new_activity_moves_task_updated_at_without_bumping_version() -> None:
    task_row = {"id": "task-row-1", "task_id": "task-1", "updated_at": 100, "version": 7}
    directus = SimpleNamespace(
        get_items=AsyncMock(side_effect=[[], [task_row]]),
        create_item=AsyncMock(return_value=(True, {"id": "row-1", **activity_payload()})),
        update_item=AsyncMock(return_value={**task_row, "updated_at": 200}),
    )
    methods = UserTaskMethods(directus)

    await methods.create_task_activity("user-1", "task-1", activity_payload(), source_surface="cli")

    collection, row_id, patch = directus.update_item.await_args.args
    assert (collection, row_id) == ("user_tasks", "task-row-1")
    assert set(patch) == {"updated_at"}
    assert patch["updated_at"] > 100


# contract-test: direct surface=rest_api assertions=tasks.activity.updates-task-time
@pytest.mark.asyncio
async def test_activity_retry_does_not_move_task_updated_at() -> None:
    existing = {"id": "row-1", **activity_payload()}
    directus = SimpleNamespace(get_items=AsyncMock(return_value=[existing]), create_item=AsyncMock(), update_item=AsyncMock())
    methods = UserTaskMethods(directus)

    await methods.create_task_activity("user-1", "task-1", activity_payload(), source_surface="cli")

    directus.update_item.assert_not_awaited()


# contract-test: direct surface=rest_api assertions=tasks.activity.client-encrypted,tasks.activity.single-final-section
@pytest.mark.asyncio
async def test_activity_create_is_idempotent_and_list_order_is_created_at_then_entry_id() -> None:
    existing = {"id": "row-1", **activity_payload()}
    directus = SimpleNamespace(
        get_items=AsyncMock(return_value=[existing]),
        create_item=AsyncMock(),
    )
    methods = UserTaskMethods(directus)

    retried = await methods.create_task_activity("user-1", "task-1", activity_payload(), source_surface="web")
    entries = await methods.list_task_activity("user-1", "task-1")

    assert retried == existing
    directus.create_item.assert_not_awaited()
    assert entries == [existing]
    params = directus.get_items.await_args_list[-1].kwargs["params"]
    assert params["sort"] == "created_at,entry_id"


class _ActivityTable:
    """Answers user_task_activity reads like Directus, refusing _gt/_lt on entry_id."""

    def __init__(self, rows):
        self.rows = rows
        self.calls = []

    async def get_items(self, collection, *, params, **kwargs):
        assert collection == "user_task_activity"
        self.calls.append(dict(params))
        assert not any(key.startswith("filter[entry_id]") for key in params), "string _gt/_lt is refused"
        rows = list(self.rows)
        if "filter[created_at][_eq]" in params:
            rows = [r for r in rows if r["created_at"] == params["filter[created_at][_eq]"]]
        if "filter[created_at][_gt]" in params:
            rows = [r for r in rows if r["created_at"] > params["filter[created_at][_gt]"]]
        if "filter[created_at][_lt]" in params:
            rows = [r for r in rows if r["created_at"] < params["filter[created_at][_lt]"]]
        descending = params["sort"].startswith("-")
        rows.sort(key=lambda r: (r["created_at"], r["entry_id"]), reverse=descending)
        offset = params.get("offset", 0)
        return rows[offset:offset + params["limit"]]


def _activity_rows():
    return [{"created_at": 100, "entry_id": f"activity-{i}"} for i in range(1, 6)] + [
        {"created_at": 200, "entry_id": "activity-9"},
    ]


# contract-test: direct surface=rest_api assertions=tasks.activity.single-final-section,tasks.activity.task-scoped-authorization
@pytest.mark.asyncio
async def test_activity_cursor_uses_stable_created_at_and_entry_id_order() -> None:
    table = _ActivityTable(_activity_rows())
    methods = UserTaskMethods(table)

    page = await methods.list_task_activity("user-1", "task-1", cursor="100:activity-1", limit=2)

    assert [r["entry_id"] for r in page] == ["activity-2", "activity-3"]
    ties = table.calls[0]
    assert ties["sort"] == "entry_id"
    assert ties["filter[hashed_task_id][_eq]"] == hash_id("task-1")
    assert ties["filter[hashed_user_id][_eq]"] == hash_id("user-1")
    assert ties["filter[hashed_team_id][_null]"] is True
    assert ties["filter[created_at][_eq]"] == 100


# contract-test: direct surface=rest_api assertions=tasks.activity.single-final-section
@pytest.mark.asyncio
async def test_activity_pages_through_equal_timestamps_without_losing_rows() -> None:
    table = _ActivityTable(_activity_rows())
    methods = UserTaskMethods(table)
    seen, cursor = [], None
    for _ in range(10):
        page = await methods.list_task_activity("user-1", "task-1", cursor=cursor, limit=2)
        if not page:
            break
        seen.extend(r["entry_id"] for r in page)
        cursor = f"{page[-1]['created_at']}:{page[-1]['entry_id']}"
    assert seen == [f"activity-{i}" for i in range(1, 6)] + ["activity-9"]


# contract-test: supporting surface=rest_api assertions=tasks.activity.single-final-section,tasks.activity.task-scoped-authorization
async def test_newest_activity_cursor_walks_backwards_with_timestamp_ties() -> None:
    table = _ActivityTable(_activity_rows())
    methods = UserTaskMethods(table)
    page = await methods.list_task_activity("user-1", "task-1", cursor="100:activity-4", limit=20, newest_first=True)
    assert [r["entry_id"] for r in page] == ["activity-3", "activity-2", "activity-1"]
    assert table.calls[0]["sort"] == "-entry_id"
    earlier = table.calls[1]
    assert earlier["sort"] == "-created_at,-entry_id"
    assert earlier["filter[created_at][_lt]"] == 100
    assert earlier["limit"] == 17


# contract-test: supporting surface=rest_api assertions=tasks.activity.single-final-section
@pytest.mark.asyncio
async def test_activity_cursor_survives_a_deleted_cursor_row() -> None:
    rows = [r for r in _activity_rows() if r["entry_id"] != "activity-2"]
    methods = UserTaskMethods(_ActivityTable(rows))
    page = await methods.list_task_activity("user-1", "task-1", cursor="100:activity-2", limit=2)
    assert [r["entry_id"] for r in page] == ["activity-3", "activity-4"]


# contract-test: supporting surface=rest_api assertions=tasks.activity.client-encrypted,tasks.activity.task-scoped-authorization
def test_activity_schema_setup_verifies_scoped_indexes_and_legacy_backfill() -> None:
    root = Path(__file__).parents[1]
    setup = (root / "core/directus/setup/setup_schemas.py").read_text(encoding="utf-8")
    migration = (root / "core/directus/setup/migrate_user_task_indexes.sql").read_text(encoding="utf-8")

    for index in (
        "user_task_activity_task_entry_uq",
        "user_task_activity_personal_created_idx",
        "user_task_activity_team_created_idx",
    ):
        assert index in setup
        assert index in migration
    assert "DROP INDEX IF EXISTS user_task_activity_task_created_idx" in migration
    assert "UPDATE user_task_activity AS activity" in migration
    assert "record_user_task_lifecycle_activity" in migration
    assert "AFTER INSERT OR UPDATE OF status ON user_tasks" in migration
    assert migration.count("id, task_id, hashed_task_id, entry_id") == 2
    assert migration.count("gen_random_uuid(), NEW.task_id") == 2
    assert "'lifecycle_update', 'system'" in migration
    assert "'status', 'system', OLD.status, NEW.status" in migration
    assert "activity.task_id = tasks.task_id" in migration


# contract-test: direct surface=rest_api assertions=tasks.activity.deletion-tombstone,tasks.activity.task-scoped-authorization
@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("deleter_id", "allow_task_mutation"),
    [("author-1", False), ("deleter-1", True)],
)
async def test_activity_delete_allows_author_or_mutation_role_and_tombstones_ciphertext(
    deleter_id: str,
    allow_task_mutation: bool,
) -> None:
    entry = {"id": "row-1", **activity_payload(), "actor_hash": hash_id("author-1")}
    directus = SimpleNamespace(
        get_items=AsyncMock(return_value=[entry]),
        update_item=AsyncMock(return_value={"id": "row-1", "entry_id": "activity-1", "deleted_at": 200}),
    )
    methods = UserTaskMethods(directus)

    tombstone = await methods.delete_task_activity(
        deleter_id,
        "task-1",
        "activity-1",
        deleted_at=200,
        allow_task_mutation=allow_task_mutation,
    )

    assert tombstone["entry_id"] == "activity-1"
    assert tombstone["author_hash"] == hash_id("author-1")
    assert tombstone["deleted_by_hash"] == hash_id(deleter_id)
    _collection, _row_id, patch = directus.update_item.await_args.args
    assert patch["deleted_at"] == 200
    assert patch["deleted_by_hash"] == hash_id(deleter_id)
    assert patch["encrypted_message"] is None
    assert "encrypted_entry_key" not in patch
    assert patch["encrypted_embed_key_material"] is None
    assert patch["embed_refs"] == []


# contract-test: direct surface=rest_api assertions=tasks.activity.deletion-tombstone
@pytest.mark.asyncio
async def test_repeated_activity_delete_is_an_immutable_conflict() -> None:
    methods = UserTaskMethods(SimpleNamespace(get_items=AsyncMock(return_value=[{
        "id": "row-1",
        **activity_payload(),
        "kind": "tombstone",
        "actor_hash": hash_id("author-1"),
    }])))

    with pytest.raises(ValueError, match="TASK_ACTIVITY_ALREADY_DELETED"):
        await methods.delete_task_activity("author-1", "task-1", "activity-1", deleted_at=201)

    task_methods = SimpleNamespace(
        get_task=AsyncMock(return_value={"task_id": "task-1"}),
        delete_task_activity=AsyncMock(side_effect=ValueError("TASK_ACTIVITY_ALREADY_DELETED")),
    )
    service = UserTaskService(task_methods)
    with pytest.raises(UserTaskConflictError, match="TASK_ACTIVITY_ALREADY_DELETED"):
        await service.delete_task_activity("task-1", "activity-1", "author-1")


# contract-test: direct surface=rest_api assertions=tasks.activity.task-scoped-authorization
@pytest.mark.asyncio
async def test_create_activity_route_rejects_team_viewer_before_persistence(monkeypatch) -> None:
    async def current_user(_request, _response):
        return SimpleNamespace(id="viewer-1")

    monkeypatch.setattr(user_tasks, "_current_user", current_user)
    service = SimpleNamespace(create_task_activity=AsyncMock())

    with pytest.raises(HTTPException) as exc_info:
        await user_tasks.create_user_task_activity(
            route_request(role="viewer"),
            SimpleNamespace(),
            "task-1",
            activity_request(),
            team_id="team-1",
            service=service,
        )

    assert exc_info.value.status_code == 403
    service.create_task_activity.assert_not_awaited()


# contract-test: direct surface=rest_api assertions=tasks.activity.context-attribution,tasks.activity.task-scoped-authorization
@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("client_surface", "expected_surface"),
    [("web", "web"), ("cli", "cli"), ("rust", "sdk_rust"), ("npm", "sdk_npm"), ("pip", "sdk_pip")],
)
async def test_create_activity_route_derives_source_and_never_accepts_body_attribution(
    monkeypatch,
    client_surface: str,
    expected_surface: str,
) -> None:
    async def current_user(_request, _response):
        return SimpleNamespace(id="user-1")

    monkeypatch.setattr(user_tasks, "_current_user", current_user)
    created = {"entry_id": "activity-1", "source_surface": expected_surface}
    service = SimpleNamespace(create_task_activity=AsyncMock(return_value=created))

    result = await user_tasks.create_user_task_activity(
        route_request(client_surface=client_surface),
        SimpleNamespace(),
        "task-1",
        activity_request(),
        team_id=None,
        service=service,
    )

    assert result == {"entry": created}
    assert service.create_task_activity.await_args.kwargs["source_surface"] == expected_surface
    assert "actor_hash" not in service.create_task_activity.await_args.kwargs["payload"]


# contract-test: direct surface=rest_api assertions=tasks.activity.client-encrypted,tasks.activity.deletion-tombstone
def test_activity_response_hides_storage_scope_and_derives_tombstone_author() -> None:
    projected = user_tasks._task_activity_response(
        {
            "id": 42,
            "entry_id": "activity-1",
            "task_id": "task-1",
            "hashed_user_id": hash_id("user-1"),
            "hashed_team_id": None,
            "kind": "tombstone",
            "actor_hash": hash_id("author-1"),
            "deleted_by_hash": hash_id("deleter-1"),
            "encrypted_message": None,
            "encrypted_embed_key_material": None,
            "embed_refs": [],
        }
    )

    assert projected["author_hash"] == hash_id("author-1")
    assert "id" not in projected
    assert "hashed_user_id" not in projected
    assert "hashed_team_id" not in projected


# contract-test: direct surface=rest_api assertions=tasks.activity.deletion-tombstone,tasks.activity.task-scoped-authorization
@pytest.mark.asyncio
async def test_delete_activity_route_allows_author_or_team_mutation_role_and_denies_cross_scope(monkeypatch) -> None:
    async def current_user(_request, _response):
        return SimpleNamespace(id="deleter-1")

    monkeypatch.setattr(user_tasks, "_current_user", current_user)
    service = SimpleNamespace(
        delete_task_activity=AsyncMock(return_value={"entry_id": "activity-1", "deleted_by_hash": hash_id("deleter-1")})
    )

    result = await user_tasks.delete_user_task_activity(
        route_request(role="admin"),
        SimpleNamespace(),
        "task-1",
        "activity-1",
        team_id="team-1",
        service=service,
    )

    assert result["entry"]["deleted_by_hash"] == hash_id("deleter-1")
    assert service.delete_task_activity.await_args.kwargs["allow_task_mutation"] is True

    service.delete_task_activity.reset_mock()
    service.delete_task_activity.side_effect = TeamPermissionError("cross-task or cross-team entry")
    with pytest.raises(HTTPException) as exc_info:
        await user_tasks.delete_user_task_activity(
            route_request(role="member"),
            SimpleNamespace(),
            "other-task",
            "activity-1",
            team_id="other-team",
            service=service,
        )

    assert exc_info.value.status_code == 403
