"""A saved Personal turn is admitted in one durable transaction with the same checks as before.

The preflight runs ``admit_saved_personal`` (prepare + held outbox) for an
ordinary saved Personal turn, falls back to the established cutover/prepare
path for everything else, and the receive path reuses the admitted enqueue
only for the exact turn whose request carries the admitted commitment.
"""

import asyncio
import json
import sys
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from starlette.websockets import WebSocketDisconnect

from backend.core.api.app.routes.handlers.websocket_handlers import chat_turn_admit_handler as admit_handler
from backend.core.api.app.routes.handlers.websocket_handlers import chat_turn_preflight_handler as preflight
from backend.core.api.app.routes.handlers.websocket_handlers.saved_personal_admission import (
    saved_personal_admission_eligible,
    saved_personal_admission_exclusions,
    saved_personal_enqueue_result,
)
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError

CHAT = "11111111-1111-4111-8111-111111111111"
TURN = "22222222-2222-4222-8222-222222222222"
PREFLIGHT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
ENQUEUED = {"preflight_id": PREFLIGHT, "state": "ENQUEUED", "committed_messages_v": 4,
            "inference_task_id": "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "newly_enqueued": True}


class Manager:
    async def send_personal_message(self, *_args) -> None:
        raise AssertionError("no error frame expected")


class Socket:
    def __init__(self) -> None:
        self.messages: list[dict] = []
        # The established prepare nulls live Project focus only when the app has a cache service.
        self.app = SimpleNamespace(state=SimpleNamespace(cache_service=object()))

    async def send_json(self, message: dict) -> None:
        self.messages.append(message)


def _payload(**overrides) -> dict:
    payload = {
        "protocol_version": 1, "chat_id": CHAT, "turn_id": TURN, "message_id": "message-4",
        "chat_key_version": 1, "encrypted_chat_key": "wrapped-key",
        "recovery_public_key": "2EFIcBAPeLs5wvSL0p3_4KF4klj--DspH4b6f7MRwSc", "expected_messages_v": 3,
        "encrypted_user_message": {"client_message_id": "message-4", "chat_id": CHAT,
                                   "encrypted_content": "ciphertext", "role": "user",
                                   "created_at": 100, "updated_at": 100},
        "inference_request": {"chat_id": CHAT, "turn_id": TURN, "model": "best",
                              "message": {"message_id": "message-4", "role": "user",
                                          "content": "private plaintext edit"}},
    }
    payload.update(overrides)
    return payload


def _recovery(responses: dict):
    calls: list[tuple[str, dict]] = []

    class Recovery:
        def __init__(self, _directus) -> None:
            pass

        async def execute(self, operation: str, data: dict) -> dict:
            calls.append((operation, data))
            answer = responses[operation]
            if isinstance(answer, Exception):
                raise answer
            return dict(answer)

    return Recovery, calls


async def _admit(monkeypatch, payload, responses, **kwargs):
    monkeypatch.setenv("CHAT_RECOVERY_COMMITMENT_KEY", "commitment-secret")
    recovery, calls = _recovery(responses)
    monkeypatch.setattr(preflight, "ChatRecoveryService", recovery)
    socket = Socket()
    chat_read = AsyncMock(return_value={"id": CHAT, "hashed_user_id": "owner-hash"})
    result = await preflight.handle_chat_turn_preflight(
        websocket=socket, manager=Manager(),
        directus_service=SimpleNamespace(chat=SimpleNamespace(get_chat_metadata=chat_read)),
        user_id="user-1", user_id_hash="owner-hash", device_fingerprint_hash="device-hash",
        payload=payload, allow_atomic_first_personal=True, **kwargs,
    )
    return result, calls, socket


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline,chats.persistence.client-encrypted
@pytest.mark.asyncio
async def test_saved_personal_turn_is_admitted_and_enqueued_in_one_recovery_call(monkeypatch):
    payload = _payload()
    result, calls, socket = await _admit(monkeypatch, payload, {"admit_saved_personal": ENQUEUED})
    assert [operation for operation, _ in calls] == ["admit_saved_personal"]
    data = calls[0][1]
    # Same commitment the established prepare derives, with live Project focus nulled.
    request = dict(payload["inference_request"], client_capabilities=preflight.server_client_capabilities(
        Manager(), "user-1", "device-hash"), current_project=None, active_project_focus=None)
    assert data["inference_commitment"] == preflight.build_inference_commitment(request)
    assert data["encrypted_user_message"]["hashed_user_id"] == "owner-hash"
    assert "encrypted_chat_metadata" not in data and "queued_after_task_id" not in data
    assert "private plaintext edit" not in json.dumps(data)
    ack = socket.messages[-1]
    assert ack["type"] == "chat_turn_preflight_ack" and ack["payload"]["state"] == "ENQUEUED"
    assert "admission_commitment" not in ack["payload"]
    assert result["admission_commitment"] == data["inference_commitment"]


# contract-test: supporting surface=rest_api assertions=chats.send.immediate-admission,chats.message.identity-idempotent
@pytest.mark.asyncio
@pytest.mark.parametrize("failure", [
    RuntimeError("Unexpected ASGI message 'websocket.send', after sending 'websocket.close' or response already completed."),
    WebSocketDisconnect(1001),
])
async def test_a_stored_turn_goes_on_when_the_page_is_gone_before_its_receipt(monkeypatch, failure):
    monkeypatch.setattr(Socket, "send_json", AsyncMock(side_effect=failure))
    result, calls, _socket = await _admit(monkeypatch, _payload(), {"admit_saved_personal": ENQUEUED})
    assert [operation for operation, _ in calls] == ["admit_saved_personal"]
    assert result["state"] == "ENQUEUED" and result["turn_id"] == TURN


# contract-test: supporting surface=rest_api assertions=chats.send.immediate-admission
@pytest.mark.asyncio
async def test_another_failure_of_the_receipt_is_not_taken_for_a_closed_page(monkeypatch):
    monkeypatch.setattr(Socket, "send_json", AsyncMock(side_effect=RuntimeError("something else")))
    with pytest.raises(RuntimeError, match="something else"):
        await _admit(monkeypatch, _payload(), {"admit_saved_personal": ENQUEUED})


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
@pytest.mark.parametrize("answer", [{"atomic_fallback": True},
                                    ChatRecoveryProtocolError(400, "unsupported_operation")])
async def test_unadmitted_saved_turn_takes_the_established_cutover_and_prepare(monkeypatch, answer):
    result, calls, socket = await _admit(monkeypatch, _payload(), {
        "admit_saved_personal": answer,
        "get_cutover_state": {"protocol_epoch": 1, "sends_paused": False, "legacy_in_flight": 0},
        "prepare_preflight": {"preflight_id": PREFLIGHT, "state": "PREPARED", "committed_messages_v": 4},
    })
    assert [operation for operation, _ in calls] == [
        "admit_saved_personal", "get_cutover_state", "prepare_preflight"]
    assert result["state"] == "PREPARED" and "admission_commitment" not in result
    assert calls[0][1]["inference_commitment"] == calls[2][1]["inference_commitment"]


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_a_refused_atomic_admission_is_not_retried_on_another_path(monkeypatch):
    result, calls, socket = await _admit(monkeypatch, _payload(), {
        "admit_saved_personal": ChatRecoveryProtocolError(404, "chat_not_found")})
    assert result is None
    assert [operation for operation, _ in calls] == ["admit_saved_personal"]
    assert socket.messages[-1]["type"] == "error"
    assert socket.messages[-1]["payload"]["code"] == "chat_not_found"


def _variant(name: str) -> tuple[dict, dict]:
    payload = _payload()
    request = payload["inference_request"]
    if name == "first_message":
        payload["expected_messages_v"] = 0
    elif name == "metadata":
        payload["encrypted_chat_metadata"] = {"encrypted_title": "ciphertext"}
    elif name == "team":
        payload["team_id"] = "team-1"
    elif name == "embeds":
        payload["encrypted_embeds"] = [{"embed_id": "e"}]
    elif name == "fork":
        request["is_fork"] = True
    elif name == "queued":
        request["queue_mode"] = "after_current"
    elif name == "explicit_project":
        request["explicit_project_activation"] = {"project_id": "p"}
    elif name == "incognito":
        request["is_incognito"] = True
    elif name == "assistant":
        request["message"]["role"] = "assistant"
    return payload, request


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.parametrize("name", ["first_message", "metadata", "team", "embeds", "fork", "queued",
                                  "explicit_project", "incognito", "assistant"])
def test_only_an_ordinary_saved_personal_turn_is_eligible(name):
    payload, request = _payload(), _payload()["inference_request"]
    assert saved_personal_admission_eligible(payload, request, queued_after_task_id=None)
    # A saved chat's client history is part of the committed request, not a reason to fall back.
    request["message_history"] = [{"role": "user", "content": "earlier"}]
    assert saved_personal_admission_eligible(payload, request, queued_after_task_id=None)
    assert not saved_personal_admission_eligible(payload, request, queued_after_task_id="task-1")
    payload, request = _variant(name)
    assert not saved_personal_admission_eligible(payload, request, queued_after_task_id=None)
    # The logged reasons name fields only, never message content.
    reasons = saved_personal_admission_exclusions(payload, request, queued_after_task_id=None)
    assert reasons and "private plaintext edit" not in ",".join(reasons)


def _hint(commitment: str = "c" * 64) -> dict:
    return {"chat_id": CHAT, "turn_id": TURN, "message_id": "message-4", "preflight_id": PREFLIGHT,
            "commitment": commitment, "enqueue_result": ENQUEUED}


def _dispatch_payload(**overrides) -> dict:
    return {"chat_id": CHAT, "turn_id": TURN, "preflight_id": PREFLIGHT, **overrides}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_receive_path_reuses_the_admitted_enqueue_only_for_the_same_turn_and_commitment():
    message = {"message_id": "message-4"}
    common = dict(chat_id=CHAT, is_team_chat=False, is_incognito=False)
    assert saved_personal_enqueue_result(_hint(), _dispatch_payload(), message,
                                         commitment="c" * 64, **common) is ENQUEUED
    # A request that differs from the admitted one is refused, as enqueue_inference refuses it.
    with pytest.raises(ChatRecoveryProtocolError) as mismatch:
        saved_personal_enqueue_result(_hint(), _dispatch_payload(), message, commitment="d" * 64, **common)
    assert mismatch.value.code == "preflight_mismatch"
    # Anything that is not exactly the admitted turn enqueues as before.
    for payload, msg, kwargs in [
        (_dispatch_payload(turn_id="33333333-3333-4333-8333-333333333333"), message, common),
        (_dispatch_payload(preflight_id="cccccccc-cccc-4ccc-8ccc-cccccccccccc"), message, common),
        (_dispatch_payload(), {"message_id": "message-5"}, common),
        (_dispatch_payload(encrypted_embeds=[{"embed_id": "e"}]), message, common),
        (_dispatch_payload(), message, dict(common, is_team_chat=True)),
        (_dispatch_payload(), message, dict(common, is_incognito=True)),
    ]:
        assert saved_personal_enqueue_result(_hint(), payload, msg, commitment="c" * 64, **kwargs) is None
    assert saved_personal_enqueue_result(None, _dispatch_payload(), message,
                                         commitment="c" * 64, **common) is None
    prepared = dict(_hint(), enqueue_result={"preflight_id": PREFLIGHT, "state": "PREPARED"})
    assert saved_personal_enqueue_result(prepared, _dispatch_payload(), message,
                                         commitment="c" * 64, **common) is None


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_admit_handler_passes_the_atomic_admission_and_still_prewarms_the_edit(monkeypatch):
    dispatch = AsyncMock()
    module = ModuleType("backend.core.api.app.routes.handlers.websocket_handlers.message_received_handler")
    module.handle_message_received = dispatch
    monkeypatch.setitem(sys.modules, module.__name__, module)
    acknowledgement = dict(ENQUEUED, admission_commitment="c" * 64)
    monkeypatch.setattr(admit_handler, "handle_chat_turn_preflight", AsyncMock(return_value=acknowledgement))
    from backend.core.api.app.services import project_sandbox_service
    prewarm = AsyncMock()
    monkeypatch.setattr(project_sandbox_service, "prewarm_admitted_project_edit", prewarm)
    payload = _payload()
    payload["inference_request"]["message"]["chat_has_title"] = True
    payload["inference_request"]["client_context_pending"] = True
    payload["inference_request"]["client_context_request_id"] = "44444444-4444-4444-8444-444444444444"
    import backend.core.api.app.services.client_context_continuation as continuation
    monkeypatch.setattr(continuation, "register_client_context", AsyncMock(return_value="binding-ref"))
    await admit_handler.handle_chat_turn_admit(
        websocket=SimpleNamespace(send_json=AsyncMock(), app=SimpleNamespace(state=SimpleNamespace())),
        manager=object(), cache_service=SimpleNamespace(get_active_ai_task=AsyncMock(return_value=None)),
        directus_service=object(), encryption_service=object(), user_id="owner", user_id_hash="owner-hash",
        device_fingerprint_hash="device", payload=payload,
    )
    hint = dispatch.await_args.kwargs["saved_personal_admission"]
    assert hint == {"chat_id": CHAT, "turn_id": TURN, "message_id": "message-4", "preflight_id": PREFLIGHT,
                    "commitment": "c" * 64, "enqueue_result": acknowledgement}
    assert "saved_personal_admission" not in dispatch.await_args.kwargs["payload"]
    for _ in range(3):
        await asyncio.sleep(0)
    prewarm.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_the_recovery_client_accepts_the_saved_personal_operation():
    from backend.core.api.app.services.chat_recovery_service import RECOVERY_OPERATIONS

    assert "admit_saved_personal" in RECOVERY_OPERATIONS
