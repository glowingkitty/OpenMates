"""The WebSocket hands a local agent's encrypted message to the Rust data service and passes the reply on.

The checks of the message and the chat are tested where they live:
`backend/core/data_layer/tests/local_agent_messages.rs`.
"""

from types import SimpleNamespace

import httpx
import pytest

from backend.core.api.app.routes.handlers.websocket_handlers import call_message_completed_handler as handler
from backend.tests.test_call_message_completed_handler import CHAT, CIPHER_A, OWNER, OWNER_HASH, FakeCache, FakeManager

ROW = {"role": "assistant", "created_at": 1_700_000_000, "user_message_id": "local-agent-question-1",
       "encrypted_content": CIPHER_A, "encrypted_category": None, "encrypted_model_name": None,
       "encrypted_sender_name": None}
MESSAGE = {"chat_id": CHAT, "message_id": "local-agent-answer-1", "role": "assistant", "revision": 1,
           "encrypted_content": CIPHER_A, "user_message_id": "local-agent-question-1", "created_at": 1_700_000_000}


class Service:
    def __init__(self, status, body=None):
        self.status, self.body, self.sent = status, body, []

    async def post(self, path, json):
        self.sent.append((path, json))
        if self.status is None:
            raise httpx.ConnectError("offline")
        return SimpleNamespace(status_code=self.status, json=lambda: self.body)


async def relay(monkeypatch, service, enabled=True):
    monkeypatch.setattr(handler, "_local_agent_messages", lambda: service)
    config = {"feature_overrides": {"enabled": ["platform:local-agents"] if enabled else []}}
    manager = FakeManager()
    await handler.relay_local_agent_message(
        manager=manager, cache_service=FakeCache(),
        config_manager=SimpleNamespace(get_backend_config=lambda: config),
        user_id=OWNER, user_id_hash=OWNER_HASH, device_fingerprint_hash="device",
        payload={**MESSAGE, "request_id": "request-1", "_traceparent": "trace"},
    )
    return manager


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
async def test_a_stored_message_is_confirmed_and_reaches_the_other_devices(monkeypatch):
    service = Service(200, {"outcome": "created", "revision": 1, "messages_v": 4, "row": dict(ROW)})
    manager = await relay(monkeypatch, service)
    assert service.sent == [("/internal/v1/local-agent-messages/store", {"owner_hash": OWNER_HASH, "message": MESSAGE})]
    reply = manager.sent[-1]
    assert reply["type"] == "local_agent_message_confirmed"
    assert reply["payload"] == {"request_id": "request-1", "chat_id": CHAT, "message_id": "local-agent-answer-1",
                                "outcome": "created", "revision": 1, "messages_v": 4, **ROW}
    assert len(manager.broadcasts) == 1


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
async def test_a_repeated_message_is_confirmed_without_telling_the_other_devices(monkeypatch):
    manager = await relay(monkeypatch, Service(200, {"outcome": "replayed", "revision": 1, "messages_v": 4, "row": None}))
    assert manager.sent[-1]["payload"]["outcome"] == "replayed"
    assert manager.broadcasts == []


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.local-agents.regular-chat
@pytest.mark.parametrize(("service", "enabled", "code"), [
    (Service(409, {"error": {"code": "local_agent_chat_not_owned"}}), True, "local_agent_chat_not_owned"),
    (Service(500, {"error": {"code": "x"}}), True, "local_agent_message_storage_failed"),
    (Service(None), True, "local_agent_message_storage_failed"),
    (None, True, "local_agent_message_storage_failed"),
    (Service(200), False, "local_agents_disabled"),
])
async def test_a_refusal_or_failure_is_told_and_nothing_is_confirmed(monkeypatch, service, enabled, code):
    manager = await relay(monkeypatch, service, enabled)
    assert manager.sent[-1]["type"] == "local_agent_message_rejected"
    assert manager.sent[-1]["payload"]["code"] == code
    assert manager.broadcasts == []
    if not enabled:
        assert service.sent == []
