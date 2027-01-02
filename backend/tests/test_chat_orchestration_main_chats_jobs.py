"""Chat orchestration jobs: claim exclusivity, expiry, re-offer, sealed payloads, link validation, user_wrote.

Plan: docs/plans/chat-orchestration-main-chats/plan.yml (T-PYTEST, job part)
Run: python3 -m pytest backend/tests/test_chat_orchestration_main_chats_jobs.py -q
"""

import asyncio
import json
import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock

import httpx
import pytest

from backend.core.api.app.routes.handlers.websocket_handlers import chat_orchestration_job_handlers as handlers
from backend.core.api.app.services import sub_chat_orchestration_service
from backend.shared.providers.typesafe.client import DecisionProviderUnavailable
from backend.shared.providers.typesafe.models import DecisionResponse
from backend.shared.python_utils import chat_orchestration_jobs as jobs

USER = "user-1"
CREATOR = "11111111-1111-4111-8111-111111111111"
SPAWNED = "22222222-2222-4222-8222-222222222222"
SECRET_TITLE = "Zebracorn quarterly plan"
SECRET_BRIEF = "Zebracorn-brief-marker"


class FakeRedis:
    def __init__(self, store, sets):
        self.store, self.sets = store, sets

    async def set(self, key, value, nx=False, ex=None):
        if nx and key in self.store:
            return None
        self.store[key] = value
        return True

    async def sadd(self, key, member):
        self.sets.setdefault(key, set()).add(member)

    async def srem(self, key, member):
        self.sets.get(key, set()).discard(member)

    async def smembers(self, key):
        return set(self.sets.get(key, set()))

    async def expire(self, key, ttl):
        return True


class FakeCache:
    def __init__(self):
        self.store, self.sets, self.published = {}, {}, []
        self._redis = FakeRedis(self.store, self.sets)

    @property
    async def client(self):
        return self._redis

    async def get(self, key):
        value = self.store.get(key)
        if value is None:
            return None
        try:
            return json.loads(value)
        except (TypeError, ValueError):
            return value

    async def set(self, key, value, ttl=None):
        self.store[key] = json.dumps(value) if isinstance(value, (dict, list, int)) else value
        return True

    async def delete(self, key):
        return self.store.pop(key, None) is not None

    async def publish_event(self, channel, event):
        self.published.append((channel, event))
        return True

    async def get_user_vault_key_id(self, user_id):
        return "vault-key-1"


class FakeEncryption:
    async def encrypt_with_user_key(self, plaintext, key_id):
        return "enc:" + plaintext[::-1], "v1"

    async def decrypt_with_user_key(self, ciphertext, key_id):
        return ciphertext[4:][::-1]


def _start_payload():
    return {"spawned_chat_id": SPAWNED, "creator_chat_id": CREATOR, "title": SECRET_TITLE,
            "brief": SECRET_BRIEF, "event_message_id": "evt-1"}


async def _start(cache):
    outcome = await jobs.enqueue_job(cache_service=cache, encryption_service=FakeEncryption(), user_id=USER,
                                     kind="start_chat", payload=_start_payload())
    return outcome.job_id


# contract-test: supporting surface=rest_api assertions=chat-orchestration.privacy.device-executed
def test_payload_is_vault_encrypted_not_plaintext_in_redis():
    cache = FakeCache()
    job_id = asyncio.run(_start(cache))
    raw = json.dumps(cache.store) + json.dumps(cache.published)
    assert SECRET_TITLE not in raw and SECRET_BRIEF not in raw
    offer = asyncio.run(jobs.build_offer(cache_service=cache, encryption_service=FakeEncryption(),
                                         user_id=USER, job_id=job_id))
    assert offer["payload"]["brief"] == SECRET_BRIEF and offer["kind"] == "start_chat"
    assert cache.published[0][1]["type"] == "chat_orchestration_job_available"


# contract-test: supporting surface=rest_api assertions=chat-orchestration.privacy.device-executed
def test_claim_is_exclusive_and_result_only_from_claimant():
    async def run():
        cache, enc = FakeCache(), FakeEncryption()
        job_id = await _start(cache)
        assert await jobs.claim_job(cache_service=cache, user_id=USER, device_hash="a", job_id=job_id) == (True, "granted")
        assert await jobs.claim_job(cache_service=cache, user_id=USER, device_hash="b", job_id=job_id) == (False, "already_claimed")
        other = await jobs.record_job_result(cache_service=cache, encryption_service=enc, user_id=USER,
                                             device_hash="b", job_id=job_id, ok=True)
        assert other == (False, "not_claimed_by_device")
        ok = await jobs.record_job_result(cache_service=cache, encryption_service=enc, user_id=USER,
                                          device_hash="a", job_id=job_id, ok=True)
        assert ok == (True, "accepted")
        state = await jobs.get_spawn_state(cache_service=cache, encryption_service=enc, user_id=USER,
                                           spawned_chat_id=SPAWNED)
        assert state["state"] == "working" and state["title"] == SECRET_TITLE
    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=chat-orchestration.privacy.device-executed
def test_unclaimed_read_job_expires_with_device_offline_and_late_claim_fails():
    async def run():
        cache, enc = FakeCache(), FakeEncryption()
        outcome = await jobs.enqueue_job(cache_service=cache, encryption_service=enc, user_id=USER, kind="read_chat",
                                         payload={"spawned_chat_id": SPAWNED, "creator_chat_id": CREATOR, "limit": 5},
                                         wait_claim_s=0.05)
        assert (outcome.state, outcome.error_code) == ("expired", "device_offline")
        late = await jobs.claim_job(cache_service=cache, user_id=USER, device_hash="a", job_id=outcome.job_id)
        assert late == (False, "job_expired")
    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=chat-orchestration.privacy.device-executed
def test_unclaimed_start_job_stays_pending_and_is_reoffered():
    async def run():
        cache, enc = FakeCache(), FakeEncryption()
        outcome = await jobs.enqueue_job(cache_service=cache, encryption_service=enc, user_id=USER, kind="start_chat",
                                         payload=_start_payload(), wait_claim_s=0.05)
        assert outcome.state == "pending"
        offers = await jobs.list_pending_offers(cache_service=cache, encryption_service=enc, user_id=USER)
        assert [offer["job_id"] for offer in offers] == [outcome.job_id]
        await jobs.claim_job(cache_service=cache, user_id=USER, device_hash="a", job_id=outcome.job_id)
        assert await jobs.list_pending_offers(cache_service=cache, encryption_service=enc, user_id=USER) == []
    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=chat-orchestration.privacy.device-executed,chat-orchestration.skills.list-read-send
def test_read_job_result_round_trip_is_sealed():
    async def run():
        cache, enc = FakeCache(), FakeEncryption()

        async def device():
            while not cache.published:
                await asyncio.sleep(0.01)
            job_id = cache.published[0][1]["job_id"]
            await jobs.claim_job(cache_service=cache, user_id=USER, device_hash="a", job_id=job_id)
            await jobs.record_job_result(cache_service=cache, encryption_service=enc, user_id=USER, device_hash="a",
                                         job_id=job_id, ok=True,
                                         result={"messages": [{"role": "user", "content": "Zebracorn-read"}]})
        task = asyncio.create_task(device())
        outcome = await jobs.enqueue_job(cache_service=cache, encryption_service=enc, user_id=USER, kind="read_chat",
                                         payload={"spawned_chat_id": SPAWNED, "creator_chat_id": CREATOR, "limit": 5},
                                         wait_claim_s=2, wait_result_s=2)
        await task
        assert outcome.state == "done" and outcome.result["messages"][0]["content"] == "Zebracorn-read"
        assert "Zebracorn-read" not in json.dumps(cache.store)
    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=chat-orchestration.spawn.main-chat-is-normal
def test_metadata_link_validation_rejects_mismatched_job():
    async def run():
        cache = FakeCache()
        job_id = await _start(cache)
        ok = dict(cache_service=cache, user_id=USER, chat_id=SPAWNED, creator_chat_id=CREATOR, job_id=job_id)
        assert await jobs.verified_creator_link(**ok)
        assert not await jobs.verified_creator_link(**{**ok, "chat_id": "other-chat"})
        assert not await jobs.verified_creator_link(**{**ok, "creator_chat_id": "other-creator"})
        assert not await jobs.verified_creator_link(**{**ok, "user_id": "user-2"})
        assert not await jobs.verified_creator_link(**{**ok, "job_id": "missing"})
        read = await jobs.enqueue_job(cache_service=cache, encryption_service=FakeEncryption(), user_id=USER,
                                      kind="read_chat", payload={"spawned_chat_id": SPAWNED, "creator_chat_id": CREATOR})
        assert not await jobs.verified_creator_link(**{**ok, "job_id": read.job_id})
    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=chat-orchestration.user-awareness.no-talking-over
def test_user_typed_message_emits_user_wrote_and_guard_creator_sent_does_not():
    async def run():
        cache, enc = FakeCache(), FakeEncryption()
        start_id = await _start(cache)
        await jobs.claim_job(cache_service=cache, user_id=USER, device_hash="a", job_id=start_id)
        common = dict(cache_service=cache, encryption_service=enc, user_id=USER, chat_id=SPAWNED)
        assert await jobs.classify_chat_message(**common, message_id="m-1", job_id=start_id) == CREATOR
        assert not await jobs.is_user_active(cache_service=cache, spawned_chat_id=SPAWNED)
        before = len(cache.published)
        assert await jobs.classify_chat_message(**common, message_id="m-2", job_id=None) == CREATOR
        assert await jobs.is_user_active(cache_service=cache, spawned_chat_id=SPAWNED)
        assert len(cache.published) == before + 1
        pending = await jobs.list_pending_offers(cache_service=cache, encryption_service=enc, user_id=USER)
        wrote = [o for o in pending if o["payload"].get("action") == "user_wrote"]
        assert wrote and wrote[0]["payload"]["event_message_id"] == jobs.event_message_id(CREATOR, SPAWNED, "user_wrote", "m-2")
        assert wrote[0]["payload"]["title"] == SECRET_TITLE
        unlinked = await jobs.classify_chat_message(**{**common, "chat_id": "plain-chat"}, message_id="m-3", job_id=None)
        assert unlinked is None
    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=chat-orchestration.user-awareness.no-talking-over
def test_client_job_id_is_read_from_the_message_payload_the_web_client_sends():
    """The brief arrives with orchestration_job_id inside ``message``; reading only the envelope
    classified every brief as user-typed (dev proof run 8)."""
    message = {"message_id": "m-1", "orchestration_job_id": "job-1"}
    assert jobs.client_orchestration_job_id({"chat_id": SPAWNED, "message": message}, message) == "job-1"
    assert jobs.client_orchestration_job_id({"orchestration_job_id": "job-2"}, {"message_id": "m"}) == "job-2"
    assert jobs.client_orchestration_job_id({}, {"orchestration_job_id": ""}) is None
    assert jobs.client_orchestration_job_id(None, None) is None


# contract-test: supporting surface=rest_api assertions=chat-orchestration.report.creator-skill,chat-orchestration.status.automatic
def test_api_ask_request_schema_keeps_the_creator_link_for_the_ai_task():
    """The API request schema must carry creator_chat_id to the AI task; without the field
    pydantic dropped it and spawned chats got no report skill context or finished event."""
    from backend.apps.ai.skills.ask_skill import AskSkillRequest as AiAskSkillRequest
    from backend.core.api.app.schemas.ai_skill_schemas import AskSkillRequest as ApiAskSkillRequest

    assert "creator_chat_id" in ApiAskSkillRequest.model_fields
    assert "creator_chat_id" in AiAskSkillRequest.model_fields
    orchestration_fields = {"parent_id", "is_sub_chat", "creator_chat_id", "budget_limit", "budget_spent"}
    assert orchestration_fields <= set(ApiAskSkillRequest.model_fields) & set(AiAskSkillRequest.model_fields)


# contract-test: supporting surface=rest_api assertions=chat-orchestration.events.creator-system-events
def test_event_message_id_is_deterministic_and_error_codes_validated():
    assert jobs.event_message_id("c", "s", "report", "x") == jobs.event_message_id("c", "s", "report", "x")
    assert jobs.event_message_id("c", "s", "report", "x") != jobs.event_message_id("c", "s", "report", "y")
    with pytest.raises(ValueError):
        jobs.OrchestrationError("not-a-code")
    assert jobs.OrchestrationError("device_offline").code == "device_offline"


REQUEST_ID = "33333333-3333-4333-8333-333333333333"
ROUTE = {"sentence": "Zebracorn, how large is the moon?", "open_card": None, "cards": [], "projects": [], "splits": []}
QUESTION = {"state": {"open_card": None, "messages": []}, "questions": {"target": {"type": "choice"}}}
ANSWERS = {"target": {"type": "choice", "choice": "new", "probabilities": {"new": 0.9, "unclear": 0.1}, "confidence": 0.8},
           "correction": {"type": "noul", "noul": 0.1}}


def ask_where(monkeypatch, *, on=True, status=200, body=None, error=None, decide=None, request_id=REQUEST_ID):
    """One question through the real handler; only the data layer and the decision model are stand-ins."""
    backend = SimpleNamespace(post=AsyncMock(side_effect=error, return_value=SimpleNamespace(
        status_code=status, json=lambda: QUESTION if body is None else body)))
    model = AsyncMock(side_effect=decide, return_value=DecisionResponse(model="decider", answers=ANSWERS))
    monkeypatch.setattr(handlers, "_orchestration_backend", lambda: backend)
    monkeypatch.setattr(handlers.JevDecisionClient, "evaluate", model)
    monkeypatch.setattr(handlers, "ROUTE_SECONDS", 0.05)
    flags = {"timeline_orchestrator": on, "timeline_card_details_allowlist": ["*"]}
    manager = SimpleNamespace(send_personal_message=AsyncMock())
    asyncio.run(handlers.handle_orchestrator_route(
        manager=manager, config_manager=SimpleNamespace(get_backend_config=lambda: {"feature_flags": flags}),
        secrets_manager=None, user_id=USER, device_fingerprint_hash="device-1",
        payload={"request_id": request_id, "chat_id": CREATOR, "route": ROUTE}))
    return backend.post, model, manager.send_personal_message


# contract-test: direct surface=rest_api assertions=conversation-routing.switch.calm
def test_switched_off_no_question_leaves_the_api(monkeypatch):
    asked, model, sent = ask_where(monkeypatch, on=False)
    asked.assert_not_awaited()
    model.assert_not_awaited()
    sent.assert_awaited_once_with(
        {"type": "orchestrator_route", "payload": {"request_id": REQUEST_ID, "answers": None}}, USER, "device-1")


# contract-test: direct surface=rest_api assertions=conversation-routing.privacy.question
def test_answers_come_back_unread_and_nothing_of_the_question_is_logged(monkeypatch, caplog):
    caplog.set_level(logging.DEBUG)
    asked, model, sent = ask_where(monkeypatch)
    asked.assert_awaited_once_with("/internal/v1/orchestrator-questions", json={
        "enabled": True, "user_id": USER, "chat_id": CREATOR, "route": ROUTE})
    model.assert_awaited_once_with(state=QUESTION["state"], questions=QUESTION["questions"])
    assert sent.await_args.args[0] == {
        "type": "orchestrator_route", "payload": {"request_id": REQUEST_ID, "answers": ANSWERS}}
    assert "outcome=answered" in caplog.text
    assert "Zebracorn" not in caplog.text and "unclear" not in caplog.text and USER not in caplog.text


async def _too_slow(**_):
    await asyncio.sleep(5)


# contract-test: direct surface=rest_api assertions=conversation-routing.privacy.question,conversation-routing.switch.calm
@pytest.mark.parametrize(("options", "model_asked"), [
    ({"status": 403, "body": {"error": {"code": "no_consent"}}}, False),
    ({"status": 429, "body": {"error": {"code": "daily_limit"}}}, False),
    ({"status": 503, "body": {"error": {"code": "consent_unreadable"}}}, False),
    ({"error": httpx.ConnectError("down")}, False),
    ({"decide": DecisionProviderUnavailable("down")}, True),
    ({"decide": _too_slow}, True),
])
def test_every_refusal_error_and_late_answer_is_null(monkeypatch, options, model_asked):
    _, model, sent = ask_where(monkeypatch, **options)
    assert bool(model.await_count) is model_asked
    assert sent.await_args.args[0]["payload"] == {"request_id": REQUEST_ID, "answers": None}


# contract-test: direct surface=rest_api assertions=conversation-routing.privacy.question
def test_a_failing_provider_is_never_replaced_by_another_one(monkeypatch):
    asked = []

    async def down(_self, _http, provider, *_):
        asked.append(provider)
        raise DecisionProviderUnavailable("down")

    question = {"state": {}, "questions": {"correction": {"type": "noul", "instructions": "Is it a correction?"}}}
    monkeypatch.setattr(handlers, "_orchestration_backend", lambda: SimpleNamespace(
        post=AsyncMock(return_value=SimpleNamespace(status_code=200, json=lambda: question))))
    monkeypatch.setattr(handlers.JevDecisionClient, "_evaluate_provider", down)
    with pytest.raises(DecisionProviderUnavailable):
        asyncio.run(handlers._route_answers(None, USER, {"chat_id": CREATOR, "route": ROUTE}))
    assert asked == ["typesafe"]


# contract-test: supporting surface=rest_api assertions=conversation-routing.switch.calm
@pytest.mark.parametrize("request_id", [None, 7, "", "not-a-uuid"])
def test_a_question_without_a_proper_id_does_nothing(monkeypatch, request_id):
    for call in ask_where(monkeypatch, request_id=request_id):
        call.assert_not_awaited()


CONVERSATION = "44444444-4444-4444-8444-444444444444"
STORED = {"state": "granted", "orchestrator_chat_id": CONVERSATION, "decided_at": 1766700000000}
UNAVAILABLE = {"state": "unavailable", "orchestrator_chat_id": None, "decided_at": None}


def ask_consent(monkeypatch, message_type, payload=None, *, on=True, status=200, body=None, error=None, backend=True):
    """One consent message through the real handler; only the data layer is a stand-in."""
    post = AsyncMock(side_effect=error, return_value=SimpleNamespace(status_code=status, json=lambda: body))

    def connect():
        if isinstance(backend, Exception):
            raise backend
        return SimpleNamespace(post=post) if backend else None

    monkeypatch.setattr(sub_chat_orchestration_service, "_orchestration_backend", connect)
    flags = {"timeline_orchestrator": on, "timeline_card_details_allowlist": ["*"]}
    manager = SimpleNamespace(send_personal_message=AsyncMock(), broadcast_to_user=AsyncMock())
    asyncio.run(handlers.handle_orchestrator_message(
        manager=manager, config_manager=SimpleNamespace(get_backend_config=lambda: {"feature_flags": flags}),
        user_id=USER, device_fingerprint_hash="device-1", message_type=message_type, payload=payload))
    manager.send_personal_message.assert_awaited_once()
    assert manager.send_personal_message.await_args.args[1:] == (USER, "device-1")
    return post, manager.send_personal_message.await_args.args[0], manager.broadcast_to_user


# contract-test: direct surface=rest_api assertions=chat-awareness.consent.no-implicit-discovery
def test_a_decision_is_stored_for_the_signed_in_person_only_and_told_to_the_other_devices(monkeypatch):
    post, answer, told = ask_consent(monkeypatch, "orchestrator_consent_set", {
        "decision": "granted", "orchestrator_chat_id": CONVERSATION, "user_id": "someone-else"}, body=STORED)
    assert post.await_args.args == ("/internal/v1/orchestrator-conversation",)
    assert post.await_args.kwargs["json"] == {"enabled": True, "user_id": USER, "operation": {
        "name": "store_consent", "decision": "granted", "orchestrator_chat_id": CONVERSATION}}
    assert answer == {"type": "orchestrator_consent", "payload": STORED}
    told.assert_awaited_once_with(answer, USER, exclude_device_hash="device-1")


# contract-test: direct surface=rest_api assertions=chat-awareness.consent.no-implicit-discovery
@pytest.mark.parametrize("message_type", ["orchestrator_consent_get", "orchestrator_consent_set"])
@pytest.mark.parametrize("options", [
    {"backend": False},
    {"backend": ValueError("wrong setting")},
    {"error": httpx.ConnectError("down")},
    {"error": httpx.ReadTimeout("late")},
    {"status": 400}, {"status": 403}, {"status": 503},
])
def test_without_the_data_layer_a_consent_message_is_answered_but_never_as_saved(monkeypatch, message_type, options):
    _, answer, told = ask_consent(monkeypatch, message_type, "not an object", **options)
    assert answer == {"type": "orchestrator_consent", "payload": UNAVAILABLE}
    told.assert_not_awaited()


# contract-test: direct surface=rest_api assertions=chat-awareness.consent.no-implicit-discovery
@pytest.mark.parametrize(("options", "shown"), [
    ({"body": {"enabled": True}}, True), ({"body": {"enabled": False}}, False), ({"body": {"enabled": "yes"}}, False),
    ({"status": 503}, False), ({"backend": False}, False),
])
def test_the_part_shows_only_after_a_clear_yes_of_the_data_layer(monkeypatch, options, shown):
    post, answer, _ = ask_consent(monkeypatch, "timeline_capabilities_get", {}, on=False, **options)
    assert answer == {"type": "timeline_capabilities", "payload": {"card_details": False, "orchestrator": shown}}
    assert not post.await_count or post.await_args.kwargs["json"]["enabled"] is False


NEWS = {"creator_chat_id": CONVERSATION, "spawned_chat_id": SPAWNED, "event_message_id": REQUEST_ID,
        "title": SECRET_TITLE, "text": "Four portions, 25 minutes."}


def tell_call(monkeypatch, payload, *, on=True, consent=STORED, call="call-1"):
    """One piece of news through the real handler; returns what was queued for speaking."""
    queue, reset = AsyncMock(return_value=True), AsyncMock()
    monkeypatch.setattr(handlers, "conversation_rules", AsyncMock(return_value=consent))
    monkeypatch.setattr(handlers.interpretation, "bound_call", AsyncMock(return_value=call))
    monkeypatch.setattr(handlers.interpretation, "reset_streak", reset)
    monkeypatch.setattr(handlers.interpretation, "queue_event", queue)
    flags = {"timeline_orchestrator": on, "timeline_card_details_allowlist": ["*"]}
    said = asyncio.run(handlers.handle_orchestrator_call_news(
        cache_service=None, encryption_service=None, user_id=USER, payload=payload,
        config_manager=SimpleNamespace(get_backend_config=lambda: {"feature_flags": flags})))
    return said, queue, reset


# contract-test: direct surface=rest_api assertions=conversation-routing.call.ready
def test_a_running_call_is_told_which_answer_is_ready(monkeypatch):
    said, queue, reset = tell_call(monkeypatch, NEWS | {"action": "user_wrote", "user_id": "someone-else"})
    assert said is True
    sent = queue.await_args.kwargs
    assert sent["user_id"] == USER and sent["debounce"] is False
    assert {k: v for k, v in sent["payload"].items() if k != "created_at"} == NEWS | {"action": "report"}
    reset.assert_awaited_once()


@pytest.mark.parametrize(("payload", "options"), [
    (NEWS, {"on": False}),
    (NEWS, {"consent": None}),
    (NEWS, {"consent": STORED | {"state": "declined"}}),
    (NEWS, {"consent": STORED | {"orchestrator_chat_id": CREATOR}}),
    (NEWS, {"call": None}),
    (NEWS | {"spawned_chat_id": "x"}, {}),
    (NEWS | {"event_message_id": None}, {}),
    (NEWS | {"text": ""}, {}),
    (NEWS | {"text": "a" * 801}, {}),
    (NEWS | {"title": "a" * 201}, {}),
    ("not an object", {}),
])
# contract-test: direct surface=rest_api assertions=conversation-routing.call.ready,conversation-routing.privacy.question
def test_nothing_is_said_without_the_yes_a_call_and_proper_news(monkeypatch, payload, options):
    said, queue, _ = tell_call(monkeypatch, payload, **options)
    assert said is False
    queue.assert_not_awaited()
