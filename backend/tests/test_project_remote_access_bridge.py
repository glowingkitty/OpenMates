# contract-test-file: infrastructure
"""Contract tests for the encrypted Project remote-access live bridge.

The backend routes opaque envelopes between authenticated first-party clients.
It must enforce owner, Project, source, session, replay, lifecycle, and rate
boundaries without receiving filesystem paths, queries, snippets, or content.

Spec: docs/specs/cli-remote-access-live-bridge/spec.yml
"""

from __future__ import annotations

import base64
import hashlib
import time
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi import HTTPException
from pydantic import ValidationError

from backend.core.api.app.services.project_remote_access_service import (
    ProjectRemoteAccessError,
    ProjectRemoteAccessService,
    RESULT_CACHE_TTL_SECONDS,
)
from backend.core.api.app.routes.handlers.websocket_handlers.project_remote_access_handlers import (
    handle_project_remote_access_heartbeat,
    handle_project_remote_access_register,
)
from backend.core.api.app.routes.projects import (
    ProjectRemoteAccessRequestCreate,
    _authenticated_request_device_hash,
    create_project_remote_access_request,
)
from backend.core.api.app.services.directus.team_methods import TeamPermissionError


class MemoryCache:
    def __init__(self) -> None:
        self.values: dict[str, Any] = {}
        self.ttls: dict[str, int | None] = {}
        self.published: list[tuple[str, dict[str, Any]]] = []

    async def get(self, key: str) -> Any:
        return self.values.get(key)

    async def set(self, key: str, value: Any, ttl: int | None = None) -> bool:
        self.values[key] = value
        self.ttls[key] = ttl
        return True

    async def delete(self, key: str) -> bool:
        self.values.pop(key, None)
        self.ttls.pop(key, None)
        return True

    async def publish_event(self, channel: str, event: dict[str, Any]) -> bool:
        self.published.append((channel, event))
        return True


class FailingPublishCache(MemoryCache):
    async def publish_event(self, channel: str, event: dict[str, Any]) -> bool:
        return False


class MemoryWebSocket:
    def __init__(self) -> None:
        self.messages: list[dict[str, Any]] = []

    async def send_json(self, message: dict[str, Any]) -> None:
        self.messages.append(message)


@pytest.mark.anyio
async def test_remote_access_rest_identity_uses_stable_device_hash() -> None:
    request = SimpleNamespace(
        state=SimpleNamespace(auth_info={
            "device_hash": "b" * 64,
            "connection_hash": "a" * 64,
        }),
        cookies={},
    )

    assert await _authenticated_request_device_hash(request, "user-1") == "b" * 64


class TeamMembershipStub:
    def __init__(self) -> None:
        self.active = True
        self.inactive_users: set[str] = set()

    async def require_team_role(self, team_id: str, user_id: str, roles: set[str]) -> dict[str, str]:
        del team_id, roles
        if not self.active or user_id in self.inactive_users:
            raise TeamPermissionError("removed")
        return {"role": "member"}


class ProjectAccessStub:
    def __init__(self) -> None:
        self.offlined_members: list[tuple[str, str]] = []

    async def get_project(self, project_id: str, user_id: str, team_id: str | None = None) -> dict[str, str]:
        del project_id, user_id, team_id
        return {"project_id": "project-1"}

    async def get_source(
        self, project_id: str, user_id: str, source_id: str, team_id: str | None = None
    ) -> dict[str, Any]:
        del project_id, source_id, team_id
        return {
            "status": "offline",
            "capabilities": ["read", "search", "import"],
            "attached_by_user_hash": ProjectRemoteAccessService._hash_identity(user_id),
        }

    async def mark_team_member_sources_offline(
        self, team_id: str, member_user_id: str, *, updated_at: int
    ) -> int:
        del updated_at
        self.offlined_members.append((team_id, member_user_id))
        return 1


class DirectusAccessStub:
    def __init__(self) -> None:
        self.team = TeamMembershipStub()
        self.project = ProjectAccessStub()


def binding(project_id: str = "project-1", source_id: str = "source-1") -> dict[str, Any]:
    return {
        "project_id": project_id,
        "source_id": source_id,
        "capabilities": ["read", "search", "import"],
        "key_epoch": 1,
    }


# contract-test: supporting surface=rest_api assertions=projects.creation.machine-folder
@pytest.mark.anyio
async def test_creation_presence_uses_live_sessions_and_recency_without_a_source_binding(monkeypatch) -> None:
    cache = MemoryCache()
    wire = MemoryWebSocket()
    service = ProjectRemoteAccessService(cache)
    encrypted_name = base64.b64encode(b"e" * 50).decode("ascii")
    monkeypatch.setattr(time, "time", lambda: 1000)
    for device in ("a", "b"):
        await handle_project_remote_access_register(
            websocket=wire, cache_service=cache, directus_service=DirectusAccessStub(),
            user_id="host", device_fingerprint_hash=device * 64, stable_device_fingerprint_hash=device * 64,
            payload={"source_session_id": device, "bindings": [],
                     "encrypted_creation_machine_name": encrypted_name},
        )
        assert wire.messages[-1]["type"] == "project_remote_access_registered"
    await service.record_creation_machine_use(user_id="host", device_hash="b" * 64, now=1010)
    await service.heartbeat_session(user_id="host", source_session_id="a", now=1015)
    machines = await service.creation_machines(user_id="host", now=1020)
    assert machines == [
        {"host_device_hash": "b" * 64, "encrypted_name": encrypted_name, "last_used_at": 1010},
        {"host_device_hash": "a" * 64, "encrypted_name": encrypted_name, "last_used_at": 0},
    ]
    assert await service.creation_machines(user_id="another-user", now=1020) == []
    assert await service.creation_machines(user_id="host", team_id="team", now=1020) == []
    assert [row["host_device_hash"] for row in await service.creation_machines(user_id="host", now=1045)] == ["a" * 64]
    assert await service.disconnect_session(user_id="host", source_session_id="a", now=1050)
    assert await service.creation_machines(user_id="host", now=1050) == []


@pytest.mark.anyio
async def test_register_heartbeat_disconnect_and_stale_takeover_are_session_scoped() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)

    registered = await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-1",
        source_session_id="session-1",
        bindings=[binding()],
        confirmed_takeover=False,
        now=1_000,
    )
    assert registered["deadline_at"] == 1_045
    assert registered["heartbeat_interval_seconds"] == 15

    with pytest.raises(ProjectRemoteAccessError, match="takeover_confirmation_required"):
        await service.register_session(
            user_id="user-1",
            device_fingerprint_hash="device-2",
            source_session_id="session-2",
            bindings=[binding()],
            confirmed_takeover=False,
            now=1_001,
        )

    replacement = await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-2",
        source_session_id="session-2",
        bindings=[binding()],
        confirmed_takeover=True,
        now=1_002,
    )
    assert replacement["replaced_session_id"] == "session-1"

    stale_disconnect = await service.disconnect_session(
        user_id="user-1", source_session_id="session-1", now=1_003
    )
    assert stale_disconnect is False
    active = await service.get_active_binding("user-1", "project-1", "source-1", now=1_003)
    assert active["source_session_id"] == "session-2"

    with pytest.raises(ProjectRemoteAccessError, match="heartbeat_too_early"):
        await service.heartbeat_session(
            user_id="user-1", source_session_id="session-2", now=1_004
        )
    assert await service.disconnect_session(
        user_id="user-1", source_session_id="session-2", now=1_020
    ) is True
    with pytest.raises(ProjectRemoteAccessError, match="source_offline"):
        await service.get_active_binding("user-1", "project-1", "source-1", now=1_020)


@pytest.mark.anyio
async def test_create_request_routes_only_opaque_envelope_to_exact_device() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="connection-cli",
        stable_device_fingerprint_hash="stable-device-cli",
        source_session_id="session-1",
        bindings=[binding()],
        confirmed_takeover=False,
        now=2_000,
    )

    created = await service.create_request(
        user_id="user-1",
        project_id="project-1",
        source_id="source-1",
        request_id="request-1",
        requesting_client_id="browser-1",
        operation="search",
        key_epoch=1,
        encrypted_envelope="opaque-request-ciphertext",
        now=2_001,
    )

    assert created == {
        "request_id": "request-1",
        "status": "delivered",
        "source_session_id": "session-1",
        "key_epoch": 1,
    }
    channel, event = cache.published[-1]
    assert channel.startswith("user_updates::")
    assert event["target_device_fingerprint_hash"] == "connection-cli"
    assert event["event_for_client"] == "project_remote_access_request"
    assert event["payload"]["encrypted_envelope"] == "opaque-request-ciphertext"
    assert event["payload"]["requesting_client_id"] == "browser-1"
    serialized = repr(cache.values) + repr(cache.published)
    for forbidden in ("/workspace/private", "billing query", "file contents"):
        assert forbidden not in serialized


@pytest.mark.anyio
async def test_remote_write_auth_uses_stable_device_and_routes_exact_connection() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    source_binding = {**binding(), "capabilities": ["read", "write_request"]}
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="connection-cli",
        stable_device_fingerprint_hash="stable-device-cli",
        source_session_id="session-1",
        bindings=[source_binding],
        confirmed_takeover=False,
        now=2_000,
    )
    await service.create_request(
        user_id="user-1",
        project_id="project-1",
        source_id="source-1",
        request_id="write-1",
        requesting_client_id="chat-client",
        operation="update_file",
        key_epoch=1,
        encrypted_envelope="opaque",
        chat_id="chat-1",
        operation_id="operation-1",
        proposal_digest="digest-1",
        now=2_001,
    )

    assert cache.published[-1][1]["target_device_fingerprint_hash"] == "connection-cli"
    delivery = await service.require_remote_write_request(
        host_user_id="user-1",
        project_id="project-1",
        source_id="source-1",
        source_session_id="session-1",
        request_id="write-1",
        stable_device_fingerprint_hash="stable-device-cli",
        now=2_002,
    )
    assert delivery["device_fingerprint_hash"] == "connection-cli"
    with pytest.raises(ProjectRemoteAccessError, match="write_request_unavailable"):
        await service.require_remote_write_request(
            host_user_id="user-1",
            project_id="project-1",
            source_id="source-1",
            source_session_id="session-1",
            request_id="write-1",
            stable_device_fingerprint_hash="connection-cli",
            now=2_002,
        )


@pytest.mark.anyio
async def test_user_file_transfer_requires_explicit_intent_and_live_write_binding() -> None:
    with pytest.raises(ValidationError):
        ProjectRemoteAccessRequestCreate(
            request_id="transfer", requesting_client_id="browser", operation="copy_entries",
            key_epoch=1, encrypted_envelope="opaque",
        )
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    source_binding = {**binding(), "capabilities": ["read", "write_request"]}
    await service.register_session(
        user_id="user-1", device_fingerprint_hash="device-cli",
        source_session_id="session-1", bindings=[source_binding],
        confirmed_takeover=False, now=2_000,
    )
    with pytest.raises(ProjectRemoteAccessError, match="user_action_required"):
        await service.create_request(
            user_id="user-1", project_id="project-1", source_id="source-1",
            request_id="transfer", requesting_client_id="browser", operation="copy_entries",
            key_epoch=1, encrypted_envelope="opaque", now=2_001,
        )
    await service.create_request(
        user_id="user-1", project_id="project-1", source_id="source-1",
        request_id="transfer", requesting_client_id="browser", operation="copy_entries",
        key_epoch=1, encrypted_envelope="opaque", now=2_001, user_initiated=True,
    )
    delivery = await service.require_remote_user_file_request(
        host_user_id="user-1", project_id="project-1", source_id="source-1",
        source_session_id="session-1", request_id="transfer",
        stable_device_fingerprint_hash="device-cli", now=2_002,
    )
    assert delivery["operation"] == "copy_entries"
    assert cache.published[-1][1]["payload"]["user_initiated"] is True
    with pytest.raises(ProjectRemoteAccessError, match="write_request_unavailable"):
        await service.require_remote_user_file_request(
            host_user_id="user-1", project_id="project-1", source_id="source-1",
            source_session_id="session-1", request_id="transfer",
            stable_device_fingerprint_hash="different-device", now=2_002,
        )


@pytest.mark.anyio
async def test_completion_rejects_wrong_scope_replay_and_old_key_epoch() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-cli",
        source_session_id="session-1",
        bindings=[binding()],
        confirmed_takeover=False,
        now=3_000,
    )
    await service.create_request(
        user_id="user-1",
        project_id="project-1",
        source_id="source-1",
        request_id="request-1",
        requesting_client_id="browser-1",
        operation="read_text",
        key_epoch=1,
        encrypted_envelope="opaque-request",
        now=3_001,
    )

    with pytest.raises(ProjectRemoteAccessError, match="request_scope_mismatch"):
        await service.complete_request(
            user_id="user-1",
            device_fingerprint_hash="wrong-device",
            source_session_id="session-1",
            project_id="project-1",
            source_id="source-1",
            request_id="request-1",
            key_epoch=1,
            encrypted_envelope="opaque-result",
            now=3_002,
        )
    with pytest.raises(ProjectRemoteAccessError, match="request_scope_mismatch"):
        await service.complete_request(
            user_id="user-1",
            device_fingerprint_hash="device-cli",
            source_session_id="session-1",
            project_id="project-1",
            source_id="source-1",
            request_id="request-1",
            key_epoch=2,
            encrypted_envelope="opaque-result",
            now=3_002,
        )

    completed = await service.complete_request(
        user_id="user-1",
        device_fingerprint_hash="device-cli",
        source_session_id="session-1",
        project_id="project-1",
        source_id="source-1",
        request_id="request-1",
        key_epoch=1,
        encrypted_envelope="opaque-result",
        now=3_002,
    )
    assert completed is True
    assert await service.get_request_result(
        user_id="user-1",
        project_id="project-1",
        source_id="source-1",
        request_id="request-1",
        requesting_client_id="browser-1",
        now=3_003,
    ) == {"status": "completed", "encrypted_envelope": "opaque-result"}

    with pytest.raises(ProjectRemoteAccessError, match="request_already_completed"):
        await service.complete_request(
            user_id="user-1",
            device_fingerprint_hash="device-cli",
            source_session_id="session-1",
            project_id="project-1",
            source_id="source-1",
            request_id="request-1",
            key_epoch=1,
            encrypted_envelope="replayed-result",
            now=3_004,
        )


@pytest.mark.anyio
async def test_cross_user_project_and_expired_session_requests_fail_closed() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-cli",
        source_session_id="session-1",
        bindings=[binding()],
        confirmed_takeover=False,
        now=4_000,
    )

    for user_id, project_id in (("user-2", "project-1"), ("user-1", "project-2")):
        with pytest.raises(ProjectRemoteAccessError, match="source_offline"):
            await service.create_request(
                user_id=user_id,
                project_id=project_id,
                source_id="source-1",
                request_id=f"request-{user_id}-{project_id}",
                requesting_client_id="browser-1",
                operation="list",
                key_epoch=1,
                encrypted_envelope="opaque",
                now=4_001,
            )

    with pytest.raises(ProjectRemoteAccessError, match="source_offline"):
        await service.create_request(
            user_id="user-1",
            project_id="project-1",
            source_id="source-1",
            request_id="request-expired",
            requesting_client_id="browser-1",
            operation="list",
            key_epoch=1,
            encrypted_envelope="opaque",
            now=4_046,
        )


@pytest.mark.anyio
async def test_rate_queue_and_payload_limits_reject_before_delivery() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-cli",
        source_session_id="session-1",
        bindings=[binding()],
        confirmed_takeover=False,
        now=5_000,
    )

    with pytest.raises(ProjectRemoteAccessError, match="payload_too_large"):
        await service.create_request(
            user_id="user-1",
            project_id="project-1",
            source_id="source-1",
            request_id="oversized",
            requesting_client_id="browser-1",
            operation="search",
            key_epoch=1,
            encrypted_envelope="x" * (256 * 1024 + 1),
            now=5_001,
        )
    assert cache.published == []

    for index in range(20):
        result = await service.create_request(
            user_id="user-1",
            project_id="project-1",
            source_id="source-1",
            request_id=f"request-{index}",
            requesting_client_id="browser-1",
            operation="search",
            key_epoch=1,
            encrypted_envelope="opaque",
            now=5_001,
        )
        assert result["status"] == ("delivered" if index < 4 else "queued")

    with pytest.raises(ProjectRemoteAccessError, match="source_queue_full"):
        await service.create_request(
            user_id="user-1",
            project_id="project-1",
            source_id="source-1",
            request_id="request-21",
            requesting_client_id="browser-1",
            operation="search",
            key_epoch=1,
            encrypted_envelope="opaque",
            now=5_001,
        )


@pytest.mark.anyio
async def test_service_instances_for_one_cache_serialize_state_mutations() -> None:
    cache = MemoryCache()
    first = ProjectRemoteAccessService(cache)
    second = ProjectRemoteAccessService(cache)

    assert first._lock is second._lock


@pytest.mark.anyio
async def test_takeover_clears_non_overlapping_bindings_from_replaced_session() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-1",
        source_session_id="session-1",
        bindings=[binding(), binding("project-2", "source-2")],
        confirmed_takeover=False,
        now=5_500,
    )
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-2",
        source_session_id="session-2",
        bindings=[binding()],
        confirmed_takeover=True,
        now=5_501,
    )

    with pytest.raises(ProjectRemoteAccessError, match="source_offline"):
        await service.get_active_binding("user-1", "project-2", "source-2", now=5_502)


@pytest.mark.anyio
async def test_expired_requests_release_capacity_and_cannot_be_replayed() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-cli",
        source_session_id="session-1",
        bindings=[binding()],
        confirmed_takeover=False,
        now=6_000,
    )
    for index in range(4):
        await service.create_request(
            user_id="user-1",
            project_id="project-1",
            source_id="source-1",
            request_id=f"expired-{index}",
            requesting_client_id="browser-1",
            operation="list",
            key_epoch=1,
            encrypted_envelope="opaque",
            now=6_001,
        )
    await service.heartbeat_session(user_id="user-1", source_session_id="session-1", now=6_040)

    created = await service.create_request(
        user_id="user-1",
        project_id="project-1",
        source_id="source-1",
        request_id="replacement",
        requesting_client_id="browser-1",
        operation="list",
        key_epoch=1,
        encrypted_envelope="opaque",
        now=6_047,
    )
    assert created["status"] == "delivered"
    with pytest.raises(ProjectRemoteAccessError, match="duplicate_request_id"):
        await service.create_request(
            user_id="user-1",
            project_id="project-1",
            source_id="source-1",
            request_id="expired-0",
            requesting_client_id="browser-1",
            operation="list",
            key_epoch=1,
            encrypted_envelope="opaque",
            now=6_047,
        )


@pytest.mark.anyio
async def test_publish_failure_rolls_back_request_and_capacity() -> None:
    cache = FailingPublishCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1",
        device_fingerprint_hash="device-cli",
        source_session_id="session-1",
        bindings=[binding()],
        confirmed_takeover=False,
        now=7_000,
    )
    with pytest.raises(ProjectRemoteAccessError, match="request_delivery_unavailable"):
        await service.create_request(
            user_id="user-1",
            project_id="project-1",
            source_id="source-1",
            request_id="request-1",
            requesting_client_id="browser-1",
            operation="list",
            key_epoch=1,
            encrypted_envelope="opaque",
            now=7_001,
        )
    assert await cache.get(service._request_key("user-1", "request-1")) is None
    session = await cache.get(service._session_key("user-1", "session-1"))
    assert session["in_flight"] == []


@pytest.mark.anyio
async def test_personal_and_team_contexts_are_independent_and_bind_both_peer_identities() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="host-1",
        team_id=None,
        device_fingerprint_hash="personal-device",
        source_session_id="personal-session",
        bindings=[binding()],
        confirmed_takeover=False,
        now=8_000,
    )
    await service.register_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="team-device",
        source_session_id="team-session",
        bindings=[binding()],
        confirmed_takeover=False,
        now=8_000,
    )

    personal = await service.get_active_binding("host-1", "project-1", "source-1", now=8_001)
    team = await service.get_active_binding(
        "requester-1", "project-1", "source-1", team_id="team-1", now=8_001
    )
    assert personal["source_session_id"] == "personal-session"
    assert team["source_session_id"] == "team-session"

    created = await service.create_request(
        user_id="requester-1",
        team_id="team-1",
        project_id="project-1",
        source_id="source-1",
        request_id="team-request",
        requesting_client_id="request-client",
        requesting_device_fingerprint_hash="request-device",
        operation="search",
        key_epoch=1,
        encrypted_envelope="opaque-team-request",
        now=8_002,
    )
    assert created["status"] == "delivered"
    context_hash = service._hash_identity("team-1")
    assert created["routing_identity"] == {
        "context_type": "team",
        "context_id_hash": context_hash,
        "host_member_hash": service._hash_identity(
            f"{context_hash}:{service._hash_identity('host-1')}"
        ),
        "host_device_fingerprint_hash": service._hash_identity(f"{context_hash}:team-device"),
        "requester_member_hash": service._hash_identity(
            f"{context_hash}:{service._hash_identity('requester-1')}"
        ),
        "requester_device_fingerprint_hash": service._hash_identity(f"{context_hash}:request-device"),
    }
    channel, event = cache.published[-1]
    assert channel == f"user_updates::{service._hash_identity('host-1')}"
    assert event["payload"]["routing_identity"] == created["routing_identity"]

    await service.complete_request(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="team-device",
        source_session_id="team-session",
        project_id="project-1",
        source_id="source-1",
        request_id="team-request",
        key_epoch=1,
        encrypted_envelope="opaque-team-result",
        now=8_003,
    )
    with pytest.raises(ProjectRemoteAccessError, match="request_not_found"):
        await service.get_request_result(
            user_id="other-member",
            team_id="team-1",
            project_id="project-1",
            source_id="source-1",
            request_id="team-request",
            requesting_client_id="request-client",
            requesting_device_fingerprint_hash="request-device",
            now=8_004,
        )
    assert await service.get_request_result(
        user_id="requester-1",
        team_id="team-1",
        project_id="project-1",
        source_id="source-1",
        request_id="team-request",
        requesting_client_id="request-client",
        requesting_device_fingerprint_hash="request-device",
        now=8_004,
    ) == {"status": "completed", "encrypted_envelope": "opaque-team-result"}


@pytest.mark.anyio
async def test_personal_request_frame_omits_team_routing_identity() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="owner-1",
        team_id=None,
        device_fingerprint_hash="personal-device",
        source_session_id="personal-session",
        bindings=[binding()],
        confirmed_takeover=False,
        now=8_100,
    )

    created = await service.create_request(
        user_id="owner-1",
        project_id="project-1",
        source_id="source-1",
        request_id="personal-request",
        requesting_client_id="request-client",
        operation="list",
        key_epoch=1,
        encrypted_envelope="opaque-personal-request",
        now=8_101,
    )

    assert "routing_identity" not in created
    assert "routing_identity" not in cache.published[-1][1]["payload"]


@pytest.mark.anyio
async def test_team_offboarding_revokes_host_sessions_and_pending_work() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="team-device",
        source_session_id="team-session",
        bindings=[binding()],
        confirmed_takeover=False,
        now=9_000,
    )
    await service.create_request(
        user_id="requester-1",
        team_id="team-1",
        project_id="project-1",
        source_id="source-1",
        request_id="pending-request",
        requesting_client_id="request-client",
        requesting_device_fingerprint_hash="request-device",
        operation="read_text",
        key_epoch=1,
        encrypted_envelope="opaque",
        now=9_001,
    )

    assert await service.revoke_member(team_id="team-1", member_user_id="host-1") is True
    with pytest.raises(ProjectRemoteAccessError, match="source_offline"):
        await service.get_active_binding(
            "requester-1", "project-1", "source-1", team_id="team-1", now=9_002
        )
    with pytest.raises(ProjectRemoteAccessError, match="request_already_completed"):
        await service.complete_request(
            user_id="host-1",
            team_id="team-1",
            device_fingerprint_hash="team-device",
            source_session_id="team-session",
            project_id="project-1",
            source_id="source-1",
            request_id="pending-request",
            key_epoch=1,
            encrypted_envelope="stale-result",
            now=9_003,
        )


@pytest.mark.anyio
async def test_team_deletion_revokes_all_host_sessions_and_pending_work() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    for host_user_id, source_session_id, source_id in (
        ("host-1", "session-1", "source-1"),
        ("host-2", "session-2", "source-2"),
    ):
        await service.register_session(
            user_id=host_user_id,
            team_id="team-1",
            device_fingerprint_hash=f"device-{host_user_id}",
            source_session_id=source_session_id,
            bindings=[binding(source_id=source_id)],
            confirmed_takeover=False,
            now=9_100,
        )
    await service.create_request(
        user_id="requester-1",
        team_id="team-1",
        project_id="project-1",
        source_id="source-1",
        request_id="pending-team-request",
        requesting_client_id="request-client",
        operation="list",
        key_epoch=1,
        encrypted_envelope="opaque",
        now=9_101,
    )

    assert await service.revoke_team(team_id="team-1") is True
    for source_id in ("source-1", "source-2"):
        with pytest.raises(ProjectRemoteAccessError, match="source_offline"):
            await service.get_active_binding(
                "requester-1", "project-1", source_id, team_id="team-1", now=9_102
            )
    with pytest.raises(ProjectRemoteAccessError, match="request_already_completed"):
        await service.complete_request(
            user_id="host-1",
            team_id="team-1",
            device_fingerprint_hash="device-host-1",
            source_session_id="session-1",
            project_id="project-1",
            source_id="source-1",
            request_id="pending-team-request",
            key_epoch=1,
            encrypted_envelope="stale-result",
            now=9_103,
        )


@pytest.mark.anyio
async def test_team_heartbeat_refreshes_and_disconnect_removes_all_session_indexes() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="team-device",
        source_session_id="team-session",
        bindings=[binding()],
        confirmed_takeover=False,
        now=9_200,
    )
    member_key = service._member_sessions_key("team-1", "host-1")
    team_key = service._team_sessions_key("team-1")
    cache.ttls[member_key] = 1
    cache.ttls[team_key] = 1

    await service.heartbeat_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="team-device",
        source_session_id="team-session",
        now=9_215,
    )

    assert cache.ttls[member_key] == RESULT_CACHE_TTL_SECONDS
    assert cache.ttls[team_key] == RESULT_CACHE_TTL_SECONDS
    assert await service.disconnect_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="team-device",
        source_session_id="team-session",
        now=9_216,
    ) is True
    assert await cache.get(member_key) is None
    assert await cache.get(team_key) is None

    await service.register_session(
        user_id="host-1", team_id="team-1", device_fingerprint_hash="device-stale",
        source_session_id="session-stale", bindings=[binding(source_id="source-2")],
        confirmed_takeover=False, now=9_502,
    )
    await cache.delete(service._session_key("team-1", "session-stale", "team"))
    assert await service.revoke_source(
        user_id="host-1", team_id="team-1", project_id="project-1", source_id="source-2",
    ) is True
    assert await cache.get(member_key) is None
    assert await cache.get(team_key) is None


@pytest.mark.anyio
async def test_team_completed_result_indexes_refresh_then_clear_on_consumption() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="host-1", team_id="team-1", device_fingerprint_hash="team-device",
        source_session_id="team-session", bindings=[binding()], confirmed_takeover=False, now=9_300,
    )
    await service.create_request(
        user_id="requester-1", team_id="team-1", project_id="project-1", source_id="source-1",
        request_id="team-request", requesting_client_id="request-client",
        requesting_device_fingerprint_hash="request-device", operation="list", key_epoch=1,
        encrypted_envelope="opaque-request", now=9_301,
    )
    member_key = service._member_requests_key("team-1", "requester-1")
    team_key = service._team_requests_key("team-1")
    cache.ttls[member_key] = 1
    cache.ttls[team_key] = 1

    await service.complete_request(
        user_id="host-1", team_id="team-1", device_fingerprint_hash="team-device",
        source_session_id="team-session", project_id="project-1", source_id="source-1",
        request_id="team-request", key_epoch=1, encrypted_envelope="opaque-result", now=9_302,
    )

    assert cache.ttls[member_key] == RESULT_CACHE_TTL_SECONDS
    assert cache.ttls[team_key] == RESULT_CACHE_TTL_SECONDS
    assert await service.get_request_result(
        user_id="requester-1", team_id="team-1", project_id="project-1", source_id="source-1",
        request_id="team-request", requesting_client_id="request-client",
        requesting_device_fingerprint_hash="request-device", now=9_303,
    ) == {"status": "completed", "encrypted_envelope": "opaque-result"}
    assert await cache.get(service._result_key("team-1", "team-request", "team")) is None
    assert await cache.get(member_key) is None
    assert await cache.get(team_key) is None


@pytest.mark.anyio
async def test_team_expired_request_pruning_removes_request_indexes() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="host-1", team_id="team-1", device_fingerprint_hash="team-device",
        source_session_id="team-session", bindings=[binding()], confirmed_takeover=False, now=9_400,
    )
    await service.create_request(
        user_id="requester-1", team_id="team-1", project_id="project-1", source_id="source-1",
        request_id="expired-request", requesting_client_id="request-client", operation="list",
        key_epoch=1, encrypted_envelope="opaque", now=9_401,
    )
    await service.heartbeat_session(
        user_id="host-1", team_id="team-1", device_fingerprint_hash="team-device",
        source_session_id="team-session", now=9_415,
    )
    await service.heartbeat_session(
        user_id="host-1", team_id="team-1", device_fingerprint_hash="team-device",
        source_session_id="team-session", now=9_447,
    )

    assert await cache.get(service._member_requests_key("team-1", "requester-1")) is None
    assert await cache.get(service._team_requests_key("team-1")) is None


@pytest.mark.anyio
async def test_team_takeover_and_source_revocation_remove_all_session_indexes() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="host-1", team_id="team-1", device_fingerprint_hash="device-old",
        source_session_id="session-old", bindings=[binding()], confirmed_takeover=False, now=9_500,
    )
    await service.register_session(
        user_id="host-1", team_id="team-1", device_fingerprint_hash="device-new",
        source_session_id="session-new", bindings=[binding()], confirmed_takeover=True, now=9_501,
    )

    member_key = service._member_sessions_key("team-1", "host-1")
    team_key = service._team_sessions_key("team-1")
    assert await cache.get(member_key) == ["session-new"]
    assert await cache.get(team_key) == ["session-new"]
    assert await service.revoke_source(
        user_id="host-1", team_id="team-1", project_id="project-1", source_id="source-1",
    ) is True
    assert await cache.get(member_key) is None
    assert await cache.get(team_key) is None


@pytest.mark.anyio
async def test_team_takeover_rejects_stale_member_and_device_lifecycle_messages() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="device-old",
        source_session_id="session-old",
        bindings=[binding()],
        confirmed_takeover=False,
        now=10_000,
    )
    await service.create_request(
        user_id="requester-1",
        team_id="team-1",
        project_id="project-1",
        source_id="source-1",
        request_id="old-session-request",
        requesting_client_id="request-client",
        requesting_device_fingerprint_hash="request-device",
        operation="list",
        key_epoch=1,
        encrypted_envelope="opaque",
        now=10_001,
    )
    await service.register_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="device-new",
        source_session_id="session-new",
        bindings=[binding()],
        confirmed_takeover=True,
        now=10_002,
    )

    with pytest.raises(ProjectRemoteAccessError, match="session_scope_mismatch"):
        await service.heartbeat_session(
            user_id="host-1",
            team_id="team-1",
            device_fingerprint_hash="device-old",
            source_session_id="session-new",
            now=10_020,
        )
    assert await service.disconnect_session(
        user_id="other-member",
        team_id="team-1",
        device_fingerprint_hash="device-new",
        source_session_id="session-new",
        now=10_021,
    ) is False
    active = await service.get_active_binding(
        "host-1", "project-1", "source-1", team_id="team-1", now=10_022
    )
    assert active["source_session_id"] == "session-new"
    with pytest.raises(ProjectRemoteAccessError, match="request_already_completed"):
        await service.complete_request(
            user_id="host-1",
            team_id="team-1",
            device_fingerprint_hash="device-old",
            source_session_id="session-old",
            project_id="project-1",
            source_id="source-1",
            request_id="old-session-request",
            key_epoch=1,
            encrypted_envelope="stale-result",
            now=10_023,
        )


@pytest.mark.anyio
async def test_team_heartbeat_membership_failure_revokes_session_and_offlines_sources() -> None:
    cache = MemoryCache()
    directus = DirectusAccessStub()
    websocket = MemoryWebSocket()
    payload = {
        "team_id": "team-1",
        "source_session_id": "team-session",
        "confirmed_takeover": False,
        "bindings": [binding()],
    }
    await handle_project_remote_access_register(
        websocket=websocket,
        cache_service=cache,
        directus_service=directus,
        user_id="host-1",
        device_fingerprint_hash="device-1",
        stable_device_fingerprint_hash="stable-device-1",
        payload=payload,
    )
    assert websocket.messages[-1]["type"] == "project_remote_access_registered"

    directus.team.active = False
    await handle_project_remote_access_heartbeat(
        websocket=websocket,
        cache_service=cache,
        directus_service=directus,
        user_id="host-1",
        device_fingerprint_hash="device-1",
        payload={"team_id": "team-1", "source_session_id": "team-session"},
    )
    assert websocket.messages[-1]["payload"]["code"] == "team_membership_required"
    service_key = ProjectRemoteAccessService._session_key("team-1", "team-session", "team")
    assert await cache.get(service_key) is None
    assert directus.project.offlined_members == [("team-1", "host-1")]
    with pytest.raises(ProjectRemoteAccessError, match="source_offline"):
        await ProjectRemoteAccessService(cache).get_active_binding(
            "host-1", "project-1", "source-1", team_id="team-1", now=int(time.time())
        )


@pytest.mark.anyio
async def test_team_rest_request_route_uses_team_context_and_requester_identity() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    now = int(time.time())
    await service.register_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="host-device",
        source_session_id="team-session",
        bindings=[binding()],
        confirmed_takeover=False,
        now=now,
    )
    directus = DirectusAccessStub()
    token = "requester-refresh-token"
    token_hash = ProjectRemoteAccessService._hash_identity(token)
    cache.values["user_tokens:requester-1"] = {
        token_hash: {"device_hash": "b" * 64, "connection_hash": "a" * 64}
    }
    response = await create_project_remote_access_request(
        project_id="project-1",
        source_id="source-1",
        body=ProjectRemoteAccessRequestCreate(
            request_id="route-request",
            requesting_client_id="request-client",
            operation="list",
            key_epoch=1,
            encrypted_envelope="opaque",
        ),
        request=SimpleNamespace(
            app=SimpleNamespace(state=SimpleNamespace(cache_service=cache)),
            cookies={"auth_refresh_token": token},
        ),
        team_id="team-1",
        current_user=SimpleNamespace(id="requester-1"),
        directus_service=directus,
    )

    assert response["status"] == "delivered"
    assert response["routing_identity"]["context_type"] == "team"
    context_hash = service._hash_identity("team-1")
    assert response["routing_identity"]["requester_device_fingerprint_hash"] == service._hash_identity(
        f"{context_hash}:{'b' * 64}"
    )
    assert cache.published[-1][1]["payload"]["requesting_client_id"] == "request-client"


# contract-test: supporting surface=rest_api assertions=projects.local-agents.switch,projects.local-agents.personal-only
@pytest.mark.anyio
async def test_agent_requests_need_the_switch_a_user_action_and_a_personal_project() -> None:
    def body(**changes: Any) -> ProjectRemoteAccessRequestCreate:
        return ProjectRemoteAccessRequestCreate(**{
            "request_id": "agent", "requesting_client_id": "browser", "operation": "agent_command",
            "key_epoch": 1, "encrypted_envelope": "opaque", "user_initiated": True, **changes,
        })

    with pytest.raises(ValidationError):
        body(user_initiated=False)
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    now = int(time.time())
    await service.register_session(
        user_id="user-1", device_fingerprint_hash="device-cli", source_session_id="session-1",
        bindings=[{**binding(), "capabilities": ["read", "agent"]}], confirmed_takeover=False, now=now,
    )
    session = "signed-in requester"
    cache.values["user_tokens:user-1"] = {
        ProjectRemoteAccessService._hash_identity(session): {"device_hash": "b" * 64, "connection_hash": "a" * 64}
    }

    async def send(enabled: bool, team_id: str | None = None) -> dict[str, Any]:
        overrides = {"feature_overrides": {"enabled": ["platform:local-agents"] if enabled else []}}
        state = SimpleNamespace(
            cache_service=cache, config_manager=SimpleNamespace(get_backend_config=lambda: overrides),
        )
        return await create_project_remote_access_request(
            project_id="project-1", source_id="source-1", body=body(),
            request=SimpleNamespace(app=SimpleNamespace(state=state), cookies={"auth_refresh_token": session}),
            team_id=team_id, current_user=SimpleNamespace(id="user-1"), directus_service=DirectusAccessStub(),
        )

    for enabled, team_id, detail in (
        (False, None, "LOCAL_AGENTS_DISABLED"), (True, "team-1", "LOCAL_AGENTS_PERSONAL_ONLY"),
    ):
        with pytest.raises(HTTPException) as refused:
            await send(enabled, team_id)
        assert (refused.value.status_code, refused.value.detail) == (403, detail)
    assert not cache.published
    assert (await send(True))["status"] == "delivered"
    assert cache.published[-1][1]["payload"]["user_initiated"] is True

    for changes, code in (
        ({"user_initiated": False}, "user_action_required"),
        ({"user_initiated": True, "team_id": "team-1"}, "agents_personal_only"),
    ):
        with pytest.raises(ProjectRemoteAccessError, match=code):
            await service.create_request(**{
                "user_id": "user-1", "project_id": "project-1", "source_id": "source-1",
                "request_id": "x", "requesting_client_id": "browser", "operation": "agent_events",
                "key_epoch": 1, "encrypted_envelope": "opaque", "now": now, **changes,
            })


@pytest.mark.anyio
async def test_agent_requests_need_the_capability_of_the_host() -> None:
    service = ProjectRemoteAccessService(MemoryCache())
    await service.register_session(
        user_id="user-1", device_fingerprint_hash="device-cli", source_session_id="session-1",
        bindings=[{**binding(), "capabilities": ["read", "write_request", "run_command"]}],
        confirmed_takeover=False, now=2_000,
    )
    with pytest.raises(ProjectRemoteAccessError, match="source_capability_denied"):
        await service.create_request(
            user_id="user-1", project_id="project-1", source_id="source-1", request_id="agent",
            requesting_client_id="browser", operation="agent_command", key_epoch=1,
            encrypted_envelope="opaque", now=2_001, user_initiated=True,
        )


def test_remote_request_rejects_client_supplied_device_fingerprint() -> None:
    with pytest.raises(ValidationError, match="requesting_device_fingerprint_hash"):
        ProjectRemoteAccessRequestCreate(
            request_id="route-request",
            requesting_client_id="request-client",
            requesting_device_fingerprint_hash="forged-request-device",
            operation="list",
            key_epoch=1,
            encrypted_envelope="opaque",
        )


@pytest.mark.anyio
async def test_team_request_revokes_stale_host_before_delivery_and_marks_sources_offline() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    now = int(time.time())
    await service.register_session(
        user_id="host-1",
        team_id="team-1",
        device_fingerprint_hash="host-device",
        source_session_id="team-session",
        bindings=[binding()],
        confirmed_takeover=False,
        now=now,
    )
    directus = DirectusAccessStub()
    directus.team.inactive_users.add("host-1")
    token = "requester-refresh-token"
    cache.values["user_tokens:requester-1"] = {
        service._hash_identity(token): {"device_hash": "b" * 64, "connection_hash": "a" * 64}
    }

    with pytest.raises(Exception, match="source_offline"):
        await create_project_remote_access_request(
            project_id="project-1",
            source_id="source-1",
            body=ProjectRemoteAccessRequestCreate(
                request_id="route-request",
                requesting_client_id="request-client",
                operation="list",
                key_epoch=1,
                encrypted_envelope="opaque",
            ),
            request=SimpleNamespace(
                app=SimpleNamespace(state=SimpleNamespace(cache_service=cache)),
                cookies={"auth_refresh_token": token},
            ),
            team_id="team-1",
            current_user=SimpleNamespace(id="requester-1"),
            directus_service=directus,
        )

    assert cache.published == []
    assert directus.project.offlined_members == [("team-1", "host-1")]
    with pytest.raises(ProjectRemoteAccessError, match="source_offline"):
        await service.get_active_binding(
            "requester-1", "project-1", "source-1", team_id="team-1", now=now
        )


class _ChatStub:
    def __init__(self, chats: dict[str, dict[str, Any]]) -> None:
        self.chats = chats

    async def get_chat_metadata(self, chat_id: str, admin_required: bool = False, fields: str | None = None):
        return self.chats.get(chat_id)


def _chat(user_id: str, parent_id: str | None = None) -> dict[str, Any]:
    return {
        "hashed_user_id": hashlib.sha256(user_id.encode()).hexdigest(),
        "hashed_team_id": None,
        "parent_id": parent_id,
    }


@pytest.mark.anyio
async def test_root_chat_id_resolves_through_sub_chats_and_rejects_foreign_chats() -> None:
    from backend.core.api.app.services.project_remote_access_service import resolve_root_chat_id

    directus = SimpleNamespace(chat=_ChatStub({
        "root-1": _chat("user-1"),
        "sub-1": _chat("user-1", "root-1"),
        "sub-2": _chat("user-1", "sub-1"),
        "foreign": _chat("user-2"),
        "loop-a": _chat("user-1", "loop-b"),
        "loop-b": _chat("user-1", "loop-a"),
    }))
    assert await resolve_root_chat_id(directus, "user-1", "sub-2") == "root-1"
    assert await resolve_root_chat_id(directus, "user-1", "root-1") == "root-1"
    for bad in ("foreign", "missing", "loop-a"):
        with pytest.raises(ProjectRemoteAccessError):
            await resolve_root_chat_id(directus, "user-1", bad)


@pytest.mark.anyio
async def test_workspace_chat_id_is_published_for_reads_and_omitted_without_chat() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1", device_fingerprint_hash="connection-cli",
        source_session_id="session-1", bindings=[binding()],
        confirmed_takeover=False, now=2_000,
    )
    common = dict(
        user_id="user-1", project_id="project-1", source_id="source-1",
        requesting_client_id="browser-1", operation="read_text", key_epoch=1,
        encrypted_envelope="opaque", now=2_001,
    )
    await service.create_request(request_id="r-1", workspace_chat_id="0a1b-2c3d", **common)
    await service.create_request(request_id="r-2", **common)
    assert cache.published[-2][1]["payload"]["workspace_chat_id"] == "0a1b-2c3d"
    assert "workspace_chat_id" not in cache.published[-1][1]["payload"]


@pytest.mark.anyio
@pytest.mark.parametrize("bad", ["", "../x", "a/b", "-lead", "a b", "x" * 129])
async def test_invalid_workspace_chat_id_is_rejected_not_sanitised(bad: str) -> None:
    service = ProjectRemoteAccessService(MemoryCache())
    with pytest.raises(ProjectRemoteAccessError) as exc:
        await service.create_request(
            user_id="user-1", project_id="project-1", source_id="source-1",
            request_id="r-1", requesting_client_id="browser-1", operation="list",
            key_epoch=1, encrypted_envelope="opaque", now=2_001, workspace_chat_id=bad,
        )
    assert exc.value.code == "invalid_workspace_chat_id"


DIGEST_RUN = "c" * 64
DIGEST_OTHER = "d" * 64


class _ConsumableCache(MemoryCache):
    async def get_and_delete(self, key: str) -> Any:
        return self.values.pop(key, None)


def _command_authorizer(cache: _ConsumableCache, write_mode: str):
    from backend.core.api.app.services.project_write_authorization_service import (
        ProjectWriteAuthorizationService,
    )

    class Authorizer(ProjectWriteAuthorizationService):
        async def _current_write_decision(self, **_kwargs: Any) -> dict[str, Any]:
            return {
                "authorized": True, "write_mode": write_mode,
                "focus_id_hash": "focus-hash", "settings_revision": "rev-1", "team_role": "owner",
            }

    return Authorizer(SimpleNamespace(), cache)


async def _approve_command(authorizer: Any, digest: str = DIGEST_RUN) -> None:
    await authorizer.approve_write(
        user_id="user-1", chat_id="chat-1", project_id="project-1",
        operation_id="op-run-1", proposal_digest=digest,
    )


def _authorize(authorizer: Any, digest: str, *, consume: bool) -> Any:
    return authorizer.require_write_authorization(
        requester_user_id="user-1", chat_id="chat-1", project_id="project-1",
        operation_id="op-run-1", proposal_digest=digest,
        consume_approval=consume, single_use=True,
    )


@pytest.mark.anyio
async def test_run_command_request_is_write_class_and_carries_workspace_and_digest() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1", device_fingerprint_hash="connection-cli",
        stable_device_fingerprint_hash="stable-cli", source_session_id="session-1",
        bindings=[{**binding(), "capabilities": ["read", "run_command"]}],
        confirmed_takeover=False, now=2_000,
    )
    common = dict(
        user_id="user-1", project_id="project-1", source_id="source-1",
        requesting_client_id="chat-client", operation="run_command", key_epoch=1,
        encrypted_envelope="opaque", now=2_001,
    )
    with pytest.raises(ProjectRemoteAccessError, match="write_context_required"):
        await service.create_request(request_id="cmd-0", **common)
    await service.create_request(
        request_id="cmd-1", chat_id="sub-1", operation_id="op-run-1",
        proposal_digest=DIGEST_RUN, workspace_chat_id="root-1", **common,
    )
    payload = cache.published[-1][1]["payload"]
    assert payload["operation"] == "run_command"
    assert (payload["chat_id"], payload["operation_id"], payload["proposal_digest"]) == (
        "sub-1", "op-run-1", DIGEST_RUN,
    )
    assert payload["workspace_chat_id"] == "root-1"
    delivery = await service.require_remote_write_request(
        host_user_id="user-1", project_id="project-1", source_id="source-1",
        source_session_id="session-1", request_id="cmd-1",
        stable_device_fingerprint_hash="stable-cli", now=2_002,
    )
    assert delivery["operation"] == "run_command"


@pytest.mark.anyio
async def test_run_command_needs_run_command_capability_not_write_request() -> None:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1", device_fingerprint_hash="connection-cli",
        source_session_id="session-1",
        bindings=[{**binding(), "capabilities": ["read", "write_request"]}],
        confirmed_takeover=False, now=2_000,
    )
    with pytest.raises(ProjectRemoteAccessError, match="source_capability_denied"):
        await service.create_request(
            user_id="user-1", project_id="project-1", source_id="source-1",
            request_id="cmd-1", requesting_client_id="chat-client", operation="run_command",
            key_epoch=1, encrypted_envelope="opaque", now=2_001, chat_id="chat-1",
            operation_id="op-run-1", proposal_digest=DIGEST_RUN,
        )


def test_run_command_request_model_requires_committed_proposal() -> None:
    with pytest.raises(ValidationError):
        ProjectRemoteAccessRequestCreate(
            request_id="r", requesting_client_id="c", operation="run_command",
            key_epoch=1, encrypted_envelope="opaque",
        )
    ProjectRemoteAccessRequestCreate(
        request_id="r", requesting_client_id="c", operation="run_command", key_epoch=1,
        encrypted_envelope="opaque", chat_id="chat-1", operation_id="op", proposal_digest=DIGEST_RUN,
    )


@pytest.mark.anyio
async def test_run_command_approval_matches_digest_and_is_single_use() -> None:
    from backend.core.api.app.services.project_write_authorization_service import (
        ProjectWriteAuthorizationError,
    )

    authorizer = _command_authorizer(_ConsumableCache(), "always_ask")
    with pytest.raises(ProjectWriteAuthorizationError) as missing:
        await _authorize(authorizer, DIGEST_RUN, consume=False)
    assert missing.value.code == "PROJECT_WRITE_APPROVAL_REQUIRED"
    await _approve_command(authorizer)
    with pytest.raises(ProjectWriteAuthorizationError) as wrong:
        await _authorize(authorizer, DIGEST_OTHER, consume=False)
    assert wrong.value.code == "PROJECT_WRITE_APPROVAL_MISMATCH"
    assert (await _authorize(authorizer, DIGEST_RUN, consume=False))["approval"] == "approved"
    assert (await _authorize(authorizer, DIGEST_RUN, consume=True))["approval"] == "consumed"
    for consume in (False, True):
        with pytest.raises(ProjectWriteAuthorizationError) as reused:
            await _authorize(authorizer, DIGEST_RUN, consume=consume)
        assert reused.value.code == "PROJECT_OPERATION_ALREADY_USED"


@pytest.mark.anyio
async def test_run_command_operation_id_is_single_use_when_writes_apply_automatically() -> None:
    from backend.core.api.app.services.project_write_authorization_service import (
        ProjectWriteAuthorizationError,
    )

    authorizer = _command_authorizer(_ConsumableCache(), "apply_and_show")
    assert (await _authorize(authorizer, DIGEST_RUN, consume=False))["approval"] == "not_required"
    assert (await _authorize(authorizer, DIGEST_RUN, consume=True))["approval"] == "not_required"
    with pytest.raises(ProjectWriteAuthorizationError) as reused:
        await _authorize(authorizer, DIGEST_RUN, consume=True)
    assert reused.value.code == "PROJECT_OPERATION_ALREADY_USED"


@pytest.mark.anyio
async def test_run_command_from_sub_chat_resolves_to_parent_workspace() -> None:
    from backend.core.api.app.services.project_remote_access_service import resolve_root_chat_id

    directus = SimpleNamespace(chat=_ChatStub({
        "root-1": _chat("user-1"), "sub-1": _chat("user-1", "root-1"),
    }))
    assert await resolve_root_chat_id(directus, "user-1", "sub-1") == "root-1"


async def _git_service(capabilities: list[str]) -> tuple[ProjectRemoteAccessService, "MemoryCache"]:
    cache = MemoryCache()
    service = ProjectRemoteAccessService(cache)
    await service.register_session(
        user_id="user-1", device_fingerprint_hash="connection-cli",
        stable_device_fingerprint_hash="stable-cli", source_session_id="session-1",
        bindings=[{**binding(), "capabilities": capabilities}],
        confirmed_takeover=False, now=2_000,
    )
    return service, cache


def _git_common(operation: str) -> dict:
    return dict(
        user_id="user-1", project_id="project-1", source_id="source-1",
        requesting_client_id="chat-client", operation=operation, key_epoch=1,
        encrypted_envelope="opaque", now=2_001,
    )


@pytest.mark.anyio
async def test_registration_accepts_run_command_capability() -> None:
    service, _ = await _git_service(["read", "run_command"])
    active = await service.get_active_binding("user-1", "project-1", "source-1", now=2_001)
    assert "run_command" in active["capabilities"]


@pytest.mark.anyio
async def test_git_status_is_read_class_without_authorization_context() -> None:
    service, cache = await _git_service(["read"])
    await service.create_request(
        request_id="gs-1", workspace_chat_id="root-1", **_git_common("git_status"),
    )
    payload = cache.published[-1][1]["payload"]
    assert payload["operation"] == "git_status"
    assert payload["workspace_chat_id"] == "root-1"
    assert "operation_id" not in payload
    denied, _ = await _git_service(["write_request", "run_command"])
    with pytest.raises(ProjectRemoteAccessError, match="source_capability_denied"):
        await denied.create_request(request_id="gs-2", **_git_common("git_status"))


@pytest.mark.anyio
@pytest.mark.parametrize("operation", ["git_commit", "git_land"])
async def test_git_write_operations_need_write_context_and_write_capability(operation: str) -> None:
    service, cache = await _git_service(["read", "write_request"])
    with pytest.raises(ProjectRemoteAccessError, match="write_context_required"):
        await service.create_request(request_id="g-0", **_git_common(operation))
    await service.create_request(
        request_id="g-1", chat_id="sub-1", operation_id="op-git-1",
        proposal_digest=DIGEST_RUN, workspace_chat_id="root-1", **_git_common(operation),
    )
    payload = cache.published[-1][1]["payload"]
    assert payload["operation"] == operation
    assert (payload["chat_id"], payload["operation_id"], payload["proposal_digest"]) == (
        "sub-1", "op-git-1", DIGEST_RUN,
    )
    assert payload["workspace_chat_id"] == "root-1"
    delivery = await service.require_remote_write_request(
        host_user_id="user-1", project_id="project-1", source_id="source-1",
        source_session_id="session-1", request_id="g-1",
        stable_device_fingerprint_hash="stable-cli", now=2_002,
    )
    assert delivery["operation"] == operation
    read_only, _ = await _git_service(["read", "run_command"])
    with pytest.raises(ProjectRemoteAccessError, match="source_capability_denied"):
        await read_only.create_request(
            request_id="g-2", chat_id="c", operation_id="o", proposal_digest=DIGEST_RUN,
            **_git_common(operation),
        )


def test_git_operations_are_single_use_and_modelled() -> None:
    from backend.core.api.app.services.project_remote_access_service import (
        SINGLE_USE_OPERATIONS,
        WRITE_OPERATIONS,
    )

    assert {"git_commit", "git_land", "run_command"} <= SINGLE_USE_OPERATIONS
    assert "git_status" not in WRITE_OPERATIONS
    ProjectRemoteAccessRequestCreate(
        request_id="r", requesting_client_id="c", operation="git_status",
        key_epoch=1, encrypted_envelope="opaque",
    )
    with pytest.raises(ValidationError):
        ProjectRemoteAccessRequestCreate(
            request_id="r", requesting_client_id="c", operation="git_commit",
            key_epoch=1, encrypted_envelope="opaque",
        )


@pytest.mark.anyio
async def test_git_commit_approval_is_consumed_once() -> None:
    from backend.core.api.app.services.project_write_authorization_service import (
        ProjectWriteAuthorizationError,
    )

    authorizer = _command_authorizer(_ConsumableCache(), "always_ask")
    await _approve_command(authorizer)
    assert (await _authorize(authorizer, DIGEST_RUN, consume=True))["approval"] == "consumed"
    with pytest.raises(ProjectWriteAuthorizationError) as reused:
        await _authorize(authorizer, DIGEST_RUN, consume=True)
    assert reused.value.code == "PROJECT_OPERATION_ALREADY_USED"
