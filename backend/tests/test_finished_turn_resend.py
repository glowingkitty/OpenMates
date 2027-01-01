# backend/tests/test_finished_turn_resend.py
#
# A client resend of an already finished chat turn is acknowledged quietly:
# no error frame, no reprocessing, exactly one WARNING log line.

# contract-test-file: infrastructure

import asyncio
import logging
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.core.api.app.services.directus.team_methods import hash_id

sys.modules.setdefault("backend.core.api.app.services.cache", SimpleNamespace(CacheService=object))
sys.modules.setdefault("backend.core.api.app.services.directus.directus", SimpleNamespace(DirectusService=object))

from backend.core.api.app.routes.handlers.websocket_handlers import (  # noqa: E402
    chat_turn_preflight_handler,
    finished_turn_resend,
    message_received_handler,
)
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryProtocolError  # noqa: E402

FINISHED = {
    "finished": True, "state": "TERMINAL", "preflight_id": "pf-1", "turn_id": "turn-1",
    "inference_task_id": "task-1", "assistant_message_id": "assistant-1",
    "committed_messages_v": 4, "recovery_job": None,
}
FIXED_TEXT = "Resend of a finished turn acknowledged without processing"


class Manager:
    def __init__(self):
        self.messages = []

    def get_volatile_session_nonce(self, *_args):
        return "nonce"

    async def send_personal_message(self, message, *_args):
        self.messages.append(message)


class Socket:
    def __init__(self):
        self.sent = []
        self.scope = {}

    async def send_json(self, message):
        self.sent.append(message)


def _lookup(monkeypatch, response):
    calls = []

    class FakeService:
        def __init__(self, _directus):
            pass

        async def execute(self, operation, data):
            calls.append((operation, data))
            if isinstance(response, Exception):
                raise response
            return response

    monkeypatch.setattr(finished_turn_resend, "ChatRecoveryService", FakeService)
    return calls


def _run_send(monkeypatch, *, payload_extra, enqueue, lookup):
    cache = SimpleNamespace(
        set=AsyncMock(), get=AsyncMock(return_value=None),
        get_active_ai_task=AsyncMock(return_value=None), try_claim_active_ai_task=AsyncMock(),
    )
    directus = SimpleNamespace(chat=SimpleNamespace(
        get_chat_metadata=AsyncMock(return_value={
            "id": "chat-123", "hashed_user_id": hash_id("user-123"),
            "chat_visibility": None, "messages_v": 1,
        }),
        check_chat_ownership=AsyncMock(return_value=True),
    ))
    calls = _lookup(monkeypatch, lookup)
    monkeypatch.setattr(message_received_handler, "ChatRecoveryCutoverController",
                        lambda *_a: SimpleNamespace(get_epoch=AsyncMock(return_value=1)))
    monkeypatch.setattr(message_received_handler, "enqueue_chat_turn", enqueue)
    dispatch = AsyncMock()
    monkeypatch.setattr(message_received_handler, "dispatch_skill", dispatch, raising=False)
    manager, socket = Manager(), Socket()
    asyncio.run(asyncio.wait_for(message_received_handler.handle_message_received(
        websocket=socket, manager=manager, cache_service=cache, directus_service=directus,
        encryption_service=SimpleNamespace(), user_id="user-123", device_fingerprint_hash="device-123",
        payload={
            "chat_id": "chat-123", "protocol_version": 1,
            "message": {"message_id": "msg-123", "temp_id": "tmp-1", "role": "user",
                        "content": "hello", "created_at": 1_700_000_000},
            **payload_extra,
        },
    ), timeout=3))
    return manager, socket, cache, dispatch, calls


def _assert_quiet(manager, socket, cache, dispatch, calls, caplog, path):
    frames = socket.sent + manager.messages
    assert not [f for f in frames if f["type"] == "error"]
    assert calls[0][0] == "get_finished_turn"
    assert calls[0][1] == {"protocol_version": 1, "hashed_user_id": hash_id("user-123"),
                           "chat_id": "chat-123", "user_message_id": "msg-123"}
    confirmed = [f for f in frames if f["type"] == "chat_message_confirmed"]
    assert confirmed == [{"type": "chat_message_confirmed", "payload": {
        "chat_id": "chat-123", "message_id": "msg-123", "temp_id": "tmp-1",
        "turn_already_completed": True, "turn_id": "turn-1",
        "assistant_message_id": "assistant-1", "new_messages_v": 4}}]
    assert {"type": "ai_typing_ended", "payload": {
        "chat_id": "chat-123", "message_id": "assistant-1", "user_message_id": "msg-123"}} in frames
    cache.set.assert_not_awaited()
    cache.try_claim_active_ai_task.assert_not_awaited()
    dispatch.assert_not_awaited()
    records = [r for r in caplog.records if FIXED_TEXT in r.getMessage()]
    assert len(records) == 1 and records[0].levelno == logging.WARNING
    assert f"path={path}" in records[0].getMessage() and "turn_state=TERMINAL" in records[0].getMessage()


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
def test_missing_preflight_resend_of_finished_turn_is_acknowledged(monkeypatch, caplog):
    caplog.set_level(logging.WARNING)
    enqueue = AsyncMock()
    result = _run_send(monkeypatch, payload_extra={}, enqueue=enqueue, lookup=FINISHED)
    enqueue.assert_not_awaited()
    _assert_quiet(*result, caplog, "missing_preflight")


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.parametrize("code", ["preflight_not_found", "preflight_mismatch"])
def test_rejected_enqueue_resend_of_finished_turn_is_acknowledged(monkeypatch, caplog, code):
    caplog.set_level(logging.WARNING)
    enqueue = AsyncMock(side_effect=ChatRecoveryProtocolError(409, code))
    result = _run_send(monkeypatch, payload_extra={"preflight_id": "pf-1"}, enqueue=enqueue, lookup=FINISHED)
    _assert_quiet(*result, caplog, "enqueue_rejected")


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
def test_enqueue_returning_finished_preflight_is_acknowledged_without_processing(monkeypatch, caplog):
    caplog.set_level(logging.WARNING)
    enqueue = AsyncMock(return_value={"state": "CONSUMED", "preflight_id": "pf-1"})
    result = _run_send(monkeypatch, payload_extra={"preflight_id": "pf-1"}, enqueue=enqueue, lookup=FINISHED)
    _assert_quiet(*result, caplog, "enqueue_finished")


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.parametrize("lookup", [{"finished": False}, ChatRecoveryProtocolError(503, "unavailable")])
def test_finished_enqueue_is_acknowledged_even_when_lookup_finds_nothing(monkeypatch, caplog, lookup):
    caplog.set_level(logging.WARNING)
    enqueue = AsyncMock(return_value={
        "state": "TERMINAL", "preflight_id": "pf-1", "turn_id": "turn-1", "committed_messages_v": 4})
    manager, socket, cache, dispatch, _calls = _run_send(
        monkeypatch, payload_extra={"preflight_id": "pf-1"}, enqueue=enqueue, lookup=lookup)
    frames = socket.sent + manager.messages
    assert not [f for f in frames if f["type"] == "error"]
    assert [f["payload"] for f in frames if f["type"] == "chat_message_confirmed"] == [{
        "chat_id": "chat-123", "message_id": "msg-123", "temp_id": "tmp-1",
        "turn_already_completed": True, "turn_id": "turn-1", "new_messages_v": 4}]
    assert {"type": "ai_typing_ended", "payload": {
        "chat_id": "chat-123", "user_message_id": "msg-123"}} in frames
    cache.set.assert_not_awaited()
    cache.try_claim_active_ai_task.assert_not_awaited()
    dispatch.assert_not_awaited()
    records = [r for r in caplog.records if FIXED_TEXT in r.getMessage()]
    assert len(records) == 1 and "path=enqueue_finished" in records[0].getMessage()


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.parametrize("lookup", [
    {"finished": False}, ChatRecoveryProtocolError(503, "unavailable"),
])
def test_unfinished_turn_keeps_existing_error(monkeypatch, caplog, lookup):
    caplog.set_level(logging.WARNING)
    enqueue = AsyncMock(side_effect=ChatRecoveryProtocolError(409, "preflight_mismatch"))
    manager, socket, cache, dispatch, _calls = _run_send(
        monkeypatch, payload_extra={"preflight_id": "pf-1"}, enqueue=enqueue, lookup=lookup)
    assert [m["payload"]["code"] for m in manager.messages if m["type"] == "error"] == ["preflight_mismatch"]
    assert not [f for f in socket.sent + manager.messages if f["type"] == "chat_message_confirmed"]
    assert not [r for r in caplog.records if FIXED_TEXT in r.getMessage()]


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
def test_preflight_mismatch_for_finished_turn_returns_ack_not_error(monkeypatch, caplog):
    caplog.set_level(logging.WARNING)
    _lookup(monkeypatch, FINISHED)
    monkeypatch.setattr(chat_turn_preflight_handler, "find_finished_turn",
                        finished_turn_resend.find_finished_turn)
    manager = Manager()

    async def boom(*_a, **_k):
        raise ChatRecoveryProtocolError(409, "preflight_mismatch")

    monkeypatch.setattr(chat_turn_preflight_handler, "ChatRecoveryService",
                        lambda _d: SimpleNamespace(execute=boom))
    payload = {"chat_id": "chat-123", "message_id": "msg-123", "turn_id": "turn-1",
               "temp_id": "tmp-1", "protocol_version": 1}
    asyncio.run(chat_turn_preflight_handler.handle_chat_turn_preflight(
        manager=manager, directus_service=SimpleNamespace(
            chat=SimpleNamespace(get_chat_metadata=AsyncMock(return_value=None))), user_id="user-123",
        user_id_hash=hash_id("user-123"), device_fingerprint_hash="device-123", payload=payload,
    ))
    frames = manager.messages
    assert [f["type"] for f in frames] == [
        "chat_turn_preflight_ack", "chat_message_confirmed", "ai_typing_ended"]
    assert frames[1]["payload"] == {
        "chat_id": "chat-123", "message_id": "msg-123", "temp_id": "tmp-1",
        "turn_already_completed": True, "turn_id": "turn-1",
        "assistant_message_id": "assistant-1", "new_messages_v": 4}
    assert frames[2]["payload"] == {
        "chat_id": "chat-123", "message_id": "assistant-1", "user_message_id": "msg-123"}
    assert frames[0]["payload"] == {"preflight_id": "pf-1", "state": "TERMINAL",
                                    "committed_messages_v": 4, "turn_id": "turn-1"}
    assert len([r for r in caplog.records if FIXED_TEXT in r.getMessage()]) == 1


def _resend_after_reload(monkeypatch, *, turn=None, message=None, outbox="DISPATCHED", sent="cipher-1",
                         stored_for="user-123", code="preflight_mismatch", bind=None, jobs=()):
    """One preflight the stored turn refuses because the page has a new connection."""
    _lookup(monkeypatch, {"finished": False})
    monkeypatch.setattr(chat_turn_preflight_handler, "find_finished_turn",
                        finished_turn_resend.find_finished_turn)

    async def boom(*_a, **_k):
        raise ChatRecoveryProtocolError(409, code)

    monkeypatch.setattr(chat_turn_preflight_handler, "ChatRecoveryService",
                        lambda _d: SimpleNamespace(execute=boom))
    rows = {
        "chat_turn_preflights": [] if turn is None else [{"id": "pf-1", "outbox_id": "out-1", **turn}],
        "messages": [{"encrypted_content": "cipher-1", "queue_dispatch_status": None, **(message or {})}],
        "chat_inference_outbox": [{"state": outbox}],
        "chat_completion_recovery_jobs": list(jobs),
    }
    reads = []

    async def get_items(collection, params, admin_required=False):
        reads.append((collection, params["filter"]))
        owner = params["filter"]["hashed_user_id"]["_eq"]
        state = params["filter"].get("state", {})
        wanted = state.get("_in") or ([state["_eq"]] if "_eq" in state else None)
        found = [row for row in rows[collection] if wanted is None or row.get("state") in wanted]
        return found if owner == hash_id(stored_for) else []

    manager = Manager()
    asyncio.run(chat_turn_preflight_handler.handle_chat_turn_preflight(
        manager=manager, directus_service=SimpleNamespace(
            get_items=get_items,
            chat=SimpleNamespace(get_chat_metadata=AsyncMock(return_value=None))), user_id="user-123",
        user_id_hash=hash_id("user-123"), device_fingerprint_hash="device-after-reload",
        payload={"chat_id": "chat-123", "message_id": "msg-123", "turn_id": "turn-1", "temp_id": "tmp-1",
                 "protocol_version": 1, "encrypted_user_message": {"encrypted_content": sent}},
        atomic_before_ack=None if bind is None else (lambda admission: bind(admission, manager.messages)),
    ))
    return manager.messages, reads


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.parametrize("turn,message,outbox", [
    ({"state": "RUNNING"}, None, "DISPATCHED"),
    ({"state": "ENQUEUED"}, None, "PENDING"),
    ({"state": "ENQUEUED"}, {"queue_dispatch_status": "pending"}, "HELD"),
])
def test_resend_after_a_reload_is_confirmed_while_its_answer_is_written(monkeypatch, turn, message, outbox):
    frames, reads = _resend_after_reload(monkeypatch, turn=turn, message=message, outbox=outbox)
    assert [f["type"] for f in frames] == ["chat_turn_preflight_ack", "chat_message_confirmed"]
    assert frames[0]["payload"] == {"preflight_id": "pf-1", "state": turn["state"], "turn_id": "turn-1"}
    assert frames[1]["payload"] == {"chat_id": "chat-123", "message_id": "msg-123", "temp_id": "tmp-1"}
    assert all(filters["hashed_user_id"] == {"_eq": hash_id("user-123")} for _name, filters in reads)


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.parametrize("change", [
    {"turn": None},
    {"turn": {"state": "RUNNING"}, "sent": "another question"},
    {"turn": {"state": "RUNNING"}, "sent": ""},
    {"turn": {"state": "RUNNING"}, "stored_for": "another-person"},
    {"turn": {"state": "ENQUEUED"}, "outbox": "HELD"},
    {"turn": {"state": "ENQUEUED"}, "message": {"queue_dispatch_status": ""}, "outbox": "HELD"},
])
def test_a_changed_foreign_or_undispatched_question_stays_refused(monkeypatch, change):
    frames, _reads = _resend_after_reload(monkeypatch, **change)
    assert [f["type"] for f in frames] == ["error"]
    assert frames[0]["payload"]["code"] == "preflight_mismatch"


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent,chats.send.immediate-admission
def test_a_confirmed_repeat_binds_its_context_to_the_new_connection_first(monkeypatch):
    bound = []

    async def bind(admission, sent_so_far):
        bound.append((admission, list(sent_so_far)))

    frames, _reads = _resend_after_reload(
        monkeypatch, turn={"state": "RUNNING", "committed_messages_v": 3}, bind=bind)
    assert bound == [({"preflight_id": "pf-1", "state": "RUNNING", "committed_messages_v": 3}, [])]
    assert [f["type"] for f in frames] == ["chat_turn_preflight_ack", "chat_message_confirmed"]
    assert frames[1]["payload"]["new_messages_v"] == 3


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent,chats.send.immediate-admission
def test_only_a_confirmed_repeat_binds_and_a_failed_binding_is_said(monkeypatch):
    bound = []

    async def bind(admission, _sent):
        bound.append(admission)
        raise ChatRecoveryProtocolError(503, "durable_preflight_failed")

    frames, _reads = _resend_after_reload(monkeypatch, turn={"state": "RUNNING"}, sent="another question", bind=bind)
    assert bound == [] and [f["payload"]["code"] for f in frames] == ["preflight_mismatch"]
    frames, _reads = _resend_after_reload(monkeypatch, turn={"state": "RUNNING"}, bind=bind)
    assert len(bound) == 1 and [f["payload"]["code"] for f in frames] == ["durable_preflight_failed"]


# contract-test: supporting surface=rest_api assertions=chats.send.immediate-admission
@pytest.mark.parametrize("code,named", [("chat_not_found", True), ("version_conflict", False)])
def test_a_question_into_a_missing_chat_is_named(monkeypatch, code, named):
    frames, _reads = _resend_after_reload(monkeypatch, code=code)
    payload = frames[-1]["payload"]
    assert payload["code"] == code
    assert (payload.get("chat_id"), payload.get("message_id")) == (("chat-123", "msg-123") if named else (None, None))


# contract-test: supporting surface=rest_api assertions=chats.completion.recovery-takeover
def test_a_question_whose_worker_gave_up_is_named_so_it_can_be_asked_anew(monkeypatch):
    bound = []

    async def bind(admission, _sent):
        bound.append(admission)

    frames, reads = _resend_after_reload(monkeypatch, turn={"state": "FAILED"}, outbox="FAILED", bind=bind)
    assert bound == [] and [f["type"] for f in frames] == ["error"]
    payload = frames[0]["payload"]
    assert payload["code"] == "preflight_mismatch" and payload["turn_ended_without_answer"] is True
    assert (payload["chat_id"], payload["message_id"]) == ("chat-123", "msg-123")
    assert all(filters["hashed_user_id"] == {"_eq": hash_id("user-123")} for _name, filters in reads)


# contract-test: supporting surface=rest_api assertions=chats.completion.recovery-takeover
@pytest.mark.parametrize("change", [
    {"turn": {"state": "FAILED"}, "jobs": [{"id": "job-1"}]},
    {"turn": {"state": "FAILED"}, "stored_for": "another-person"},
    {"turn": {"state": "RUNNING"}, "sent": "another question"},
    {"turn": {"state": "FAILED"}, "code": "version_conflict"},
])
def test_a_turn_that_may_still_have_an_answer_is_not_called_ended(monkeypatch, change):
    frames, _reads = _resend_after_reload(monkeypatch, **change)
    assert [f["type"] for f in frames] == ["error"]
    assert "turn_ended_without_answer" not in frames[0]["payload"]
    assert "message_id" not in frames[0]["payload"]
