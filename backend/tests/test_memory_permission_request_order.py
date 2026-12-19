# contract-test-file: infrastructure
"""The pending continuation context is stored before the request reaches a client.

With Auto include the browser confirms a memory request within milliseconds; the
confirmation handler then looks up the pending context. Publishing first let the
answer arrive before the context existed ("No pending app settings/memories
request found"), and the turn stayed on "Thinking" forever.
"""
import asyncio
import importlib
import sys
from types import ModuleType, SimpleNamespace

import pytest


@pytest.fixture
def modules(monkeypatch):
    stubs = {
        "backend.core.api.app.services.cache": SimpleNamespace(CacheService=object),
        "backend.core.api.app.routes.connection_manager": SimpleNamespace(ConnectionManager=object),
    }
    for name, attrs in stubs.items():
        if name not in sys.modules:
            module = ModuleType(name)
            for key, value in vars(attrs).items():
                setattr(module, key, value)
            monkeypatch.setitem(sys.modules, name, module)
    request_utils = importlib.import_module("backend.core.api.app.utils.app_settings_memories_request")
    permission = importlib.import_module("backend.apps.ai.processing.memory_permission_request")
    return request_utils, permission


class _Redis:
    def __init__(self, events):
        self.events = events

    async def publish(self, channel, message):
        self.events.append("published")


class _Cache:
    def __init__(self, events):
        self.events = events
        self._redis = _Redis(events)

    @property
    def client(self):
        async def _client():
            return self._redis
        return _client()

    async def store_pending_app_settings_memories_request(self, chat_id, context, ttl):
        self.events.append("stored")


def test_pending_context_is_stored_before_the_request_is_published(modules, monkeypatch):
    _request_utils, permission = modules
    events: list[str] = []

    async def no_call_prompt(**_kwargs):
        events.append("call_prompt")

    speech = ModuleType("backend.apps.ai.assistant_speech.call_permission_prompt")
    speech.build_call_permission_prompt = lambda **_kwargs: {}
    speech.publish_call_permission_prompt = no_call_prompt
    monkeypatch.setitem(sys.modules, speech.__name__, speech)
    monkeypatch.setattr(permission, "build_pending_app_settings_memories_context", lambda **_kwargs: {})
    monkeypatch.setattr(permission, "request_memory_catalog", lambda _request: [])

    request_data = SimpleNamespace(chat_id="chat-1", user_id="user-1", message_id="msg-1", mate_id=None)
    request_id = asyncio.run(permission.issue_memory_permission_request(
        request_data=request_data,
        missing_keys=["code:preferred_technologies"],
        task_id="task-1",
        cache_service=_Cache(events),
        encryption_service=None,
        user_vault_key_id=None,
        log_prefix="[test]",
    ))

    assert request_id
    assert events == ["stored", "published", "call_prompt"]
