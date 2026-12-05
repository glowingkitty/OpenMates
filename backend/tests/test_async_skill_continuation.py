# backend/tests/test_async_skill_continuation.py
#
# Unit tests for generic async skill continuation context.
# Long-running skills use this path after their worker task finishes so completed
# results can be interpreted by the normal AI ask pipeline instead of app-specific
# canned follow-up text.

import sys
import importlib.util
import time
from pathlib import Path
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.core.api.app.schemas.chat import AIHistoryMessage  # noqa: E402
from backend.apps.ai.tasks.ask_skill_task import _required_recovery_output_context

_MODULE_PATH = Path(__file__).resolve().parents[1] / "apps" / "ai" / "tasks" / "async_skill_continuation.py"


@pytest.fixture
def async_skill_continuation(monkeypatch):
    celery_stub = ModuleType("celery")
    celery_stub.Celery = object
    monkeypatch.setitem(sys.modules, "celery", celery_stub)

    celery_exceptions_stub = ModuleType("celery.exceptions")
    celery_exceptions_stub.Ignore = Exception
    celery_exceptions_stub.SoftTimeLimitExceeded = TimeoutError
    monkeypatch.setitem(sys.modules, "celery.exceptions", celery_exceptions_stub)

    celery_states_stub = ModuleType("celery.states")
    celery_states_stub.REVOKED = "REVOKED"
    monkeypatch.setitem(sys.modules, "celery.states", celery_states_stub)

    spec = importlib.util.spec_from_file_location("async_skill_continuation_under_test", _MODULE_PATH)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


class _FakeCache:
    def __init__(self):
        self.values = {}
        self.deleted = []
        self.active_task = None

    async def set(self, key, value, ttl=None):
        self.values[key] = {"value": value, "ttl": ttl}
        return True

    async def get(self, key):
        entry = self.values.get(key)
        return entry["value"] if entry else None

    async def delete(self, key):
        self.deleted.append(key)
        self.values.pop(key, None)
        return True

    async def get_active_ai_task(self, _chat_id):
        return self.active_task


class _FakeTaskSignature:
    id = "continuation-task-1"


class _FakeCeleryApp:
    def __init__(self):
        self.sent = []

    def send_task(self, name, kwargs, queue):
        self.sent.append({"name": name, "kwargs": kwargs, "queue": queue})
        return _FakeTaskSignature()


def _request():
    from backend.apps.ai.skills.ask_skill import AskSkillRequest

    return AskSkillRequest(
        chat_id="chat-1",
        message_id="message-1",
        user_id="user-1",
        user_id_hash="hash-1",
        message_history=[
            AIHistoryMessage(role="user", content="Search social media for privacy AI", created_at=1),
        ],
        current_user_content="Search social media for privacy AI",
        chat_has_title=True,
        mate_id="mate-1",
        client_capabilities=["project_file_jobs", "remote_command_jobs"],
        user_preferences={"language": "en"},
        recovery_task_id="recovery-inference-1",
        recovery_preflight_id="preflight-1",
        recovery_turn_id="turn-1",
        recovery_public_key="public-key-1",
        chat_key_version=4,
        preprocessing_resume_ref="server-owned-routing-ref",
    )


def _skill_config_dict():
    return {
        "enable_auto_model_selection": False,
        "default_llms": {
            "preprocessing_model": "mistral/small",
            "main_processing_simple": "google/gemini-flash",
            "main_processing_complex": "google/gemini-pro",
        },
        "preprocessing_thresholds": {
            "harmful_content_score": 7,
            "misuse_risk_score": 7,
        },
        "always_include_skills": ["web-search"],
    }


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.idempotent-resume,app-skills.assistant.bounded-private-failure
async def test_early_same_turn_result_is_sealed_then_joined_after_context_registration(
    async_skill_continuation, monkeypatch,
):
    from backend.shared.python_utils import recent_work_summary_client
    barrier_path = _MODULE_PATH.with_name("same_turn_skill_barrier.py")
    barrier_spec = importlib.util.spec_from_file_location(
        "backend.apps.ai.tasks.same_turn_skill_barrier", barrier_path,
    )
    same_turn_skill_barrier = importlib.util.module_from_spec(barrier_spec)
    barrier_spec.loader.exec_module(same_turn_skill_barrier)
    monkeypatch.setitem(sys.modules, "backend.apps.ai.tasks.same_turn_skill_barrier",
                        same_turn_skill_barrier)

    module = async_skill_continuation
    cache = _FakeCache()
    request = _request()
    await cache.set(module.async_skill_latest_user_turn_key(request.user_id, request.chat_id),
                    request.message_id)
    sealed_fields = {}

    async def seal(payload, *, request_id, **_kwargs):
        reference = f"sealed-{len(sealed_fields)}"
        sealed_fields[reference] = payload
        return {"agentic_context_ref": reference}

    async def restore(payload):
        return sealed_fields[payload["agentic_context_ref"]]

    monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", seal)
    monkeypatch.setattr(recent_work_summary_client, "restore_private_context_payload", restore)
    monkeypatch.setattr(recent_work_summary_client, "RecentWorkSummaryClient",
                        lambda: SimpleNamespace(release_context=AsyncMock(return_value=True)))
    recorded = []

    async def record(_cache, **kwargs):
        recorded.append(kwargs)
        return True

    monkeypatch.setattr(same_turn_skill_barrier, "record_terminal", record)
    dispatch = AsyncMock(return_value="resume-delivery")
    monkeypatch.setattr(module, "dispatch_same_turn_barrier", dispatch)

    result = [{"embed_ref": "generated-images-child", "request_index": 0}]
    await module.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="producer-1", completed_results=result,
        request_metadata={"user_id": request.user_id, "chat_id": request.chat_id,
                          "message_id": request.message_id,
                          "same_turn_batch_id": "batch-1", "provider": "image"},
    )
    early = await cache.get("same_turn_skill:early:producer-1")
    assert early and "generated-images-child" not in repr(cache.values)
    await module.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="producer-1", request_data=request,
        app_id="images", skill_id="generate", tool_name="images-generate",
        tool_arguments={"prompt": "private prompt"}, same_turn_batch_id="batch-1",
    )
    assert [row["task_id"] for row in recorded] == ["producer-1"]
    payload = sealed_fields[recorded[0]["payload_ref"]]["async_tool_completion"]
    assert payload["results"] == result
    assert payload["request_metadata"] == {"provider": "image"}
    assert await cache.get("same_turn_skill:early:producer-1") is None
    assert dispatch.await_count == 1


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.idempotent-resume
@pytest.mark.asyncio
async def test_same_turn_snapshot_preserves_legacy_admission_without_private_history(async_skill_continuation):
    import hashlib
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.apps.ai.tasks.same_turn_skill_barrier import verify_resume_recovery_identity
    from backend.shared.python_utils.chat_recovery_context import RequiredRecoveryOutputError

    request = _request()
    request.voice_mode = True
    request.voice_call_id = "a" * 32
    request.voice_turn_id = request.message_id
    request.auto_speak_response = True
    request = type(request).model_validate({**request.model_dump(), "voice_heard_boundary": {
        "assistant_message_id": "previous-answer", "completed_sequences": [0, 1],
        "active_sequence": 2, "active_offset_ms": 420,
    }})
    for field in ("recovery_task_id", "recovery_inference_task_id", "recovery_preflight_id",
                  "recovery_turn_id", "recovery_public_key", "chat_key_version"):
        setattr(request, field, None)
    request.root_chat_id = request.chat_id
    request.root_user_message_id = request.message_id
    request.root_turn_id = "018f2222-2222-7222-8222-222222222222"
    identity = hashlib.sha256(f"{request.user_id}:{request.chat_id}:{request.message_id}".encode()).hexdigest()
    request.legacy_cutover_task_id = identity
    request.root_legacy_cutover_task_id = identity
    cache = _FakeCache()
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="producer-legacy", request_data=request,
        skill_config_dict={}, app_id="images", skill_id="generate", tool_name="images-generate",
        tool_arguments={"prompt": "private"}, same_turn_batch_id=f"{identity}:0",
    )
    context = await cache.get(async_skill_continuation.async_skill_continuation_key("producer-legacy"))
    snapshot = context["request_data"]
    assert snapshot["voice_heard_boundary"] == request.voice_heard_boundary.model_dump(mode="json")
    assert snapshot["voice_mode"] is True and snapshot["voice_call_id"] == request.voice_call_id
    assert snapshot["voice_turn_id"] == request.message_id and snapshot["auto_speak_response"] is True
    assert snapshot["legacy_cutover_task_id"] == snapshot["root_legacy_cutover_task_id"] == identity
    assert snapshot["root_turn_id"] == request.root_turn_id
    assert snapshot["root_user_message_id"] == request.message_id
    assert snapshot["message_history"] == []
    assert "current_user_content" not in snapshot and "user_preferences" not in snapshot
    resumed = AskSkillRequest.model_validate(snapshot)
    verify_resume_recovery_identity(request.model_dump(mode="json"), resumed)
    for field in ("legacy_cutover_task_id", "root_legacy_cutover_task_id", "root_user_message_id"):
        altered = {**snapshot, field: "different"}
        with pytest.raises(RequiredRecoveryOutputError, match="sealed legacy identity changed"):
            verify_resume_recovery_identity(request.model_dump(mode="json"), AskSkillRequest.model_validate(altered))


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.idempotent-resume
@pytest.mark.asyncio
async def test_ordered_same_turn_barrier_dispatches_one_private_resume_envelope(
    async_skill_continuation, monkeypatch,
):
    import json
    import uuid

    barrier_spec = importlib.util.spec_from_file_location(
        "backend.apps.ai.tasks.same_turn_skill_barrier",
        _MODULE_PATH.with_name("same_turn_skill_barrier.py"),
    )
    barrier = importlib.util.module_from_spec(barrier_spec)
    barrier_spec.loader.exec_module(barrier)
    monkeypatch.setitem(sys.modules, "backend.apps.ai.tasks.same_turn_skill_barrier", barrier)

    class Redis:
        def __init__(self, cache):
            self.cache = cache

        async def set(self, key, value, *, nx=False, ex=None):
            if nx and key in self.cache.values:
                return False
            self.cache.values[key] = json.loads(value) if isinstance(value, str) and value.startswith("{") else value
            return True

        async def eval(self, _script, count, *args):
            if count == 1:
                latest, expected, replacement, _ttl = args
                if self.cache.values.get(latest) != expected:
                    return 0
                self.cache.values[latest] = replacement
                return 1
            _latest, active, mapping, turn, delivery, chat = args
            if self.cache.values.get(_latest) != turn or active in self.cache.values:
                return 0
            self.cache.values[active] = delivery
            self.cache.values[mapping] = chat
            return 1

    class Cache:
        def __init__(self):
            self.values = {}
            self.redis = Redis(self)

        @property
        async def client(self):
            return self.redis

        async def get(self, key):
            return self.values.get(key)

        async def set(self, key, value, ttl=None):
            self.values[key] = value
            return True

        async def get_active_ai_task(self, chat):
            return self.values.get(self._get_active_task_key(chat))

        def _get_active_task_key(self, chat):
            return f"active:{chat}"

        def _get_task_chat_mapping_key(self, task):
            return f"mapping:{task}"

        async def clear_active_ai_task_if_matches(self, chat, task):
            key = self._get_active_task_key(chat)
            if self.values.get(key) != task:
                return False
            del self.values[key]
            return True

    class Celery:
        def __init__(self):
            self.sent = []
            self.fail_skill_once = False

        def send_task(self, name, kwargs, *, queue, task_id=None, countdown=None):
            if name == "apps.ai.tasks.skill_ask" and self.fail_skill_once:
                self.fail_skill_once = False
                raise RuntimeError("broker rejected resume")
            self.sent.append((name, kwargs, task_id, countdown))
            return SimpleNamespace(id=task_id or "deadline")

    module = async_skill_continuation
    celery = Celery()
    monkeypatch.setattr(module, "_get_celery_app", lambda: celery)
    cache = Cache()
    logical = str(uuid.uuid4())
    batch = f"{logical}:0"
    cache.values[module.async_skill_latest_user_turn_key("owner", "chat")] = "turn"
    await barrier.register_barrier(cache, batch_id=batch, user_id="owner", chat_id="chat",
                                   turn_id="turn", task_ids=["first", "second"],
                                   checkpoint_ref="opaque", deadline=time.time() + 600,
                                   logical_task_id=logical, source_delivery_task_id=logical)
    await barrier.arm_barrier(cache, batch)
    admitted_request = _request()
    admitted_request.user_id = "owner"
    admitted_request.chat_id = "chat"
    admitted_request.root_chat_id = "root-parent"
    admitted_request.message_id = "turn"
    admitted_request.recovery_task_id = logical
    for task_id in ("first", "second"):
        await module.cache_async_skill_continuation_context(
            cache_service=cache, async_task_id=task_id,
            request_data=admitted_request, skill_config_dict={"ready": True},
            app_id="images", skill_id="generate", tool_name="images-generate",
            tool_arguments={"prompt": "private"}, same_turn_batch_id=batch,
        )
    await barrier.record_terminal(cache, batch_id=batch, task_id="second",
                                  payload_ref="ref-second", status="finished")
    assert await module.dispatch_same_turn_barrier(cache_service=cache, batch_id=batch) is None
    await barrier.record_terminal(cache, batch_id=batch, task_id="first",
                                  payload_ref="ref-first", status="finished")
    delivery = await module.dispatch_same_turn_barrier(cache_service=cache, batch_id=batch)
    assert delivery == str(uuid.uuid5(uuid.UUID(logical), f"resume:{batch}"))
    skill_sends = [row for row in celery.sent if row[0] == "apps.ai.tasks.skill_ask"]
    assert len(skill_sends) == 1
    envelope = skill_sends[0][1]["request_data_dict"]
    assert envelope["continuation_message_id"] == logical
    assert envelope["recovery_inference_task_id"] == logical
    assert envelope["recovery_preflight_id"] == "preflight-1"
    assert envelope["recovery_turn_id"] == "turn-1"
    assert envelope["recovery_public_key"] == "public-key-1"
    assert envelope["chat_key_version"] == 4
    assert envelope["chat_id"] == "chat"
    assert envelope["root_chat_id"] == "root-parent"
    assert envelope["same_turn_slots"][0]["task_id"] == "first"
    assert envelope["message_history"] == []
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.shared.python_utils.chat_recovery_context import RequiredRecoveryOutputError

    sealed_original = admitted_request.model_dump(mode="json")
    resumed_request = AskSkillRequest.model_validate(envelope)
    barrier.verify_resume_recovery_identity(sealed_original, resumed_request)
    strict_context = _required_recovery_output_context(resumed_request)
    assert strict_context is not None
    assert (strict_context.root_chat_id, strict_context.target_chat_id) == ("root-parent", "chat")
    for field, tampered in (("recovery_public_key", "other-key"), ("chat_key_version", None)):
        altered = {**envelope, field: tampered}
        with pytest.raises(RequiredRecoveryOutputError, match="sealed recovery identity changed"):
            barrier.verify_resume_recovery_identity(sealed_original, AskSkillRequest.model_validate(altered))
    for field, tampered in (("root_chat_id", None), ("root_chat_id", "other-root"),
                            ("chat_id", "other-child")):
        altered = {**envelope, field: tampered}
        with pytest.raises(RequiredRecoveryOutputError, match="chat identity changed"):
            barrier.verify_resume_recovery_identity(sealed_original, AskSkillRequest.model_validate(altered))
    assert await module.dispatch_same_turn_barrier(cache_service=cache, batch_id=batch) is None

    # A broker error after the deterministic claim must release chat ownership.
    # The repair delivery uses the same ID and cannot create another inference.
    second_logical = str(uuid.uuid4())
    second_batch = f"{second_logical}:1"
    await barrier.register_barrier(cache, batch_id=second_batch, user_id="owner", chat_id="chat",
                                   turn_id="turn", task_ids=["third"], checkpoint_ref="opaque-2",
                                   deadline=time.time() + 600, logical_task_id=second_logical,
                                   source_delivery_task_id=second_logical)
    await barrier.arm_barrier(cache, second_batch)
    await cache.set(module.async_skill_continuation_key("third"), {
        "same_turn_batch_id": second_batch,
        "request_data": {"user_id": "owner", "chat_id": "chat", "message_id": "turn"},
        "skill_config_dict": {"ready": True},
    })
    await barrier.record_terminal(cache, batch_id=second_batch, task_id="third",
                                  payload_ref="ref-third", status="finished")
    await cache.clear_active_ai_task_if_matches("chat", delivery)
    celery.fail_skill_once = True
    with pytest.raises(RuntimeError, match="broker rejected resume"):
        await module.dispatch_same_turn_barrier(cache_service=cache, batch_id=second_batch)
    assert await cache.get_active_ai_task("chat") is None
    cache.values.pop(f"same_turn_skill:{second_batch}:dispatch_lease")
    repaired = await module.dispatch_same_turn_barrier(cache_service=cache, batch_id=second_batch)
    assert repaired == str(uuid.uuid5(uuid.UUID(second_logical), f"resume:{second_batch}"))
    assert len([row for row in celery.sent if row[0] == "apps.ai.tasks.skill_ask"]) == 2

    # A newer user turn fences the old source's cancel request without clearing
    # the new delivery's active marker or sending another resume.
    cache.values[module.async_skill_latest_user_turn_key("owner", "chat")] = "new-turn"
    cache.values[cache._get_active_task_key("chat")] = "new-delivery"
    monkeypatch.setattr(module, "_settle_same_turn_stop", AsyncMock())
    assert await module.cancel_same_turn_source(
        cache, user_id="owner", chat_id="chat", source_task_id=second_logical,
    ) is False
    assert await cache.get_active_ai_task("chat") == "new-delivery"
    assert await module.dispatch_same_turn_barrier(cache_service=cache, batch_id=second_batch) is None


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.bounded-private-failure
async def test_same_turn_registration_failure_cannot_return_a_pending_context(async_skill_continuation):
    module = async_skill_continuation

    class RejectingCache(_FakeCache):
        async def set(self, key, value, ttl=None):
            if key == module.async_skill_continuation_key("queued-producer"):
                return False
            return await super().set(key, value, ttl=ttl)

    cache = RejectingCache()
    with pytest.raises(RuntimeError, match="could not be stored"):
        await module.cache_async_skill_continuation_context(
            cache_service=cache, async_task_id="queued-producer", request_data=_request(),
            app_id="images", skill_id="generate", tool_name="images-generate",
            tool_arguments={"prompt": "secret"}, same_turn_batch_id="batch-1",
        )
    assert await cache.get(module.async_skill_continuation_key("queued-producer")) is None


@pytest.mark.asyncio
@pytest.mark.parametrize("missing_field", [
    "recovery_preflight_id", "recovery_turn_id", "recovery_public_key", "chat_key_version",
])
# contract-test: supporting surface=rest_api assertions=app-skills.assistant.complete-result-barrier,app-skills.assistant.bounded-private-failure
async def test_same_turn_rejects_incomplete_recovery_identity_before_caching(
    async_skill_continuation, missing_field,
):
    cache = _FakeCache()
    request = _request()
    setattr(request, missing_field, None)

    with pytest.raises(RuntimeError, match="Same-turn recovery identity is incomplete"):
        await async_skill_continuation.cache_async_skill_continuation_context(
            cache_service=cache, async_task_id="producer", request_data=request,
            app_id="images", skill_id="generate", tool_name="images-generate",
            tool_arguments={"prompt": "private"}, same_turn_batch_id="batch-1",
        )
    assert cache.values == {}


@pytest.mark.asyncio
# contract-test: tooling
async def test_cache_async_skill_continuation_context_stores_original_request(async_skill_continuation):
    cache = _FakeCache()

    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache,
        async_task_id="async-task-1",
        request_data=_request(),
        skill_config_dict=_skill_config_dict(),
        app_id="social_media",
        skill_id="search",
        tool_name="social_media-search",
        tool_arguments={"requests": [{"query": "privacy AI"}]},
    )

    key = async_skill_continuation.async_skill_continuation_key("async-task-1")
    assert cache.values[key]["ttl"] == async_skill_continuation.ASYNC_SKILL_CONTINUATION_TTL_SECONDS
    assert cache.values[key]["value"]["request_data"]["chat_id"] == "chat-1"
    assert cache.values[key]["value"]["skill_config_dict"]["default_llms"]["preprocessing_model"] == "mistral/small"
    assert cache.values[key]["value"]["tool_name"] == "social_media-search"


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=chats.completion.recovery-takeover
async def test_dispatch_async_skill_continuation_inherits_legacy_admission_as_root(monkeypatch, async_skill_continuation):
    """A turn admitted without a sealed recovery turn passes its admission on."""
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    for field in ("recovery_task_id", "recovery_preflight_id", "recovery_turn_id", "recovery_public_key"):
        setattr(request, field, None)
    request.legacy_cutover_task_id = "legacy-admission-1"
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="async-task-1", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="social_media", skill_id="search",
        tool_name="social_media-search", tool_arguments={"requests": [{"query": "privacy AI"}]},
    )

    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="async-task-1",
        completed_results=[{"title": "A useful post", "url": "https://example.com/post", "embed_ref": "useful-post-a1B"}],
        request_metadata={"query": "privacy AI"},
    )

    request_payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert request_payload["is_async_skill_continuation"] is True
    assert request_payload["recovery_inference_task_id"] is None
    assert request_payload["root_legacy_cutover_task_id"] == "legacy-admission-1"
    assert request_payload["legacy_cutover_task_id"] is None


@pytest.mark.asyncio
@pytest.mark.parametrize("assistant_tail", [False, True])
@pytest.mark.parametrize("voice_mode", [False, True])
# contract-test: supporting surface=gui.web assertions=video-call.chat.skill-integration,video-call.audio.spoken-rich-response
async def test_dispatch_async_skill_continuation_sends_normal_ask_task(monkeypatch, async_skill_continuation, assistant_tail, voice_mode):
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.voice_mode = voice_mode
    request.voice_call_id = "a" * 32 if voice_mode else None
    request.voice_turn_id = request.message_id if voice_mode else None
    request.auto_speak_response = voice_mode
    request.assistant_response_source_revision = 7
    heard = {"assistant_message_id": "previous-answer", "completed_sequences": [0],
             "active_sequence": 1, "active_offset_ms": 420} if voice_mode else None
    request = type(request).model_validate({**request.model_dump(), "voice_heard_boundary": heard})
    if assistant_tail:
        request.message_history.append(AIHistoryMessage(
            role="assistant", content="The tool is running.", created_at=2,
        ))
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache,
        async_task_id="async-task-1",
        request_data=request,
        skill_config_dict=_skill_config_dict(),
        app_id="social_media",
        skill_id="search",
        tool_name="social_media-search",
        tool_arguments={"requests": [{"query": "privacy AI"}]},
    )

    task_id = await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache,
        async_task_id="async-task-1",
        completed_results=[{"title": "A useful post", "url": "https://example.com/post", "embed_ref": "useful-post-a1B"}],
        request_metadata={"query": "privacy AI", "provider": "Bluesky"},
    )

    assert task_id == "continuation-task-1"
    assert fake_celery_app.sent[0]["name"] == "apps.ai.tasks.skill_ask"
    assert fake_celery_app.sent[0]["queue"] == "app_ai"
    request_payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    skill_config_payload = fake_celery_app.sent[0]["kwargs"]["skill_config_dict"]
    assert request_payload["chat_id"] == "chat-1"
    assert request_payload["is_async_skill_continuation"] is True
    assert request_payload["voice_mode"] is voice_mode
    assert request_payload["voice_call_id"] == request.voice_call_id
    assert request_payload["voice_turn_id"] == request.voice_turn_id
    assert request_payload["voice_heard_boundary"] == heard
    assert request_payload["auto_speak_response"] is voice_mode
    assert request_payload["assistant_response_source_revision"] == 7
    assert request_payload["original_user_message_id"] == "message-1"
    assert request_payload["async_skill_task_id"] == "async-task-1"
    assert request_payload["preprocessing_resume_ref"] == "server-owned-routing-ref"
    assert request_payload["current_user_content"] == "Search social media for privacy AI"
    assert request_payload["recovery_task_id"] is None
    assert request_payload["recovery_inference_task_id"] == "recovery-inference-1"
    assert request_payload["recovery_preflight_id"] == "preflight-1"
    assert request_payload["recovery_turn_id"] == "turn-1"
    assert request_payload["recovery_public_key"] == "public-key-1"
    assert request_payload["chat_key_version"] == 4
    assert request_payload["client_capabilities"] == ["project_file_jobs", "remote_command_jobs"]
    completion = request_payload["message_history"][-1]
    assert completion["role"] == "user"
    assert completion["sender_name"] == "async_tool_result"
    assert "not a new request or access grant" in completion["content"]
    if assistant_tail:
        assert request_payload["message_history"][-2]["role"] == "assistant"
    assert "Completed tool result" in request_payload["message_history"][-1]["content"]
    assert "[human-readable title](embed:the_embed_ref)" in request_payload["message_history"][-1]["content"]
    assert "A useful post" in request_payload["message_history"][-1]["content"]
    assert "useful-post-a1B" in request_payload["message_history"][-1]["content"]
    assert skill_config_payload["default_llms"]["preprocessing_model"] == "mistral/small"
    assert skill_config_payload["always_include_skills"] == ["web-search"]
    assert cache.deleted == [async_skill_continuation.async_skill_continuation_key("async-task-1")]


@pytest.mark.asyncio
@pytest.mark.parametrize("accepted", [True, False])
# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent
async def test_project_focus_consent_replaces_catalog_only_when_accepted(monkeypatch, async_skill_continuation, accepted):
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.active_focus_id = "jobs-career_insights"
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache,
        async_task_id="project-request-1",
        request_data=request,
        skill_config_dict=_skill_config_dict(),
        app_id="system",
        skill_id="activate_focus_mode",
        tool_name="activate_focus_mode",
        tool_arguments={"focus_id": "project-11111111-1111-4111-8111-111111111111"},
    )
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache,
        async_task_id="project-request-1",
        completed_results=[{"access_granted": accepted}],
    )
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["active_focus_id"] == (None if accepted else "jobs-career_insights")
    assert payload["project_access_declined"] is (not accepted)


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.agentic.test-result-in-reply
async def test_commit_continuation_keeps_the_earlier_test_result_reference(monkeypatch, async_skill_continuation):
    # The test-run continuation starts a commit; the commit continuation rewrites
    # the same reply and must still show the test result of the earlier run.
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.completed_result_embed_ids = ["test-run-1"]
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache,
        async_task_id="commit-1",
        request_data=request,
        skill_config_dict=_skill_config_dict(),
        app_id="code",
        skill_id="project_commit",
        tool_name="project_commit",
        tool_arguments={},
    )
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache,
        async_task_id="commit-1",
        completed_results=[{"commit_id": "c1"}, {"test_result_embed_id": "test-run-2"},
                           {"test_result_embed_id": "test-run-1"}],
    )
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["completed_result_embed_ids"] == ["test-run-1", "test-run-2"]


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.creation.assistant-inferred
async def test_file_write_continuation_keeps_the_created_project_card(monkeypatch, async_skill_continuation):
    # The continuation that showed the created-Project card starts file writes;
    # their continuation rewrites the same reply and must carry the card on.
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    card = '{"type": "focus_mode_activation", "embed_id": "card", "project_created": true}'
    request.created_project_card_reference = card
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache,
        async_task_id="write-1",
        request_data=request,
        skill_config_dict=_skill_config_dict(),
        app_id="code",
        skill_id="project_write_file",
        tool_name="project_write_file",
        tool_arguments={},
    )
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache,
        async_task_id="write-1",
        completed_results=[{"path": "web-app/index.html"}],
    )
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["created_project_card_reference"] == card


@pytest.mark.asyncio
# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent
async def test_selected_project_catalog_resumes_same_project_without_repeating_stage_one(monkeypatch, async_skill_continuation):
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    project_id = "11111111-1111-4111-8111-111111111111"
    request.project_focus_candidates = [{"project_id": project_id, "name": "Garden"}]
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="catalog-request", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="system", skill_id="project_focus_catalog",
        tool_name="project_focus_catalog", tool_arguments={"project_id": project_id},
    )
    focus = {"item_id": "22222222-2222-4222-8222-222222222222", "revision": "a" * 64,
             "title": "Debug", "description": "Service failures", "when_to_use": "Debugging"}
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="catalog-request",
        completed_results=[{"project_id": project_id, "catalog_received": True}],
        project_routing_focus_id=f"project-{project_id}",
        selected_project_focus_candidates=[{"project_id": project_id, "name": "Garden", "focuses": [focus]}],
    )
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["project_routing_focus_id"] == f"project-{project_id}"
    assert payload["project_focus_candidates"][0]["focuses"] == [focus]


@pytest.mark.asyncio
@pytest.mark.parametrize("deferred", [False, True])
# contract-test: supporting surface=gui.web assertions=projects.focus.inferred-consent
async def test_consented_specialist_document_reaches_first_continuation(monkeypatch, async_skill_continuation, deferred):
    from backend.shared.python_utils import recent_work_summary_client
    async def seal(payload, *, request_id):
        assert payload["project_focus_documents"][0]["document"] == "private focus body"
        assert request_id == "focus-request"
        result = {key: value for key, value in payload.items()
                  if key not in {"project_focus_catalog", "project_focus_documents"}}
        result.update(agentic_context_ref="opaque-private-context", agentic_context_request_id=request_id,
                      agentic_context_turn_id=payload["message_id"])
        return result
    monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", seal)
    cache = _FakeCache()
    cache.active_task = "initial-response-task" if deferred else None
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    project_id = "11111111-1111-4111-8111-111111111111"
    item_id = "22222222-2222-4222-8222-222222222222"
    focus_id = f"project-focus:{project_id}:{item_id}"
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="focus-request", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="system", skill_id="activate_focus_mode",
        tool_name="activate_focus_mode", tool_arguments={"focus_id": f"project-{project_id}"},
        defer_until_initial_response_complete=deferred,
    )
    document = {"item_id": item_id, "revision": "a" * 64, "document": "private focus body"}
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="focus-request",
        completed_results=[{"project_id": project_id, "access_granted": True}],
        project_focus_documents=[document], selected_specialist_focus_id=focus_id,
        selected_specialist_title="Debug",
    )
    if deferred:
        stored = cache.values[async_skill_continuation.async_skill_deferred_completion_key("focus-request")]["value"]
        assert "private focus body" not in str(stored)
        assert "project_focus_documents" not in str(stored)
        cache.active_task = None
        assert await async_skill_continuation.dispatch_deferred_async_skill_continuations(
            cache_service=cache, user_id="user-1", chat_id="chat-1",
        ) == ["continuation-task-1"]
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["active_focus_id"] == focus_id
    assert payload["agentic_context_ref"] == "opaque-private-context"
    assert "project_focus_catalog" not in payload
    assert "project_focus_documents" not in payload
    assert "private focus body" not in str(payload)


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.focus.custom-catalog-privacy,projects.focus.inferred-consent
async def test_specialist_seal_failure_keeps_all_private_context_off_celery(monkeypatch, async_skill_continuation):
    from backend.shared.python_utils import recent_work_summary_client
    from backend.shared.python_utils.recent_work_summary_cache import PRIVATE_CONTEXT_FIELDS

    private_values = {field: [{"secret": f"private-{field}"}] for field in PRIVATE_CONTEXT_FIELDS}

    async def restore(payload):
        return {**payload, **private_values}

    async def fail_seal(payload, *, request_id):
        assert request_id == "focus-request"
        assert payload["project_focus_documents"][0]["document"] == "private focus body"
        assert all(field in payload for field in PRIVATE_CONTEXT_FIELDS)
        raise RuntimeError("private handoff unavailable")

    monkeypatch.setattr(recent_work_summary_client, "restore_private_context_payload", restore)
    monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", fail_seal)
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.agentic_context_ref = "prior-opaque-context"
    request.agentic_context_request_id = "prior-request"
    request.agentic_context_turn_id = request.message_id
    project_id = "11111111-1111-4111-8111-111111111111"
    item_id = "22222222-2222-4222-8222-222222222222"
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="focus-request", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="system", skill_id="activate_focus_mode",
        tool_name="activate_focus_mode", tool_arguments={"focus_id": f"project-{project_id}"},
    )
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="focus-request",
        completed_results=[{"project_id": project_id, "access_granted": True}],
        project_focus_documents=[{"item_id": item_id, "revision": "a" * 64,
                                  "document": "private focus body"}],
        selected_specialist_focus_id=f"project-focus:{project_id}:{item_id}",
    )
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["agentic_context_ref"] == "prior-opaque-context"
    assert payload["agentic_context_request_id"] == "prior-request"
    assert payload["active_focus_id"] is None
    assert all(field not in payload for field in PRIVATE_CONTEXT_FIELDS)
    assert "private focus body" not in str(payload)
    assert all(f"private-{field}" not in str(payload) for field in PRIVATE_CONTEXT_FIELDS)


@pytest.mark.asyncio
@pytest.mark.parametrize("deferred", [False, True])
@pytest.mark.parametrize("capacity_replay", [False, True])
# contract-test: supporting surface=rest_api assertions=projects.focus.custom-catalog-privacy,projects.focus.inferred-consent
async def test_project_file_result_is_opaque_before_redis_or_celery(
    monkeypatch, async_skill_continuation, deferred, capacity_replay, tmp_path,
):
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.shared.python_utils import recent_work_summary_client
    from backend.shared.python_utils.recent_work_summary_client import (
        PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER, restore_async_tool_completion_message,
    )

    sealed_fields = {}

    async def seal(payload, *, request_id):
        assert request_id == "project-read-1"
        sealed_fields["async_tool_history"] = payload["async_tool_history"]
        assert "PRIVATE README CONTENT" in sealed_fields["async_tool_history"][-1]["content"]
        return {key: value for key, value in payload.items()
                if key != "async_tool_history"} | {
            "agentic_context_ref": "opaque-project-result",
            "agentic_context_request_id": request_id,
            "agentic_context_turn_id": payload["message_id"],
        }

    monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", seal)
    cache = _FakeCache()
    cache.active_task = "initial-response-task" if deferred else None
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    if capacity_replay:
        from backend.shared.testing.mock_context import activate_mock_mode, deactivate_mock_mode
        _capacity_environment(monkeypatch)
        request.message_history[0].content = (
            "STORAGE_CAPACITY_SCENARIO:version_update\n"
            "CAPACITY_VERSION_OLD:aaaa\nCAPACITY_VERSION_NEW:bbbb\n"
        )
        request.current_user_content = request.message_history[0].content
        request.live_mock_mode = "mock"
        request.live_mock_group = "storage_capacity_v1"
        activate_mock_mode("mock", "storage_capacity_v1")
    project_id = "11111111-1111-4111-8111-111111111111"
    request.active_project_focus = {"project_id": project_id}
    try:
        await async_skill_continuation.cache_async_skill_continuation_context(
            cache_service=cache, async_task_id="project-read-1", request_data=request,
            skill_config_dict=_skill_config_dict(), app_id="system", skill_id="project_read_text",
            tool_name="project_read_text", tool_arguments={"path": "capacity.txt" if capacity_replay else "README.md"},
            defer_until_initial_response_complete=deferred,
        )
    finally:
        if capacity_replay:
            deactivate_mock_mode()
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="project-read-1",
        completed_results=[{"status": "completed", "content": "PRIVATE README CONTENT", **({
            "operation": "read_text", "path": "capacity.txt", "truncated": False, "expected_base": "a" * 64,
        } if capacity_replay else {})}],
        result_status="completed",
    )
    if deferred:
        stored = cache.values[async_skill_continuation.async_skill_deferred_completion_key("project-read-1")]["value"]
        assert "PRIVATE README CONTENT" not in str(stored)
        assert "completed_results" not in stored
        cache.active_task = None
        assert await async_skill_continuation.dispatch_deferred_async_skill_continuations(
            cache_service=cache, user_id="user-1", chat_id="chat-1",
        ) == ["continuation-task-1"]
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["agentic_context_ref"] == "opaque-project-result"
    assert payload["message_history"][-1]["content"] == PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER
    assert "PRIVATE README CONTENT" not in str(fake_celery_app.sent)
    worker_request = AskSkillRequest(**payload)
    restore_async_tool_completion_message(worker_request, sealed_fields)
    assert "PRIVATE README CONTENT" in worker_request.message_history[-1].content
    assert "This Project file operation did not complete" not in worker_request.message_history[-1].content
    wrong_task = AskSkillRequest(**payload)
    restore_async_tool_completion_message(wrong_task, {
        "async_tool_history": [{**sealed_fields["async_tool_history"][-1], "index": 0}],
    })
    assert wrong_task.message_history[-1].content == PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER
    if capacity_replay:
        from backend.apps.ai.testing.caching_llm_wrapper import wrap_provider_with_cache
        from backend.shared.testing.api_response_cache import ApiResponseCache
        from backend.shared.testing.mock_context import resolve_live_marker_or_raise, strip_live_marker

        ordinary_user = next(message for message in reversed(worker_request.message_history)
                             if message.role == "user" and message.sender_name != "async_tool_result")
        marker = resolve_live_marker_or_raise(ordinary_user.content, worker_request.user_id)
        assert marker is not None and marker.mode == "mock" and marker.group_id == "storage_capacity_v1"
        ordinary_user.content = strip_live_marker(ordinary_user.content)
        calls = 0

        async def provider(**_kwargs):
            nonlocal calls
            calls += 1
            raise AssertionError("Resumed capacity replay must not reach a provider")

        wrapped = wrap_provider_with_cache(provider, ApiResponseCache(root=tmp_path))
        activate_mock_mode(marker.mode, marker.group_id)
        try:
            result = await wrapped(
                model="gemini-3.5-flash-lite", stream=True,
                messages=[message.model_dump(mode="json") for message in worker_request.message_history],
                tools=[{"function": {"name": "project_update_file"}}],
            )
            chunks = [chunk async for chunk in result]
        finally:
            deactivate_mock_mode()
        assert chunks[0].function_name == "project_update_file"
        assert calls == 0


def _capacity_environment(monkeypatch):
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    monkeypatch.setenv("MOCK_EXTERNAL_APIS", "true")
    monkeypatch.setenv("OPENMATES_CI_ISOLATED", "1")
    monkeypatch.setenv("OPENMATES_STORAGE_CAPACITY_FIXTURES", "true")
    monkeypatch.setenv("DAILY_AI_TEST_CONTEXT_SECRET", "disposable-unit-secret")


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=storage.validation.synthetic-capacity
async def test_async_capacity_context_cannot_be_minted_from_request_flags(monkeypatch, async_skill_continuation):
    _capacity_environment(monkeypatch)
    request = _request()
    request.message_history[0].content = "STORAGE_CAPACITY_SCENARIO:version_update"
    request.live_mock_mode = "mock"
    request.live_mock_group = "storage_capacity_v1"
    cache = _FakeCache()
    with pytest.raises(RuntimeError, match="active signed replay"):
        await async_skill_continuation.cache_async_skill_continuation_context(
            cache_service=cache, async_task_id="read-1", request_data=request,
            app_id="system", skill_id="project_read_text", tool_name="project_read_text",
            tool_arguments={"path": "README.md"},
        )
    assert cache.values == {}


@pytest.mark.asyncio
@pytest.mark.parametrize("deferred", [False, True])
@pytest.mark.parametrize("invalid", [
    "missing", "unsigned", "tampered", "expired", "other-user", "other-group", "record",
    "production", "disabled", "not-isolated", "history",
])
# contract-test: supporting surface=rest_api assertions=storage.validation.synthetic-capacity
async def test_async_capacity_resume_rejects_invalid_authority_before_dispatch(
    monkeypatch, async_skill_continuation, invalid, deferred,
):
    from backend.shared.testing.mock_context import activate_mock_mode, deactivate_mock_mode, sign_live_marker

    _capacity_environment(monkeypatch)
    request = _request()
    request.message_history[0].content = "STORAGE_CAPACITY_SCENARIO:version_update"
    request.live_mock_mode = "mock"
    request.live_mock_group = "storage_capacity_v1"
    cache = _FakeCache()
    cache.active_task = "initial-task" if deferred else None
    app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", app)
    activate_mock_mode("mock", "storage_capacity_v1")
    try:
        await async_skill_continuation.cache_async_skill_continuation_context(
            cache_service=cache, async_task_id="read-1", request_data=request,
            skill_config_dict=_skill_config_dict(), app_id="system", skill_id="project_read_text",
            tool_name="project_read_text", tool_arguments={"path": "README.md"},
            defer_until_initial_response_complete=deferred,
        )
    finally:
        deactivate_mock_mode()
    context = cache.values[async_skill_continuation.async_skill_continuation_key("read-1")]["value"]
    if deferred:
        await async_skill_continuation.dispatch_async_skill_continuation(
            cache_service=cache, async_task_id="read-1", completed_results=[],
        )
        assert app.sent == []
        cache.active_task = None
    if invalid == "missing":
        context.pop("capacity_replay_marker", None)
    elif invalid == "unsigned":
        context["capacity_replay_marker"] = "<<<TEST_LIVE_MOCK:storage_capacity_v1>>>"
    elif invalid == "tampered":
        context["capacity_replay_marker"] = context["capacity_replay_marker"].replace("storage_capacity_v1", "storage_capacity_v2")
    elif invalid in {"expired", "other-user", "other-group", "record"}:
        marker = "<<<TEST_LIVE_RECORD:other_group:test-run>>>" if invalid == "record" else (
            "<<<TEST_LIVE_MOCK:other_group>>>" if invalid == "other-group" else "<<<TEST_LIVE_MOCK:storage_capacity_v1>>>"
        )
        context["capacity_replay_marker"] = sign_live_marker(
            marker, "other-user" if invalid == "other-user" else request.user_id,
            is_allowlisted_test_account=True, ttl_seconds=-1 if invalid == "expired" else 600,
        )
    elif invalid == "production":
        monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    elif invalid == "disabled":
        monkeypatch.setenv("MOCK_EXTERNAL_APIS", "false")
    elif invalid == "not-isolated":
        monkeypatch.setenv("OPENMATES_CI_ISOLATED", "0")
    elif invalid == "history":
        if deferred:
            from backend.shared.testing.mock_context import strip_live_marker
            completion = cache.values[async_skill_continuation.async_skill_deferred_completion_key("read-1")]["value"]
            message = completion["request_data_dict"]["message_history"][0]
            message["content"] = strip_live_marker(message["content"])
        else:
            context["request_data"]["message_history"][0]["role"] = "assistant"
    with pytest.raises(RuntimeError):
        if deferred:
            await async_skill_continuation.dispatch_deferred_async_skill_continuations(
                cache_service=cache, user_id=request.user_id, chat_id=request.chat_id,
            )
        else:
            await async_skill_continuation.dispatch_async_skill_continuation(
                cache_service=cache, async_task_id="read-1", completed_results=[],
            )
    assert app.sent == []


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.focus.custom-catalog-privacy
async def test_project_file_seal_failure_never_queues_contents(monkeypatch, async_skill_continuation):
    from backend.shared.python_utils import recent_work_summary_client
    from backend.shared.python_utils.recent_work_summary_client import PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER

    async def fail_seal(payload, *, request_id):
        assert "PRIVATE README CONTENT" in payload["async_tool_history"][-1]["content"]
        raise RuntimeError("private IPC unavailable")

    monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", fail_seal)
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.active_project_focus = {"project_id": "11111111-1111-4111-8111-111111111111"}
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="project-read-1", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="system", skill_id="project_read_text",
        tool_name="project_read_text", tool_arguments={"path": "README.md"},
    )
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="project-read-1",
        completed_results=[{"status": "completed", "content": "PRIVATE README CONTENT"}],
    )
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["message_history"][-1]["content"] == PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER
    assert "PRIVATE README CONTENT" not in str(fake_celery_app.sent)


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.focus.custom-catalog-privacy
async def test_inline_project_file_result_uses_opaque_cache_handoff(monkeypatch, async_skill_continuation):
    from backend.shared.python_utils import recent_work_summary_client

    private_payload = {}

    async def seal(payload, *, request_id):
        assert request_id == "project-read-1"
        private_payload.update(payload["async_tool_completion"])
        return {"agentic_context_ref": "opaque-inline-result"}

    async def restore(payload):
        assert payload["agentic_context_ref"] == "opaque-inline-result"
        assert payload["agentic_context_request_id"] == "project-read-1"
        return {"async_tool_completion": private_payload}

    monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", seal)
    monkeypatch.setattr(recent_work_summary_client, "restore_private_context_payload", restore)
    cache = _FakeCache()
    request = _request()
    request.active_project_focus = {"project_id": "11111111-1111-4111-8111-111111111111"}
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="project-read-1", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="system", skill_id="project_read_text",
        tool_name="project_read_text", tool_arguments={"path": "README.md"},
        inline_wait_deadline=time.time() + 30,
    )
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="project-read-1",
        completed_results=[{"status": "completed", "content": "PRIVATE README CONTENT"}],
    )
    stored = cache.values[async_skill_continuation.async_skill_completion_key("project-read-1")]["value"]
    assert "PRIVATE README CONTENT" not in str(stored)
    assert stored["agentic_context_ref"] == "opaque-inline-result"
    restored = await async_skill_continuation.wait_for_async_skill_completion(
        cache_service=cache, async_task_ids=["project-read-1"], timeout_seconds=1,
    )
    assert restored["results"][0]["content"] == "PRIVATE README CONTENT"


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.focus.custom-catalog-privacy
async def test_restored_project_file_history_stays_opaque_across_next_tool(monkeypatch, async_skill_continuation):
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.core.api.app.utils.override_parser import parse_overrides_from_messages
    from backend.shared.python_utils import recent_work_summary_client
    from backend.shared.python_utils.recent_work_summary_cache import PRIVATE_CONTEXT_FIELDS
    from backend.shared.python_utils.recent_work_summary_client import (
        PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER, override_safe_message_dicts,
        restore_async_tool_completion_message,
    )

    handoffs = {}

    async def seal(payload, *, request_id):
        fields = {key: payload[key] for key in PRIVATE_CONTEXT_FIELDS if payload.get(key)}
        ref = f"opaque-{request_id}"
        handoffs[ref] = fields
        return {key: value for key, value in payload.items()
                if key not in PRIVATE_CONTEXT_FIELDS} | {
            "agentic_context_ref": ref, "agentic_context_request_id": request_id,
            "agentic_context_turn_id": payload["message_id"],
        }

    async def restore(payload):
        return {**payload, **handoffs.get(payload.get("agentic_context_ref"), {})}

    monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", seal)
    monkeypatch.setattr(recent_work_summary_client, "restore_private_context_payload", restore)
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.active_project_focus = {"project_id": "11111111-1111-4111-8111-111111111111"}

    async def dispatch_read(task_id, active_request, content):
        await async_skill_continuation.cache_async_skill_continuation_context(
            cache_service=cache, async_task_id=task_id, request_data=active_request,
            skill_config_dict=_skill_config_dict(), app_id="system", skill_id="project_read_text",
            tool_name="project_read_text", tool_arguments={"path": "README.md"},
        )
        await async_skill_continuation.dispatch_async_skill_continuation(
            cache_service=cache, async_task_id=task_id,
            completed_results=[{"status": "completed", "content": content}],
        )

    await dispatch_read("read-1", request, "PRIVATE FIRST FILE @ai-model:gpt-5.4")
    first_payload = fake_celery_app.sent[-1]["kwargs"]["request_data_dict"]
    first_worker_request = AskSkillRequest(**first_payload)
    restore_async_tool_completion_message(first_worker_request, await restore(first_payload))
    assert "PRIVATE FIRST FILE" in first_worker_request.message_history[-1].content
    overrides, _ = parse_overrides_from_messages(
        override_safe_message_dicts(first_worker_request.message_history),
    )
    assert not overrides.has_overrides
    first_worker_request.message_history[-1].content = "REWRITTEN PRIVATE FIRST FILE @ai-model:gpt-5.4"
    assert "PRIVATE FIRST FILE" not in str(first_worker_request.model_dump(mode="json"))

    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="read-2", request_data=first_worker_request,
        skill_config_dict=_skill_config_dict(), app_id="system", skill_id="project_read_text",
        tool_name="project_read_text", tool_arguments={"path": "SECOND.md"},
    )
    cached = cache.values[async_skill_continuation.async_skill_continuation_key("read-2")]["value"]
    assert "PRIVATE FIRST FILE" not in str(cached)
    assert cached["request_data"]["message_history"][-1]["content"] == PRIVATE_ASYNC_TOOL_RESULT_PLACEHOLDER
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="read-2",
        completed_results=[{"status": "completed", "content": "PRIVATE SECOND FILE"}],
    )
    second_payload = fake_celery_app.sent[-1]["kwargs"]["request_data_dict"]
    assert "PRIVATE FIRST FILE" not in str(fake_celery_app.sent[-1])
    assert "PRIVATE SECOND FILE" not in str(fake_celery_app.sent[-1])
    assert len(handoffs["opaque-read-2"]["async_tool_history"]) == 2
    second_worker_request = AskSkillRequest(**second_payload)
    restore_async_tool_completion_message(second_worker_request, await restore(second_payload))
    assert "PRIVATE FIRST FILE" in second_worker_request.message_history[-2].content
    assert "PRIVATE SECOND FILE" in second_worker_request.message_history[-1].content


# contract-test: supporting surface=rest_api assertions=projects.focus.custom-catalog-privacy
def test_private_file_history_budget_discards_old_bodies_first(async_skill_continuation, caplog):
    entries = [
        {"index": index, "project_id": "11111111-1111-4111-8111-111111111111",
         "content": f"FILE-{index}-" + ("x" * 75_000)}
        for index in range(3)
    ]
    payload = {"async_tool_history": entries}
    with caplog.at_level("WARNING"):
        async_skill_continuation._fit_private_async_tool_history(
            payload, frozenset({"async_tool_history"}),
        )
    assert len(payload["async_tool_history"]) == 2
    # An expired body later reads as "file result could not be read": it is logged.
    assert "Expired an older private Project tool result" in caplog.text
    assert "FILE-0-" not in caplog.text
    assert [entry["index"] for entry in payload["async_tool_history"]] == [1, 2]
    assert "FILE-0-" not in str(payload)
    oversized = {"async_tool_history": [{"index": 0, "project_id": entries[-1]["project_id"],
                                           "content": "CURRENT-" + "x" * 190_000}]}
    with pytest.raises(RuntimeError, match="exceeds transient handoff budget"):
        async_skill_continuation._fit_private_async_tool_history(
            oversized, frozenset({"async_tool_history"}),
        )


@pytest.mark.asyncio
# Proof run 10: restored Project documents shared the handoff, so the shortened read alone no longer fit.
@pytest.mark.parametrize("restored_private_bytes", [0, 40_000])
# contract-test: supporting surface=rest_api assertions=projects.focus.custom-catalog-privacy
async def test_single_oversized_file_read_reaches_the_model_without_middle_lines(
    monkeypatch, async_skill_continuation, restored_private_bytes,
):
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.shared.python_utils import recent_work_summary_client
    from backend.shared.python_utils.recent_work_summary_cache import PRIVATE_CONTEXT_FIELDS
    from backend.shared.python_utils.recent_work_summary_client import restore_async_tool_completion_message

    handoffs = {}

    async def seal(payload, *, request_id):
        fields = {key: payload[key] for key in PRIVATE_CONTEXT_FIELDS if payload.get(key)}
        handoffs[request_id] = fields
        return {key: value for key, value in payload.items() if key not in PRIVATE_CONTEXT_FIELDS} | {
            "agentic_context_ref": request_id, "agentic_context_request_id": request_id,
            "agentic_context_turn_id": payload["message_id"],
        }

    async def restore(payload):
        return {**payload, **handoffs.get(payload.get("agentic_context_ref"), {})}

    monkeypatch.setattr(recent_work_summary_client, "seal_private_context_payload", seal)

    async def restore_earlier_context(payload):
        earlier = [{"path": "README.md", "text": "x" * restored_private_bytes}] if restored_private_bytes else None
        return {**payload, "project_context_documents": earlier}

    monkeypatch.setattr(recent_work_summary_client, "restore_private_context_payload", restore_earlier_context)
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.active_project_focus = {"project_id": "11111111-1111-4111-8111-111111111111"}
    # About 190 KB of Svelte-like lines with quotes: over the 180 KB handoff on its own.
    content = "".join(f'<div class="row-{n}" data-x="{n}">line {n}</div>\n' for n in range(4_000))
    base = "a" * 64
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="big-read", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="system", skill_id="project_read_text",
        tool_name="project_read_text", tool_arguments={"path": "src/Big.svelte"},
    )
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="big-read",
        completed_results=[{"status": "completed", "result": {
            "content": content, "truncated": False, "expected_base": base}}],
    )
    payload = fake_celery_app.sent[-1]["kwargs"]["request_data_dict"]
    assert "big-read" in handoffs, "the private result was sealed, not dropped"
    worker_request = AskSkillRequest(**payload)
    restore_async_tool_completion_message(worker_request, await restore(payload))
    message = worker_request.message_history[-1].content
    # Start and end of the file stay; whole lines from the middle are left out.
    assert "line 0<" in message
    assert "row-3999" in message and "row-2000" not in message
    assert "omitted to fit the context" in message and "of 4000 are left out" in message
    assert base in message, "expected_base still names the whole file"


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=projects.focus.custom-catalog-privacy
async def test_base_project_instruction_is_metadata_only_in_continuation_queues(monkeypatch, async_skill_continuation):
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.active_project_focus = {
        "project_id": "11111111-1111-4111-8111-111111111111",
        "focus_id": "project-11111111-1111-4111-8111-111111111111",
        "activation_id": "activation-1", "instruction": "PRIVATE BASE PROJECT INSTRUCTION",
        "nested_private_body": {"content": "PRIVATE BASE PROJECT INSTRUCTION"},
    }
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="ordinary-async-1", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="social_media", skill_id="search",
        tool_name="social_media-search", tool_arguments={},
    )
    cached = cache.values[async_skill_continuation.async_skill_continuation_key("ordinary-async-1")]["value"]
    assert "PRIVATE BASE PROJECT INSTRUCTION" not in str(cached)
    assert cached["request_data"]["active_project_focus"] == {
        "project_id": "11111111-1111-4111-8111-111111111111",
        "focus_id": "project-11111111-1111-4111-8111-111111111111",
        "activation_id": "activation-1",
    }
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="ordinary-async-1", completed_results=[{"status": "completed"}],
    )
    queued = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert "PRIVATE BASE PROJECT INSTRUCTION" not in str(fake_celery_app.sent)
    assert queued["active_project_focus"]["activation_id"] == "activation-1"


# contract-test: supporting surface=gui.web assertions=public-example-chats.transcript.safe-rendering,public-example-chats.surface.semantic-parity
def test_async_embed_instruction_omits_results_view_for_non_visual_skill(async_skill_continuation):
    message = async_skill_continuation._build_completed_tool_result_message(
        context={
            "app_id": "news",
            "skill_id": "search",
            "tool_name": "news-search",
            "tool_arguments": {"requests": [{"query": "AI news"}]},
        },
        completed_results=[{"title": "AI news", "embed_ref": "news-ref-123"}],
        result_status="finished",
        request_metadata={"query": "AI news"},
    )

    assert "[human-readable title](embed:the_embed_ref)" in message
    assert "```embeds_results_view" not in message


# contract-test: supporting surface=gui.web assertions=public-example-chats.transcript.safe-rendering,public-example-chats.surface.semantic-parity
def test_async_embed_instruction_includes_results_view_for_visual_skill(async_skill_continuation):
    message = async_skill_continuation._build_completed_tool_result_message(
        context={
            "app_id": "maps",
            "skill_id": "search",
            "tool_name": "maps-search",
            "tool_arguments": {"requests": [{"query": "cafes near me"}]},
        },
        completed_results=[{"title": "Cafe", "embed_ref": "cafe-ref-123", "location_latitude": 52.5, "location_longitude": 13.4}],
        result_status="finished",
        request_metadata={"query": "cafes near me"},
    )

    assert "[human-readable title](embed:the_embed_ref)" in message
    assert "```embeds_results_view" in message


@pytest.mark.asyncio
# contract-test: tooling
async def test_dispatch_async_skill_continuation_caches_inline_wait_result(monkeypatch, async_skill_continuation):
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache,
        async_task_id="async-task-1",
        request_data=_request(),
        skill_config_dict=_skill_config_dict(),
        app_id="social_media",
        skill_id="search",
        tool_name="social_media-search",
        tool_arguments={"requests": [{"query": "privacy AI"}]},
        inline_wait_deadline=time.time() + 10,
    )

    task_id = await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache,
        async_task_id="async-task-1",
        completed_results=[{"title": "A useful post", "url": "https://example.com/post"}],
        request_metadata={"query": "privacy AI", "provider": "Bluesky"},
    )

    assert task_id is None
    assert fake_celery_app.sent == []
    completion_key = async_skill_continuation.async_skill_completion_key("async-task-1")
    assert cache.values[completion_key]["value"]["results"][0]["title"] == "A useful post"

    completion = await async_skill_continuation.wait_for_async_skill_completion(
        cache_service=cache,
        async_task_ids=["async-task-1"],
        timeout_seconds=0.1,
    )

    assert completion["results"][0]["title"] == "A useful post"
    assert async_skill_continuation.async_skill_completion_key("async-task-1") not in cache.values
    assert async_skill_continuation.async_skill_continuation_key("async-task-1") not in cache.values


@pytest.mark.asyncio
# contract-test: tooling
async def test_current_turn_fence_discards_stale_continuation(monkeypatch, async_skill_continuation):
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache,
        async_task_id="async-task-1",
        request_data=_request(),
        skill_config_dict=_skill_config_dict(),
        app_id="system",
        skill_id="project_read_text",
        tool_name="project_read_text",
        tool_arguments={"path": "README.md"},
        requires_current_turn=True,
    )
    await cache.set(
        async_skill_continuation.async_skill_latest_user_turn_key("user-1", "chat-1"),
        "message-2",
    )
    result = await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache,
        async_task_id="async-task-1",
        completed_results=[{"content": "stale"}],
    )
    assert result is None
    assert fake_celery_app.sent == []
    assert async_skill_continuation.async_skill_continuation_key("async-task-1") not in cache.values


@pytest.mark.asyncio
# contract-test: supporting surface=cli assertions=code-run.execution.wait-or-continue
async def test_continue_mode_defers_completion_until_initial_response_finishes(monkeypatch, async_skill_continuation):
    cache = _FakeCache()
    cache.active_task = "initial-response-task"
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache,
        async_task_id="remote-command-1",
        request_data=_request(),
        skill_config_dict=_skill_config_dict(),
        app_id="code",
        skill_id="run",
        tool_name="code-run",
        tool_arguments={"target": "remote_source", "wait_for_completion": False},
        requires_current_turn=True,
        defer_until_initial_response_complete=True,
    )
    await cache.set(
        async_skill_continuation.async_skill_latest_user_turn_key("user-1", "chat-1"),
        "message-1",
    )
    assert await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache,
        async_task_id="remote-command-1",
        completed_results=[{"status": "succeeded", "output": "done"}],
    ) is None
    assert fake_celery_app.sent == []

    # The original ask can reach its drain while its active marker still exists.
    # The completion must remain available for the drain after queue handoff.
    assert await async_skill_continuation.dispatch_deferred_async_skill_continuations(
        cache_service=cache, user_id="user-1", chat_id="chat-1"
    ) == []
    assert async_skill_continuation.async_skill_deferred_completion_key("remote-command-1") in cache.values
    assert async_skill_continuation.async_skill_deferred_index_key("user-1", "chat-1") in cache.values

    cache.active_task = None
    dispatched = await async_skill_continuation.dispatch_deferred_async_skill_continuations(
        cache_service=cache, user_id="user-1", chat_id="chat-1"
    )
    assert dispatched == ["continuation-task-1"]
    assert len(fake_celery_app.sent) == 1


# contract-test: direct surface=rest_api assertions=chat-queued-followups.admission.synced
@pytest.mark.asyncio
async def test_queued_followup_becomes_latest_turn_only_when_dispatched() -> None:
    from types import SimpleNamespace
    from backend.apps.ai.tasks.async_skill_continuation import (
        async_skill_latest_user_turn_key, claim_queued_turn_as_latest,
    )
    from backend.shared.python_utils.queued_turn_marker import QUEUED_TURN_PENDING, queued_turn_pending_key

    store = {async_skill_latest_user_turn_key("u", "c"): "source"}

    class Cache:
        async def get(self, key):
            return store.get(key)

        async def set(self, key, value, ttl=None):
            store[key] = value
            return True

        async def delete(self, key):
            return store.pop(key, None) is not None

    request = SimpleNamespace(user_id="u", chat_id="c", message_id="follower")
    assert await claim_queued_turn_as_latest(Cache(), request) is False
    assert store[async_skill_latest_user_turn_key("u", "c")] == "source"
    store[queued_turn_pending_key("u", "c", "follower")] = QUEUED_TURN_PENDING
    assert await claim_queued_turn_as_latest(Cache(), request) is True
    assert store[async_skill_latest_user_turn_key("u", "c")] == "follower"
    assert queued_turn_pending_key("u", "c", "follower") not in store
    assert await claim_queued_turn_as_latest(Cache(), request) is False


# contract-test: supporting surface=gui.web assertions=projects.files.executor-answers
def test_failed_project_file_result_tells_model_to_stop_retrying(async_skill_continuation):
    context = {
        "app_id": "projects",
        "skill_id": "create_file",
        "tool_name": "project_create_file",
        "tool_arguments": {"path": "web-app/index.html"},
    }
    failed = async_skill_continuation._build_completed_tool_result_message(
        context=context,
        completed_results=[{"code": "pii_mapping_unavailable", "operation_id": "op-1"}],
        result_status="failed",
        request_metadata={},
    )
    finished = async_skill_continuation._build_completed_tool_result_message(
        context=context, completed_results=[{"path": "web-app/index.html"}],
        result_status="finished", request_metadata={},
    )

    assert "Do not call the same Project file tool again" in failed
    assert "do not write the file contents into the chat instead" in failed
    assert "pii_mapping_unavailable" in failed
    assert "Do not call the same Project file tool again" not in finished


@pytest.mark.asyncio
# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
async def test_continuation_carries_cloud_command_embed_ids_across_rewrites(monkeypatch, async_skill_continuation):
    cache = _FakeCache()
    fake_celery_app = _FakeCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    request.completed_command_embed_ids = ["term-1"]
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="cmd-2", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="code", skill_id="run",
        tool_name="run", tool_arguments={},
    )
    await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="cmd-2",
        completed_results=[{"command_embed_id": "term-2"}, {"command_embed_id": "term-1"}],
    )
    payload = fake_celery_app.sent[0]["kwargs"]["request_data_dict"]
    assert payload["completed_command_embed_ids"] == ["term-1", "term-2"]


class _ClaimingCache(_FakeCache):
    async def try_claim_active_ai_task(self, _chat_id, task_id, ttl=600):
        if self.active_task:
            return False
        self.active_task = task_id
        return True


class _TaskIdCeleryApp(_FakeCeleryApp):
    def send_task(self, name, kwargs, queue, task_id=None):
        self.sent.append({"name": name, "kwargs": kwargs, "queue": queue, "task_id": task_id})
        return type("_Sent", (), {"id": task_id or "continuation-task-1"})()


@pytest.mark.asyncio
@pytest.mark.parametrize("newer_turn_holds_chat", [False, True])
# contract-test: tooling
async def test_machine_command_continuation_owns_the_chat_for_project_writes(
    monkeypatch, async_skill_continuation, newer_turn_holds_chat,
):
    """Dev 4 Dec: after the user approved a machine command, the continuation's Project
    file writes were refused with 'source no longer owns the chat'."""
    cache = _ClaimingCache()
    fake_celery_app = _TaskIdCeleryApp()
    monkeypatch.setattr(async_skill_continuation, "celery_app", fake_celery_app)
    request = _request()
    await cache.set(async_skill_continuation.async_skill_latest_user_turn_key(
        request.user_id, request.chat_id), request.message_id)
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="command-1", request_data=request,
        skill_config_dict=_skill_config_dict(), app_id="code", skill_id="run",
        tool_name="code-run", tool_arguments={"command": ["node", "--test"]},
        requires_current_turn=True,
    )
    if newer_turn_holds_chat:
        cache.active_task = "newer-turn"

    task_id = await async_skill_continuation.dispatch_async_skill_continuation(
        cache_service=cache, async_task_id="command-1",
        completed_results=[{"exit_code": 0, "stdout": "ok"}], request_metadata={},
    )

    assert task_id == fake_celery_app.sent[0]["task_id"]
    assert cache.active_task == ("newer-turn" if newer_turn_holds_chat else task_id)


# contract-test: supporting surface=rest_api assertions=app-skills.assistant.idempotent-resume
@pytest.mark.asyncio
async def test_a_continuation_keeps_the_files_this_step_already_wrote(async_skill_continuation):
    """A machine Project step's fences are its file writes; the next step must see them."""
    request = _request()
    for field in ("recovery_task_id", "recovery_inference_task_id"):
        setattr(request, field, None)
    history_before = len(request.message_history)
    turn_text = "Adding the week view.\n\n```js:src/weekly.js\nexport const week = 7;\n```\n\n"
    cache = _FakeCache()
    await async_skill_continuation.cache_async_skill_continuation_context(
        cache_service=cache, async_task_id="command-1", request_data=request,
        skill_config_dict={}, app_id="code", skill_id="run", tool_name="code-run",
        tool_arguments={"target": "remote_source"}, turn_assistant_text=turn_text,
    )
    context = await cache.get(async_skill_continuation.async_skill_continuation_key("command-1"))
    history = context["request_data"]["message_history"]
    assert len(history) == history_before + 1
    assert history[-1]["role"] == "assistant" and history[-1]["content"] == turn_text
    assert len(request.message_history) == history_before
