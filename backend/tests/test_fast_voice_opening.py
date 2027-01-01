"""Verify the role of the draft at the signed-in voice turn boundary."""

import asyncio
from contextlib import asynccontextmanager
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest
from fastapi import HTTPException

from backend.apps.ai.processing import fast_voice_opening as opening
from backend.apps.ai.processing import voice_opening_handoff as handoff
from backend.apps.ai.processing import warm_call_decisions
from backend.apps.ai.assistant_speech import warm_call
from backend.apps.ai.assistant_speech.warm_call import CallSpeechIdentity, WarmCallSpeech
from backend.apps.ai.processing.warm_call_decisions import prepare_history
from backend.shared.providers.typesafe.client import DecisionProviderUnavailable
from backend.shared.python_utils.fast_voice_settings import fast_voice_model

HAIKU = "anthropic/claude-haiku-5-5"
MERCURY = "inception/mercury-3"


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("requested_language", ["en", "de"])
async def test_call_reuses_prewarmed_speech_only_for_the_selected_voice_language(monkeypatch, requested_language):
    session = SimpleNamespace(open=AsyncMock(), cancel=AsyncMock())
    factory = Mock(return_value=session)
    monkeypatch.setattr(warm_call, "create_realtime_call_provider", factory)
    owner = WarmCallSpeech(
        CallSpeechIdentity("user", "session", "chat", "0" * 32),
        cache=SimpleNamespace(), encryption=None, directus=None, secrets=None, chat_key="wrapped-key",
        account_language="en", selected_context={}, send=AsyncMock(),
    )
    owner._prepare_provider("george", "en")
    await owner._prepared_providers["george", "en"].opening
    session.open.assert_awaited_once()
    result = owner._take_provider("george", requested_language)
    if requested_language == "en":
        assert result is session
    else:
        assert result is None
        assert owner._take_provider("george", "en") is session
    assert not owner._prepared_providers
    session.cancel.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_prepared_voice_stays_ready_between_questions_and_a_lost_one_is_replaced(monkeypatch):
    sessions = []

    def factory(*_args, **_options):
        sessions.append(SimpleNamespace(open=AsyncMock(), cancel=AsyncMock(), keep_alive=AsyncMock()))
        return sessions[-1]

    monkeypatch.setattr(warm_call, "create_realtime_call_provider", factory)
    owner = WarmCallSpeech(
        CallSpeechIdentity("user", "session", "chat", "0" * 32),
        cache=SimpleNamespace(), encryption=None, directus=None, secrets=None, chat_key="wrapped-key",
        account_language="en", selected_context={}, send=AsyncMock(),
    )
    owner._prepare_provider("george", "en")
    await owner._prepared_providers["george", "en"].opening

    await owner._refresh_providers()
    sessions[0].keep_alive.assert_awaited_once()
    assert owner._prepared_providers["george", "en"].session is sessions[0]

    sessions[0].keep_alive.side_effect = RuntimeError("closed")
    await owner._refresh_providers()
    await owner._prepared_providers["george", "en"].opening
    await asyncio.gather(*owner._retired_providers)
    sessions[0].cancel.assert_awaited_once()
    assert owner._take_provider("george", "en") is sessions[1]


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("call_open", [True, False])
async def test_the_chosen_mates_voice_opens_with_the_decision_and_only_during_the_call(monkeypatch, call_open):
    session = SimpleNamespace(open=AsyncMock(), cancel=AsyncMock())
    monkeypatch.setattr(warm_call, "create_realtime_call_provider", Mock(return_value=session))
    decision = warm_call_decisions.WarmCallDecision("cook", "de", "cooking_food", False, {})
    monkeypatch.setattr(warm_call_decisions, "decide_call_opening", AsyncMock(return_value=decision))
    owner = WarmCallSpeech(
        CallSpeechIdentity("user", "session", "chat", "0" * 32),
        cache=SimpleNamespace(), encryption=None, directus=None, secrets=None, chat_key="wrapped-key",
        account_language="en", selected_context={}, send=AsyncMock(),
    )
    owner._profiles = {"cook": "elton"}
    if call_open:
        monkeypatch.setitem(warm_call.active_warm_speech, "0" * 32, owner)
    answer = await owner._engine_decide(
        "turn", utterance="Wie lange kocht ein Ei?",
        history=[{"role": "user", "content": "Wie lange kocht ein Ei?"}], previous_category=None, wellbeing_scores=None, extra={})
    assert answer["mate_id"] == "cook"
    assert list(owner._prepared_providers) == ([("elton", "de")] if call_open else [])
    if call_open:
        assert owner._take_provider("elton", "de") is session


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("project_focus", [None, {"project_id": "project"}])
async def test_call_start_prepares_general_and_project_voice_before_first_turn(monkeypatch, project_focus):
    general = SimpleNamespace(category="general_knowledge", id="general", voice_profile=SimpleNamespace(key="george"))
    coding = SimpleNamespace(category="software_development", id="coding", voice_profile=SimpleNamespace(key="elton"))
    monkeypatch.setattr(warm_call, "load_mates_config", lambda: [general, coding])
    monkeypatch.setattr(warm_call, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(warm_call_decisions, "_decision_config", Mock())
    service = SimpleNamespace(get_active_focus=AsyncMock(return_value=project_focus))
    monkeypatch.setattr(warm_call, "ProjectWriteAuthorizationService", Mock(return_value=service))
    factory = Mock(side_effect=lambda *_, **_options: SimpleNamespace(open=AsyncMock(), cancel=AsyncMock()))
    monkeypatch.setattr(warm_call, "create_realtime_call_provider", factory)
    owner = WarmCallSpeech(
        CallSpeechIdentity("user", "session", "chat", "0" * 32),
        cache=SimpleNamespace(get_user_vault_key_id=AsyncMock(return_value="key")),
        encryption=None, directus=None, secrets=None, chat_key="wrapped-key",
        account_language="en", selected_context={}, send=AsyncMock(),
    )
    owner._mailbox.open = AsyncMock()
    owner._mailbox.close = AsyncMock()
    try:
        await owner.open()
        expected = {("george", "en")}
        if project_focus:
            expected.add(("elton", "en"))
        assert owner._prepared_providers.keys() == expected
        prepared = tuple(owner._prepared_providers.values())
        await asyncio.gather(*(provider.opening for provider in prepared))
        for provider in prepared:
            provider.session.open.assert_awaited_once()
    finally:
        await owner.close()
    for provider in prepared:
        provider.session.cancel.assert_awaited_once()

# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("submitted,allowed", [
    ("Find the Berlin Zoo hours", True),
    ("Find the Berlin Zoo opening hours", False),
    ("Find the Berlin Zoo hours ", False),
    ("Visit https://example.com", False),
])
def test_call_scope_uses_only_exact_unsanitized_current_words(submitted, allowed):
    history = [
        {"role": "assistant", "content": "What would you like to find?"},
        {"role": "user", "content": submitted},
    ]
    assert (prepare_history(history, "Find the Berlin Zoo hours") is not None) == allowed


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("committed_version,can_start", [(None, False), (7, False), (8, True), (9, False)])
async def test_opening_waits_for_its_encrypted_admission_while_running_jev(monkeypatch, committed_version, can_start):
    safety_finished = asyncio.Event()

    async def decide(**_):
        safety_finished.set()
        return SimpleNamespace(mate_id="mate", language="en")

    monkeypatch.setattr(warm_call_decisions, "decide_call_opening", decide)
    owner = WarmCallSpeech(
        CallSpeechIdentity("user", "session", "chat", "0" * 32),
        cache=SimpleNamespace(), encryption=None, directus=None, secrets=None, chat_key="wrapped-key",
        account_language="en", selected_context={}, send=AsyncMock(),
    )
    start = AsyncMock(return_value=None)
    monkeypatch.setattr(owner, "start_turn", start)
    draft = asyncio.get_running_loop().create_future()
    draft.set_result(opening.VoiceOpening("You want the blue heading.", False, MERCURY))
    turn_id = "00000000-0000-4000-8000-000000000001"
    owner.final_transcript(turn_id, "Make the heading blue", draft)

    await owner._dispatch(turn_id, "admit", {
        "chat_key": "wrapped-key", "expected_version": 7, "utterance": "Make the heading blue",
        "history": [{"role": "user", "content": "Make the heading blue"}],
        "source_version": 1,
    })
    await asyncio.wait_for(safety_finished.wait(), timeout=0.5)
    await owner._dispatch("another-turn", "commit", {"version": 8})
    start.assert_not_awaited()
    await owner._dispatch(turn_id, "commit", {"version": committed_version})
    await owner._pending_opening[turn_id]
    assert start.await_count == int(can_start)


# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff
def test_fast_voice_cloud_default_and_operator_override(monkeypatch):
    monkeypatch.delenv("OPENMATES_FAST_VOICE_ENABLED", raising=False)
    monkeypatch.delenv("OPENMATES_FAST_VOICE_MODEL", raising=False)
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "self_host")
    assert fast_voice_model() is None
    monkeypatch.setenv("OPENMATES_FAST_VOICE_ENABLED", "1")
    assert fast_voice_model() == MERCURY
    monkeypatch.setenv("OPENMATES_FAST_VOICE_MODEL", "haiku")
    assert fast_voice_model() == HAIKU
    monkeypatch.delenv("OPENMATES_FAST_VOICE_ENABLED")
    monkeypatch.setenv("OPENMATES_DEPLOYMENT_MODE", "official_cloud")
    assert fast_voice_model() == HAIKU
    monkeypatch.setenv("OPENMATES_FAST_VOICE_ENABLED", "0")
    assert fast_voice_model() is None


@pytest.mark.parametrize("output", [
    "ALONE\nA factual answer.\nHANDOFF\nSorry, different route.",
    "HANDOFF\nYou’re asking about many more than twelve words here today in one long sentence.",
    "HANDOFF\n[Click here](https://example.org).",
    "HANDOFF\nYou want a menu. I made it.",
    "ALONE\nHello there",
])
# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff
def test_malformed_opening_is_discarded(output):
    assert opening._parse_draft(output, HAIKU) is None


# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff
def test_an_opening_a_little_over_eight_words_is_spoken():
    draft = opening._parse_draft("HANDOFF\nYou want to know why the sky is blue.\nEND", HAIKU)
    assert draft is not None and draft.text == "You want to know why the sky is blue."


@pytest.mark.parametrize("provider,model", [("anthropic", HAIKU), ("inception", MERCURY)])
# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,assistant-speech.safety.provider-after-approval
async def test_opening_reads_a_complete_first_sentence_without_waiting_for_provider_shutdown(provider, model):
    async def tokens():
        yield "HANDOFF\nYou want menu."
        yield "html to have a blue heading."
        yield "\nEND"
        raise AssertionError("The opening waited for the provider's end event")

    @asynccontextmanager
    async def anthropic_stream(**sent):
        # Thinking would spend the 48 tokens before the first spoken word.
        assert sent["max_tokens"] == 48 and sent["thinking"] == {"type": "disabled"}
        # The bare question makes the model answer it instead of writing the three lines.
        (message,) = sent["messages"]
        assert "<caller_words>\nMake the heading blue\n</caller_words>" in message["content"]
        yield SimpleNamespace(text_stream=tokens())

    async def mercury_stream(_):
        async for token in tokens():
            yield SimpleNamespace(choices=[{"delta": {"content": token}}])

    transport = SimpleNamespace(messages=SimpleNamespace(stream=anthropic_stream), stream=mercury_stream)
    raw = await opening._draft_direct(provider, model.split("/", 1)[1], "Make the heading blue", None, transport=transport)
    assert opening._parse_draft(raw, model) == opening.VoiceOpening("You want menu.html to have a blue heading.", False, model)


@pytest.mark.parametrize("verdict", [True, False, DecisionProviderUnavailable("missing Jev decision")])
# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff,assistant-speech.safety.provider-after-approval
async def test_draft_requires_policy_and_a_usable_jev_verdict(monkeypatch, verdict):
    text = "Change the heading's colour to blue; leave the body alone."
    request = SimpleNamespace(current_user_content=text, user_preferences={})
    monkeypatch.setattr(opening, "automatic_model_allowed_servers", lambda *args: {"anthropic"})
    monkeypatch.setattr(opening, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(opening, "require_active_voice_dispatch", AsyncMock(return_value=object()))
    direct = AsyncMock(return_value="HANDOFF\nYou want the heading blue.")
    monkeypatch.setattr(opening, "_draft_direct", direct)
    decision = AsyncMock(side_effect=verdict) if isinstance(verdict, Exception) else AsyncMock(return_value=verdict)
    monkeypatch.setattr(opening, "_opening_safety", decision)

    draft = await opening.draft_voice_opening(
        model=HAIKU, request=request, cache=object(), directus=object(), encryption=object(),
        secrets=None, task_id="test",
    )

    direct.assert_awaited_once_with("anthropic", "claude-haiku-5-5", text, None)
    decision.assert_awaited_once()
    assert (draft is not None) is (verdict is True)


@pytest.mark.parametrize("allow,skills,explicit,live,approved", [
    (True, [], False, True, True),
    (True, ["web-search"], False, True, False),
    (True, [], True, True, False),
    (True, [], False, False, False),
    (False, [], False, True, False),
])
# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff
async def test_solo_must_agree_with_the_normal_route(monkeypatch, allow, skills, explicit, live, approved):
    request = SimpleNamespace(chat_id="chat", message_id="turn", current_user_content="How are you today?",
                              active_focus_id=None, active_project_focus=None)
    preprocessing = SimpleNamespace(
        can_proceed=allow, routing_only=False, complexity="low", relevant_app_skills=skills,
        relevant_focus_modes=[], load_app_settings_and_memories=None, relevant_rules=None,
        relevant_workflows=None, relevant_related_work=None, requires_advice_disclaimer=None,
    )
    monkeypatch.setattr(opening, "require_active_voice_dispatch", AsyncMock(return_value=object() if live else None))
    draft = asyncio.get_running_loop().create_future()
    draft.set_result(opening.VoiceOpening("Doing well, thanks!", True, HAIKU))

    result = await opening.approved_voice_opening(
        draft_task=draft, request=request, preprocessing=preprocessing, cache=object(), explicit_route=explicit,
    )

    assert (result is not None) is approved


# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff
async def test_opening_withheld_while_current_project_safety_is_pending(monkeypatch):
    from backend.apps.ai.processing import warm_edit_safety

    monkeypatch.setattr(warm_edit_safety, "has_gate", lambda request: request.message_id == "turn")
    binding = AsyncMock()
    monkeypatch.setattr(opening, "require_active_voice_dispatch", binding)
    draft = asyncio.get_running_loop().create_future()
    draft.set_result(opening.VoiceOpening("You want the heading changed.", False, MERCURY))
    result = await opening.approved_voice_opening(
        draft_task=draft, request=SimpleNamespace(message_id="turn"),
        preprocessing=SimpleNamespace(can_proceed=True, routing_only=False),
        cache=object(), explicit_route=False,
    )
    assert result is None
    binding.assert_not_awaited()


# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("mercury_allowed,haiku_allowed,expected", [
    (True, True, HAIKU), (True, False, None), (False, True, HAIKU),
])
async def test_mercury_timeout_only_falls_back_to_an_allowed_provider(monkeypatch, mercury_allowed, haiku_allowed, expected):
    allowed = {MERCURY: mercury_allowed, HAIKU: haiku_allowed}
    monkeypatch.setattr(opening, "voice_provider_allowed", lambda model, _prefs: allowed[model])
    direct = AsyncMock(side_effect=(
        [TimeoutError(), "ALONE\nHello there!"] if mercury_allowed else ["ALONE\nHello there!"]
    ))
    monkeypatch.setattr(opening, "_draft_direct", direct)

    draft = await opening.draft_opening_text(MERCURY, "Hello", {}, None)

    assert (draft.model if draft else None) == expected
    assert [call.args[0] for call in direct.await_args_list] == [
        provider for provider, enabled in (("inception", mercury_allowed), ("anthropic", haiku_allowed)) if enabled
    ]


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("haiku_allowed", [True, False])
async def test_exact_transcript_replacement_does_not_restart_expired_mercury_budget(monkeypatch, haiku_allowed):
    direct = AsyncMock(return_value="ALONE\nHello there!")
    safety = AsyncMock(return_value=True)
    monkeypatch.setattr(opening, "voice_provider_allowed", lambda model, _: model == MERCURY or haiku_allowed)
    monkeypatch.setattr(opening, "_draft_direct", direct)
    monkeypatch.setattr(handoff, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(handoff, "_opening_safety", safety)

    draft = await handoff.prepare_call_opening(
        model=MERCURY, text="Hello there", preferences={}, secrets=None, billing=None,
        user_id="owner", user_hash="owner-hash", message_id="turn",
        mercury_deadline=asyncio.get_running_loop().time() - 0.1,
    )

    if haiku_allowed:
        assert draft == opening.VoiceOpening("Hello there!", True, HAIKU)
        direct.assert_awaited_once_with("anthropic", "claude-haiku-5-5", "Hello there", None)
        assert safety.await_args.args[1] == "Hello there"
    else:
        assert draft is None
        direct.assert_not_awaited()
        safety.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,assistant-speech.safety.provider-after-approval
@pytest.mark.parametrize("final,kind,jev", [
    (True, "create", True), (True, "create", False), (False, "create", True), (True, "delete", True),
])
async def test_exact_file_restatement_requires_matching_request_and_jev(monkeypatch, final, kind, jev):
    direct = AsyncMock(return_value=None)
    safety = AsyncMock(return_value=jev)
    monkeypatch.setattr(handoff, "draft_opening_text", direct)
    monkeypatch.setattr(handoff, "_opening_safety", safety)
    monkeypatch.setattr(handoff, "is_payment_enabled", lambda: False)
    text = f"{kind.title()} a file called menu.html in this Project."

    draft = await handoff.prepare_call_opening(
        model=MERCURY, text=text, preferences={}, secrets=None, billing=None,
        user_id="owner", user_hash="owner-hash", message_id="turn", exact_final=final,
    )

    direct.assert_awaited_once()
    if final and kind == "create":
        checked = safety.await_args.args
        assert checked[0] == opening.VoiceOpening("You want to create a file.", False, "local/file-request-restatement")
        assert checked[1] == text
        assert draft == (checked[0] if jev else None)
    else:
        safety.assert_not_awaited()
        assert draft is None


# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff,video-call.usage.provider-metering
@pytest.mark.parametrize("balance", [0, 1])
async def test_private_draft_starts_during_wallet_refresh_and_requires_funding(monkeypatch, balance):
    draft_started, finish_wallet = asyncio.Event(), asyncio.Event()

    async def draft(*args, **kwargs):
        draft_started.set()
        return opening.VoiceOpening("You want the blue heading.", False, MERCURY)

    async def read_wallet(**kwargs):
        await finish_wallet.wait()
        return balance

    safety = AsyncMock(return_value=True)
    monkeypatch.setattr(handoff, "is_payment_enabled", lambda: True)
    monkeypatch.setattr(handoff, "draft_opening_text", draft)
    monkeypatch.setattr(handoff, "_opening_safety", safety)
    prepare = asyncio.create_task(handoff.prepare_call_opening(
        model=MERCURY, text="Make the heading blue.", preferences={}, secrets=None,
        billing=SimpleNamespace(get_authoritative_personal_balance=read_wallet),
        user_id="owner", user_hash="owner-hash", message_id="turn",
    ))
    try:
        await asyncio.wait_for(draft_started.wait(), 1)
        assert not prepare.done()
        safety.assert_not_awaited()
    finally:
        finish_wallet.set()
    assert (await prepare is not None) == bool(balance)
    assert safety.await_count == balance


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,video-call.usage.provider-metering
@pytest.mark.parametrize("outcome", ["reserved", "unavailable", "refused"])
async def test_provisional_jev_reuses_the_existing_call_credit_hold(monkeypatch, outcome):
    safety = AsyncMock(return_value=True)
    wallet_read = AsyncMock()
    monkeypatch.setattr(handoff, "is_payment_enabled", lambda: True)
    monkeypatch.setattr(handoff, "draft_opening_text", AsyncMock(return_value=opening.VoiceOpening(
        "You want the blue heading.", False, MERCURY,
    )))
    monkeypatch.setattr(handoff, "_opening_safety", safety)
    hold = asyncio.get_running_loop().create_future()
    if outcome == "refused":
        hold.set_exception(HTTPException(status_code=402))
    else:
        hold.set_result(object() if outcome == "reserved" else None)

    draft = await handoff.prepare_call_opening(
        model=MERCURY, text="Make the heading blue.", preferences={}, secrets=None,
        billing=SimpleNamespace(get_authoritative_personal_balance=wallet_read),
        user_id="owner", user_hash="owner-hash", message_id="turn", credit_hold=hold,
    )

    wallet_read.assert_not_awaited()
    assert (draft is not None) == (outcome == "reserved")
    assert safety.await_count == int(outcome == "reserved")


# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("final,canonical,reused", [
    ("Make it green.", "Make it green.", False),
    ("Make it blue.", "Make it green.", False),
    ("Make it blue.", "Make it blue.", True),
])
async def test_provisional_opening_requires_exact_final_and_canonical_text(monkeypatch, final, canonical, reused):
    vault = AsyncMock(return_value={"ct": "ciphertext"})
    monkeypatch.setattr(handoff, "seal", vault)
    monkeypatch.setattr(handoff, "unseal", AsyncMock(side_effect=lambda *_: vault.await_args.args[-1]))
    monkeypatch.setattr(handoff, "require_active_voice_dispatch", AsyncMock(return_value=SimpleNamespace(spoken=True)))
    monkeypatch.setattr(handoff, "voice_provider_allowed", lambda *_: True)
    cache = SimpleNamespace(set=AsyncMock(return_value=True), delete=AsyncMock(), get=AsyncMock(return_value=None), get_and_delete=AsyncMock(
        return_value={"ct": "ciphertext"} if final == "Make it blue." else None,
    ))
    pending = asyncio.get_running_loop().create_future()
    pending.set_result(opening.VoiceOpening("You want it blue.", False, MERCURY))
    await handoff.transfer_call_opening(task=pending, provisional="Make it blue.", final=final,
        owner="owner", call_id="call", chat_id="chat", message_id="turn", cache=cache, encryption=None)
    request = SimpleNamespace(user_id="owner", voice_call_id="call", chat_id="chat", message_id="turn",
                              current_user_content=canonical, user_preferences={})
    draft = await handoff.take_call_opening(request, cache, None)

    assert vault.await_count == int(final == "Make it blue.")
    assert (draft is not None) == reused
