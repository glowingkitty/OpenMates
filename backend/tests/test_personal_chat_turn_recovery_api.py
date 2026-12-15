"""First-party HTTPS routing and authority for sealed Personal completions."""

import hashlib
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from backend.core.api.app.routes import chat_turn_recovery, chats


CHAT = "11111111-1111-4111-8111-111111111111"
TURN = "22222222-2222-4222-8222-222222222222"
JOB = "33333333-3333-4333-8333-333333333333"
PREFIX = f"/v1/chats/{CHAT}/turns/{TURN}/recovery/{JOB}"
ADMIT = f"/v1/chats/{CHAT}/turns"
PRIVACY = f"{ADMIT}/{TURN}/privacy"


@pytest.fixture
def api(monkeypatch):
    """Keep the live route and replace credential and transaction dependencies."""
    app = FastAPI()
    app.include_router(chats.router)
    app.state.directus_service = object()
    app.state.limiter = chat_turn_recovery.limiter
    app.state.connection_manager = object()
    receipt_values = {}

    async def put_receipt(key, value, *, ttl):
        assert ttl == 30
        receipt_values[key] = value
        return True

    async def consume_receipt(key):
        return receipt_values.pop(key, None)

    app.state.cache_service = SimpleNamespace(set=put_receipt, get_and_delete=consume_receipt)
    app.state.encryption_service = object()
    auth = {"auth_source": "session", "user_id": "owner", "connection_hash": "verified-origin"}
    transaction = AsyncMock(return_value={"job_id": JOB})
    monkeypatch.setattr(chat_turn_recovery, "ChatRecoveryService", lambda directus: SimpleNamespace(execute=transaction))

    async def privacy_snapshot(directus, owner, known_generation=None):
        assert owner == "owner"
        return {
            "privacy_generation": "fixture-generation", "unchanged": known_generation == "fixture-generation",
            "personal_memories": {"memories": [], "encrypted_settings": "encrypted-settings"},
        }

    monkeypatch.setattr(chat_turn_recovery, "read_personal_privacy_snapshot", privacy_snapshot)
    monkeypatch.setattr(chat_turn_recovery, "fresh_personal_project_candidates", AsyncMock(return_value=[]))

    async def current_user(request: Request):
        request.state.auth_info = auth
        return SimpleNamespace(id="owner")

    app.dependency_overrides[chat_turn_recovery.get_current_user] = current_user
    return TestClient(app), auth, transaction


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted
def test_http_claim_uses_authenticated_connection_and_exact_path(api):
    client, _, transaction = api
    response = client.post(f"{PREFIX}/claim")
    assert response.status_code == 200
    assert response.headers["Cache-Control"] == "private, no-store"
    transaction.assert_awaited_once_with("lease_job", {
        "protocol_version": 1,
        "job_id": JOB,
        "hashed_user_id": hashlib.sha256(b"owner").hexdigest(),
        "device_hash": "verified-origin",
        "personal_chat_id": CHAT,
        "personal_turn_id": TURN,
    })


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted
@pytest.mark.parametrize("auth", [
    {"auth_source": "api_key"},
    {"user_id": "other-owner"},
    {"connection_hash": None},
])
def test_http_claim_rejects_unverified_session_before_transaction(api, auth):
    client, state, transaction = api
    state.update(auth)
    response = client.post(f"{PREFIX}/claim")
    assert response.status_code == 403
    transaction.assert_not_awaited()


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted
def test_http_persist_rejects_mismatched_message_and_binds_message_owner(api):
    client, _, transaction = api
    body = {
        "lease_generation": 1, "lease_token": "fixture-lease", "expected_messages_v": 1,
        "encrypted_assistant_message": {"chat_id": TURN, "hashed_user_id": "untrusted"},
    }
    assert client.post(f"{PREFIX}/persist", json=body).status_code == 409
    transaction.assert_not_awaited()

    body["encrypted_assistant_message"]["chat_id"] = CHAT
    assert client.post(f"{PREFIX}/persist", json=body).status_code == 200
    operation, fields = transaction.await_args.args
    assert operation == "persist_terminal"
    assert fields["personal_turn_id"] == TURN and fields["personal_chat_id"] == CHAT
    assert fields["encrypted_assistant_message"]["hashed_user_id"] == fields["hashed_user_id"]


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
@pytest.mark.parametrize(("code", "status"), [("version_conflict", 412), ("stale_lease", 409)])
def test_http_persist_distinguishes_version_conflict_from_stale_lease(api, code, status):
    client, _, transaction = api
    transaction.side_effect = chat_turn_recovery.ChatRecoveryProtocolError(409, code)
    body = {
        "lease_generation": 1, "lease_token": "fixture-lease", "expected_messages_v": 1,
        "encrypted_assistant_message": {"chat_id": CHAT},
    }
    response = client.post(f"{PREFIX}/persist", json=body)
    assert response.status_code == status
    assert response.json() == {"detail": {"error": code}}


def _text_turn(client):
    snapshot = client.post(PRIVACY)
    assert snapshot.status_code == 200
    assert snapshot.headers["Cache-Control"] == "private, no-store"
    receipt = snapshot.json()
    return {
        "turn_id": TURN, "expected_messages_v": 1, "chat_key_version": 1,
        "privacy_receipt_id": receipt["receipt_id"], "privacy_generation": receipt["privacy_generation"],
        "encrypted_chat_key": "wrapped", "recovery_public_key": "public-key", "encrypted_content": "ciphertext",
        "message": {"message_id": "test-message", "role": "user", "content": "Hello", "created_at": 1},
    }


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
def test_http_admission_dispatches_only_after_the_existing_durable_commit(api, monkeypatch):
    from backend.core.api.app.routes.handlers.websocket_handlers import message_received_handler

    client, _, transaction = api
    transaction.return_value = {"protocol_epoch": 1, "sends_paused": False}
    commit = AsyncMock(return_value={"preflight_id": JOB, "state": "PREPARED"})
    dispatch = AsyncMock(return_value=JOB)
    monkeypatch.setattr(chat_turn_recovery, "prepare_chat_turn", commit)
    monkeypatch.setattr(message_received_handler, "handle_message_received", dispatch)

    response = client.post(ADMIT, json=_text_turn(client))
    assert response.status_code == 202
    assert response.json()["state"] == "processing"
    assert response.json()["user_message_id"] == "test-message"
    assert response.json()["assistant_message_id"] == JOB
    admitted = commit.await_args.kwargs
    assert admitted["device_fingerprint_hash"] == "verified-origin"
    assert admitted["payload"]["encrypted_user_message"]["encrypted_content"] == "ciphertext"
    assert "content" not in admitted["payload"]["encrypted_user_message"]
    assert dispatch.await_args.kwargs["payload"]["preflight_id"] == JOB

    commit.return_value = None
    dispatch.reset_mock()
    assert client.post(ADMIT, json=_text_turn(client)).status_code == 503
    dispatch.assert_not_awaited()


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
def test_http_admission_returns_stable_job_after_running_turn_replay(api, monkeypatch):
    from backend.core.api.app.routes.handlers.websocket_handlers import message_received_handler

    client, _, transaction = api
    transaction.return_value = {"protocol_epoch": 1, "sends_paused": False}
    commit = AsyncMock(side_effect=[
        {"preflight_id": JOB, "state": "PREPARED"},
        {"preflight_id": JOB, "state": "RUNNING", "inference_task_id": JOB},
    ])
    dispatch = AsyncMock(return_value=JOB)
    monkeypatch.setattr(chat_turn_recovery, "prepare_chat_turn", commit)
    monkeypatch.setattr(message_received_handler, "handle_message_received", dispatch)

    body = _text_turn(client)
    first = client.post(ADMIT, json=body)
    body["privacy_receipt_id"] = client.post(PRIVACY).json()["receipt_id"]
    retried = client.post(ADMIT, json=body)

    assert first.status_code == retried.status_code == 202
    assert first.json() == retried.json()
    assert commit.await_args_list[0].kwargs["payload"] == commit.await_args_list[1].kwargs["payload"]
    dispatch.assert_awaited_once()


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted
def test_http_admission_rejects_team_fields_and_legacy_epoch_before_preflight(api, monkeypatch):
    client, _, transaction = api
    transaction.return_value = {"protocol_epoch": 0}
    commit = AsyncMock()
    monkeypatch.setattr(chat_turn_recovery, "prepare_chat_turn", commit)

    assert client.post(ADMIT, json={**_text_turn(client), "team_id": "other-scope"}).status_code == 422
    transaction.assert_not_awaited()
    assert client.post(ADMIT, json=_text_turn(client)).status_code == 503
    commit.assert_not_awaited()


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted
def test_http_admission_receipt_is_single_use_and_connection_bound(api, monkeypatch):
    client, auth, transaction = api
    transaction.return_value = {"protocol_epoch": 1}
    commit = AsyncMock(return_value=None)
    monkeypatch.setattr(chat_turn_recovery, "prepare_chat_turn", commit)
    body = _text_turn(client)

    auth["connection_hash"] = "other-connection"
    assert client.post(ADMIT, json=body).status_code == 409
    commit.assert_not_awaited()

    auth["connection_hash"] = "verified-origin"
    assert client.post(ADMIT, json=body).status_code == 503
    assert client.post(ADMIT, json=body).status_code == 409
    commit.assert_awaited_once()


# contract-test: supporting surface=gui.apple assertions=chats.persistence.client-encrypted
def test_http_admission_rechecks_generation_before_any_durable_write(api, monkeypatch):
    client, _, transaction = api
    body = _text_turn(client)
    monkeypatch.setattr(chat_turn_recovery, "read_personal_privacy_snapshot", AsyncMock(
        return_value={"privacy_generation": "changed", "unchanged": False},
    ))
    commit = AsyncMock()
    monkeypatch.setattr(chat_turn_recovery, "prepare_chat_turn", commit)
    assert client.post(ADMIT, json=body).status_code == 409
    commit.assert_not_awaited()
    transaction.assert_not_awaited()
