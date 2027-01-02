# contract-test-file: infrastructure
# backend/tests/test_mock_replay.py
#
# Unit tests for E2E mock replay timing helpers.
#
# Mock replay publishes Redis events through the same channels as real AI
# streaming. These tests keep the default timing contract explicit so replay
# fixtures do not race ahead of the browser's active-chat subscription setup.

import asyncio
import json
import time

import pytest

try:
    from backend.apps.ai.testing.mock_replay import (
        DEFAULT_INITIAL_CHUNK_DELAY_MS,
        _build_mock_pending_focus_activation_context,
        _publish_mock_focus_pending,
        get_fixture_initial_delay_seconds,
        replay_fixture,
    )
    from backend.apps.ai.testing import mock_replay
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.core.api.app.schemas.chat import AIHistoryMessage
    from backend.shared.python_utils.chat_completion_recovery import derive_recovery_keypair
except ImportError as _exc:
    pytestmark = pytest.mark.skip(reason=f"Backend dependencies not installed: {_exc}")


class _StubCacheService:
    def __init__(self) -> None:
        self.events = []
        self.values = {}

    async def get(self, key: str):
        return self.values.get(key)

    async def set(self, key: str, value, ttl: int | None = None) -> bool:
        self.values[key] = value
        return True

    async def publish_event(self, channel: str, payload: dict) -> None:
        self.events.append((channel, payload))

    async def get_chat_list_item_data(self, _user_id: str, _chat_id: str, refresh_ttl: bool = True):
        return None

    async def update_chat_read_status(self, *, user_id: str, chat_id: str, unread_count: int) -> bool:
        return True


class _StubDirectusChat:
    def __init__(self) -> None:
        self.unread_count = 0

    async def get_chat_metadata(self, _chat_id: str) -> dict:
        return {"unread_count": self.unread_count}

    async def update_chat_read_status(self, *, chat_id: str, unread_count: int) -> bool:
        self.unread_count = unread_count
        return True


class _StubDirectusResponse:
    status_code = 200

    def __init__(self, data: dict) -> None:
        self._data = data

    def json(self) -> dict:
        return self._data


class _StubDirectusService:
    base_url = "http://directus.test"

    def __init__(self) -> None:
        self.requests = []
        self.chat = _StubDirectusChat()

    async def _make_api_request(self, method: str, url: str, **kwargs) -> _StubDirectusResponse:
        request_json = kwargs["json"]
        self.requests.append({"method": method, "url": url, **request_json})
        return _StubDirectusResponse({"data": {"job_id": request_json["data"]["job_id"]}})


def test_fixture_initial_delay_defaults_to_readiness_delay() -> None:
    assert get_fixture_initial_delay_seconds({}) == DEFAULT_INITIAL_CHUNK_DELAY_MS / 1000.0
    assert DEFAULT_INITIAL_CHUNK_DELAY_MS >= 1000


def test_fixture_initial_delay_can_be_overridden_to_zero() -> None:
    assert get_fixture_initial_delay_seconds({"initial_delay_ms": 0}) == 0.0


def test_fixture_initial_delay_uses_fixture_value() -> None:
    assert get_fixture_initial_delay_seconds({"initial_delay_ms": 750}) == 0.75


def test_mock_focus_activation_context_uses_deferred_production_contract() -> None:
    request_data = AskSkillRequest(
        chat_id="22222222-2222-4222-8222-222222222222",
        message_id="55555555-5555-4555-8555-555555555555",
        user_id="11111111-1111-4111-8111-111111111111",
        user_id_hash="owner-hash",
        message_history=[AIHistoryMessage(role="user", content="career help", created_at=1)],
        legacy_cutover_task_id="legacy-root-identity",
    )

    context = _build_mock_pending_focus_activation_context(
        request_data,
        focus_id="jobs-career_insights",
        embed_id="33333333-3333-4333-8333-333333333333",
        task_id="66666666-6666-4666-8666-666666666666",
    )

    assert context["focus_id"] == "jobs-career_insights"
    assert context["chat_id"] == request_data.chat_id
    assert context["message_id"] == request_data.message_id
    assert context["embed_id"] == "33333333-3333-4333-8333-333333333333"
    # Like main_processor's pending context: a legacy-admitted turn's focus
    # continuation inherits the root admission, or the worker refuses it.
    assert context["legacy_cutover_task_id"] == "legacy-root-identity"
    assert context["focus_authority_task_id"] == "66666666-6666-4666-8666-666666666666"


def test_mock_focus_activation_announces_the_countdown_like_production() -> None:
    published: list[tuple[str, dict]] = []

    class _Redis:
        async def publish(self, channel: str, message: str) -> None:
            published.append((channel, json.loads(message)))

    class _Cache:
        @property
        async def client(self) -> _Redis:
            return _Redis()

    request_data = AskSkillRequest(
        chat_id="22222222-2222-4222-8222-222222222222",
        message_id="55555555-5555-4555-8555-555555555555",
        user_id="11111111-1111-4111-8111-111111111111",
        user_id_hash="owner-hash",
        message_history=[AIHistoryMessage(role="user", content="career help", created_at=1)],
    )
    before = time.time()
    asyncio.run(
        _publish_mock_focus_pending(
            _Cache(), request_data, focus_id="jobs-career_insights", embed_id="embed-1", countdown=5
        )
    )

    [(channel, event)] = published
    assert channel == f"user_cache_events:{request_data.user_id}"
    assert event["event_type"] == "focus_mode_pending"
    expires_at = event["payload"].pop("expires_at")
    # One second before the server's own start, so a last-moment rejection still counts.
    assert before + 4 <= expires_at <= time.time() + 4
    assert event["payload"] == {
        "chat_id": request_data.chat_id,
        "focus_id": "jobs-career_insights",
        "embed_id": "embed-1",
    }


def test_mock_focus_activation_parent_defers_recovery_seal(monkeypatch) -> None:
    task_id = "66666666-6666-4666-8666-666666666666"
    chat_id = "22222222-2222-4222-8222-222222222222"
    _, public_key = derive_recovery_keypair(
        "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        chat_id,
        7,
    )
    fixture = {
        "response": '```json\n{"type":"focus_mode_activation","embed_id":"33333333-3333-4333-8333-333333333333"}\n```',
        "initial_delay_ms": 0,
        "preprocessing": {"category": "general_knowledge"},
    }
    request_data = AskSkillRequest(
        chat_id=chat_id,
        message_id="55555555-5555-4555-8555-555555555555",
        user_id="11111111-1111-4111-8111-111111111111",
        user_id_hash="owner-hash",
        message_history=[AIHistoryMessage(role="user", content="research this", created_at=1)],
        recovery_task_id=task_id,
        recovery_preflight_id="77777777-7777-4777-8777-777777777777",
        recovery_turn_id="88888888-8888-4888-8888-888888888888",
        recovery_public_key=public_key,
        chat_key_version=7,
    )
    cache_service = _StubCacheService()
    directus_service = _StubDirectusService()

    async def keep_fixture_response(response: str, *_args, **_kwargs) -> str:
        return response

    monkeypatch.setattr(mock_replay, "load_fixture", lambda _fixture_id: fixture)
    monkeypatch.setattr(mock_replay, "_recreate_fixture_embeds", keep_fixture_response)
    monkeypatch.setenv("INTERNAL_API_SHARED_TOKEN", "test-token")

    result = asyncio.run(
        replay_fixture(
            fixture_id="focus_activation",
            task_id=task_id,
            request_data=request_data,
            cache_service=cache_service,
            directus_service=directus_service,
        )
    )

    # The activation is kept so the continuation's sealed row leads with it,
    # and the worker keeps the turn's authority for that continuation.
    assert fixture["response"] in cache_service.values.values()
    assert result["main_processor_debug_metadata"]["awaiting_focus_mode_continuation"] is True
    final_chunks = [
        payload
        for _channel, payload in cache_service.events
        if payload.get("type") == "ai_message_chunk" and payload.get("is_final_chunk")
    ]
    assert len(final_chunks) == 1
    assert final_chunks[0]["recovery_turn_id"] == request_data.recovery_turn_id
    assert final_chunks[0]["recovery_provisional"] is False
    assert "recovery_job_id" not in final_chunks[0]
    assert "recovery_protocol_version" not in final_chunks[0]
    assert directus_service.requests == []


def test_travel_train_web_fixture_has_renderable_connection_results() -> None:
    fixture = mock_replay.load_fixture("travel_train_web")
    embed = fixture["embeds"]["11111111-1111-4111-8111-111111111111"]
    results = embed["results"]

    assert embed["type"] == "app_skill_use"
    assert embed["app_id"] == "travel"
    assert embed["skill_id"] == "search_connections"
    assert len(results) >= 1
    assert results[0]["transport_method"] == "train"
    assert results[0]["total_price"]
    assert results[0]["booking_url"]
    assert results[0]["booking_provider"] == "Example Rail"
    assert results[0]["legs"][0]["segments"][0]["departure_station"]


@pytest.mark.parametrize(
    ("recovery_fields", "expected_inference_task_id"),
    [
        (
            {"recovery_task_id": "66666666-6666-4666-8666-666666666666"},
            "66666666-6666-4666-8666-666666666666",
        ),
        (
            {
                "recovery_inference_task_id": "88888888-8888-4888-8888-888888888888",
                "is_focus_mode_continuation": True,
            },
            "88888888-8888-4888-8888-888888888888",
        ),
    ],
)
def test_replay_fixture_recovery_final_chunk_includes_sealed_job_metadata(
    monkeypatch,
    recovery_fields: dict,
    expected_inference_task_id: str,
) -> None:
    chat_id = "22222222-2222-4222-8222-222222222222"
    task_id = "66666666-6666-4666-8666-666666666666"
    _, public_key = derive_recovery_keypair(
        "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",
        chat_id,
        7,
    )
    fixture = {
        "response": "Recovered hello",
        "initial_delay_ms": 0,
        "preprocessing": {
            "category": "general_knowledge",
            "selected_model_name": "Mock model",
        },
        "usage": {"model_name": "Mock model", "total_credits": 1},
    }
    request_data = AskSkillRequest(
        chat_id=chat_id,
        message_id="55555555-5555-4555-8555-555555555555",
        user_id="11111111-1111-4111-8111-111111111111",
        user_id_hash="owner-hash",
        message_history=[
            AIHistoryMessage(role="user", content="hello", created_at=1),
        ],
        recovery_preflight_id="77777777-7777-4777-8777-777777777777",
        recovery_turn_id="33333333-3333-4333-8333-333333333333",
        recovery_public_key=public_key,
        chat_key_version=7,
        **recovery_fields,
    )
    cache_service = _StubCacheService()
    directus_service = _StubDirectusService()

    monkeypatch.setenv("INTERNAL_API_SHARED_TOKEN", "test-token")
    monkeypatch.setattr(mock_replay, "load_fixture", lambda _fixture_id: fixture)

    asyncio.run(
        replay_fixture(
            fixture_id="connection_resilience",
            task_id=task_id,
            request_data=request_data,
            cache_service=cache_service,
            directus_service=directus_service,
            encryption_service=object(),
            user_vault_key_id="vault-key",
        )
    )

    final_chunks = [
        payload
        for _channel, payload in cache_service.events
        if payload.get("type") == "ai_message_chunk" and payload.get("is_final_chunk")
    ]
    assert len(final_chunks) == 1
    assert directus_service.requests[0]["operation"] == "create_sealed_job"
    assert directus_service.requests[0]["data"]["inference_task_id"] == expected_inference_task_id
    assert "Recovered hello" not in str(directus_service.requests[0]["data"])

    final_chunk = final_chunks[0]
    assert final_chunk["recovery_provisional"] is False
    assert final_chunk["recovery_turn_id"] == "33333333-3333-4333-8333-333333333333"
    # A focus continuation is stamped one second after its activation row, so
    # the two rows of one turn never share a created_at second (TASK-5052).
    assert final_chunk["created_at"] == (3 if recovery_fields.get("is_focus_mode_continuation") else 2)
    assert all(payload["created_at"] == final_chunk["created_at"] for _channel, payload
               in cache_service.events if payload.get("type") == "ai_message_chunk")
    assert final_chunk["chat_key_version"] == 7
    assert final_chunk["recovery_protocol_version"] == 1
    assert final_chunk["recovery_job_id"] == directus_service.requests[0]["data"]["job_id"]

    # Fixture replay keeps the finished reply unread, like the stream consumer.
    unread_events = [(channel, payload) for channel, payload in cache_service.events
                     if payload.get("type") == "chat_unread_count_updated"]
    assert unread_events == [("ai_message_persisted::owner-hash", {
        "type": "chat_unread_count_updated",
        "user_id_uuid": "11111111-1111-4111-8111-111111111111",
        "chat_id": chat_id,
        "unread_count": 1,
        "message_id": final_chunk["message_id"],
    })]
    assert directus_service.chat.unread_count == 1


def test_replay_fixture_publishes_fixture_postprocessing_metadata(monkeypatch) -> None:
    fixture = {
        "response": "Berlin weather response",
        "initial_delay_ms": 0,
        "preprocessing": {
            "category": "general_knowledge",
            "title": "Search for Berlin weather",
            "icon_names": ["globe", "sun"],
            "chat_summary": "User requested Berlin weather information.",
            "chat_tags": ["weather", "Berlin"],
        },
    }
    request_data = AskSkillRequest(
        chat_id="22222222-2222-4222-8222-222222222222",
        message_id="55555555-5555-4555-8555-555555555555",
        user_id="11111111-1111-4111-8111-111111111111",
        user_id_hash="owner-hash",
        message_history=[AIHistoryMessage(role="user", content="hello", created_at=1)],
    )
    cache_service = _StubCacheService()

    monkeypatch.setattr(mock_replay, "load_fixture", lambda _fixture_id: fixture)

    asyncio.run(
        replay_fixture(
            fixture_id="share_embed_flow",
            task_id="66666666-6666-4666-8666-666666666666",
            request_data=request_data,
            cache_service=cache_service,
        )
    )

    postprocessing_events = [
        payload
        for channel, payload in cache_service.events
        if channel == "ai_typing_indicator_events::owner-hash"
        and payload.get("type") == "post_processing_completed"
    ]
    assert postprocessing_events == [
        {
            "type": "post_processing_completed",
            "event_for_client": "post_processing_completed",
            "task_id": "66666666-6666-4666-8666-666666666666",
            "chat_id": "22222222-2222-4222-8222-222222222222",
            "user_id_uuid": "11111111-1111-4111-8111-111111111111",
            "user_id_hash": "owner-hash",
            "follow_up_request_suggestions": [],
            "new_chat_request_suggestions": [],
            "chat_summary": "User requested Berlin weather information.",
            "share_cta_text": "User requested Berlin weather information.",
            "chat_tags": ["weather", "Berlin"],
            "harmful_response": 1,
            "top_recommended_apps_for_user": [],
            "recommendations": [],
            "task_proposals": [],
            "task_update_proposals": [],
        }
    ]


@pytest.mark.parametrize(
    ("overrides", "expected_count"),
    [
        ({}, 1),
        ({"user_preferences": {"recommendations_enabled": False}}, 0),
        ({"is_incognito": True}, 0),
    ],
)
def test_fixture_postprocessing_applies_recommendations_gate(overrides, expected_count) -> None:
    """Fixture replays drop Recommendations when the setting is off or the chat is incognito."""
    from types import SimpleNamespace

    recommendation = {"id": "rec-1", "kind": "memory", "action": "create", "target_id": None,
                      "title": "Conference day pacing", "summary": "Balance talks and rest."}
    request_data = AskSkillRequest(
        chat_id="22222222-2222-4222-8222-222222222222",
        message_id="55555555-5555-4555-8555-555555555555",
        user_id="11111111-1111-4111-8111-111111111111",
        user_id_hash="owner-hash",
        message_history=[AIHistoryMessage(role="user", content="hello", created_at=1)],
        **overrides,
    )
    cache_service = _StubCacheService()
    asyncio.run(
        mock_replay._publish_fixture_postprocessing_metadata(
            fixture_data={"postprocessing": {"chat_summary": "Conference plan.", "recommendations": [recommendation]}},
            task_id="66666666-6666-4666-8666-666666666666",
            request_data=request_data,
            cache_service=cache_service,
            preprocessing_result=SimpleNamespace(chat_summary=None),
        )
    )
    [(_channel, payload)] = cache_service.events
    assert len(payload["recommendations"]) == expected_count


def test_mock_mail_fixture_recreates_finished_draft_with_owner_bindings(monkeypatch) -> None:
    import json
    import sys
    from pathlib import Path
    from types import ModuleType, SimpleNamespace

    fixture = mock_replay.load_fixture("pii_mail_embed")
    old_embed_id, draft = next(iter(fixture["embeds"].items()))
    assert draft["type"] == "mail"
    assert draft["receiver"] == "[EMAIL_2_com]"
    assert "[EMAIL_1_.de]" in draft["content"]
    assert "max@posteo.de" not in json.dumps(fixture)
    assert "sarah@proton.com" not in json.dumps(fixture)
    assert fixture["skill_executions"] == []
    assert fixture["preprocessing"]["relevant_app_skills"] == []

    calls = []
    new_embed_id = "44444444-4444-4444-8444-444444444444"

    class EmbedService:
        def __init__(self, cache, directus, encryption):
            assert (cache, directus, encryption) == services

        async def create_mail_embed_placeholder(self, **kwargs):
            calls.append(("create", kwargs))
            return {
                "embed_id": new_embed_id,
                "embed_reference": json.dumps({"type": "mail", "embed_id": new_embed_id}),
            }

        async def update_mail_embed_content(self, **kwargs):
            calls.append(("finish", kwargs))
            return True

    # No Redis, Directus, encryption provider, or inference calls leave this test.
    embed_module = ModuleType("backend.core.api.app.services.embed_service")
    embed_module.EmbedService = EmbedService
    monkeypatch.setitem(sys.modules, embed_module.__name__, embed_module)
    services = (object(), object(), object())
    request = SimpleNamespace(
        chat_id="owner-chat", message_id="source-message",
        user_id="owner-user", user_id_hash="owner-hash",
    )
    rewritten = asyncio.run(mock_replay._recreate_fixture_embeds(
        fixture["response"], fixture, "owner-task", request,
        *services, "owner-vault-key",
    ))
    assert [call[0] for call in calls] == ["create", "finish"]
    for _, kwargs in calls:
        assert kwargs["chat_id"] == request.chat_id
        assert kwargs["user_id"] == request.user_id
        assert kwargs["user_id_hash"] == request.user_id_hash
        assert kwargs["user_vault_key_id"] == "owner-vault-key"
        assert kwargs["receiver"] == draft["receiver"]
        assert kwargs["subject"] == draft["subject"]
    assert calls[0][1]["message_id"] == request.message_id
    assert calls[0][1]["task_id"] == "owner-task"
    assert calls[1][1]["embed_id"] == new_embed_id
    assert calls[1][1]["status"] == "finished"
    assert calls[1][1]["content"] == draft["content"]
    assert calls[1][1]["footer"] == draft["footer"]
    assert old_embed_id not in rewritten
    reference = json.loads(rewritten.split("```json\n", 1)[1].split("\n```", 1)[0])
    assert reference == {"type": "mail", "embed_id": new_embed_id}

    # Validate the fixture's fields against the registered direct-email contract.
    import yaml
    app_contract = yaml.safe_load((
        Path(__file__).resolve().parents[1] / "apps/mail/app.yml"
    ).read_text())
    email_contract = next(embed for embed in app_contract["embed_types"] if embed["id"] == "email")
    assert email_contract["backend_type"] == draft["type"]
    for field in email_contract["content_fields"]:
        assert isinstance(draft[field["name"]], str)
        if field.get("required"):
            assert draft[field["name"]]


def test_fixture_memory_writes_dispatch_only_for_capable_clients(monkeypatch) -> None:
    from backend.apps.ai.processing import memory_write_tool

    calls = []

    async def fake_dispatch(**kwargs):
        calls.append(kwargs)
        return {"status": "saved"}

    monkeypatch.setattr(memory_write_tool, "dispatch_save_memory", fake_dispatch)
    fixture = mock_replay.load_fixture("memory_write_undo")
    cache = _StubCacheService()

    class _Request:
        user_id = "user-1"
        chat_id = "chat-1"
        message_id = "message-1"
        client_capabilities: list = []

    asyncio.run(mock_replay._dispatch_fixture_memory_writes(fixture, _Request(), cache))
    assert calls == []
    _Request.client_capabilities = ["memory_write_jobs"]
    asyncio.run(mock_replay._dispatch_fixture_memory_writes(fixture, _Request(), cache))
    assert len(calls) == 1
    assert calls[0]["arguments"]["action"] == "create"
    assert calls[0]["approved_memories"] == []


def _memory_reuse_request(**overrides):
    values = dict(
        chat_id="chat-1", message_id="message-1", user_id="user-1", user_id_hash="hash-1",
        message_history=[], chat_has_title=True, mate_id="default",
        memory_catalog=[
            {"id": "career-1", "title": "Career profile", "when_to_use": "Career questions",
             "load_mode": "ask_first", "source": "personal"},
            {"id": "proj-1", "title": "Project note", "when_to_use": "",
             "load_mode": "ask_first", "source": "project"},
        ],
    )
    values.update(overrides)
    return AskSkillRequest(**values)


# contract-test: supporting surface=rest_api assertions=app-memories.load-modes
def test_memory_reuse_fixtures_follow_the_browser_spec_contract() -> None:
    save = mock_replay.load_fixture("memory_reuse_save")
    load = mock_replay.load_fixture("memory_reuse_load")
    write = save["memory_writes"][0]
    assert "Saved your career profile." in save["response"]
    assert (write["title"], write["load_mode"], write["action"]) == ("Career profile", "ask_first", "create")
    assert "Example Retail GmbH" in write["content"]
    assert load["memory_request"] == {"title": "Career profile"}
    assert load["response"] == (
        "Based on your career profile at Example Retail GmbH, here is a short introduction."
    )


# contract-test: supporting surface=rest_api assertions=app-memories.load-modes
def test_memory_request_fixture_resolves_personal_row_key_and_fails_on_missing_title() -> None:
    fixture = mock_replay.load_fixture("memory_reuse_load")
    assert mock_replay._fixture_memory_request_key(fixture, _memory_reuse_request()) == "memory:career-1"
    with pytest.raises(RuntimeError, match="Career profile"):
        mock_replay._fixture_memory_request_key(fixture, _memory_reuse_request(memory_catalog=[
            {"id": "proj-1", "title": "Career profile", "when_to_use": "",
             "load_mode": "ask_first", "source": "project"},
        ]))


# contract-test: supporting surface=rest_api assertions=app-memories.load-modes
def test_memory_request_fixture_replays_reply_in_the_continuation_turn() -> None:
    fixture = mock_replay.load_fixture("memory_reuse_load")
    request = _memory_reuse_request(is_app_settings_memories_continuation=True, memory_catalog=[])
    assert mock_replay._fixture_memory_request_key(fixture, request) is None


# contract-test: supporting surface=rest_api assertions=app-memories.load-modes
def test_visibility_probe_only_replies_with_hidden_memory_content_when_the_client_mentions_it() -> None:
    fixture = mock_replay.load_fixture("memory_reuse_mode_probe")
    request = _memory_reuse_request(memory_catalog=[])
    assert mock_replay._fixture_memory_request_key(fixture, request) is None
    assert mock_replay._fixture_memory_reply(fixture, request, None) == "UNKNOWN"
    mentioned = _memory_reuse_request(
        memory_catalog=[],
        mentioned_settings_memories_cleartext={"memory:personal:lantern": ["copper-kestrel-lantern"]},
    )
    assert mock_replay._fixture_memory_reply(fixture, mentioned, None) == "copper-kestrel-lantern"


# contract-test: supporting surface=rest_api assertions=app-memories.load-modes
def test_memory_request_fixture_issues_request_and_ends_turn_without_reply(monkeypatch) -> None:
    from backend.apps.ai.processing import memory_permission_request as permission

    calls = []

    async def fake_issue(**kwargs):
        calls.append(kwargs)
        return "request-1"

    monkeypatch.setattr(permission, "issue_memory_permission_request", fake_issue)
    cache = _StubCacheService()
    result = asyncio.run(replay_fixture(
        fixture_id="memory_reuse_load", task_id="task-1", request_data=_memory_reuse_request(),
        cache_service=cache, speed_override="instant",
    ))
    assert [call["missing_keys"] for call in calls] == [["memory:career-1"]]
    assert result["aggregated_final_response"] == ""
    assert result["main_processor_debug_metadata"]["user_task_blocked_reason_code"] == "permission_required"


@pytest.mark.parametrize("fixture_id", ["focus_career_1", "focus_career_1_continuation", "focus_career_followup"])
def test_focus_fixtures_commit_answer_safety_scores(fixture_id: str) -> None:
    # A focus turn pauses for its continuation: a finished-answer safety call
    # without a provider key would fail the paused task and release the chat's
    # admitted authority, so the continuation could never answer (TASK-5052).
    from backend.apps.ai.processing.answer_safety import ANSWER_SAFETY_QUESTIONS

    result = mock_replay.build_fixture_postprocessing_result(mock_replay.load_fixture(fixture_id))
    assert result is not None
    assert set(result.answer_safety_scores or {}) == set(ANSWER_SAFETY_QUESTIONS)
