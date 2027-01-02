"""Verify the short call opening may play before its turn save, and what happens when the save fails."""

import asyncio
from hashlib import sha256
import json
from pathlib import Path
import stat
import sys
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.assistant_speech import warm_call
from backend.apps.ai.assistant_speech.warm_call import CallSpeechIdentity, WarmCallSpeech
from backend.apps.ai.processing import voice_opening_handoff, warm_call_decisions
from backend.apps.ai.processing.fast_voice_opening import VoiceOpening
from backend.shared.python_utils.fast_voice_settings import call_engine_program
from backend.shared.python_utils.voice_call_admission import call_speech_task_id

TURN = "00000000-0000-4000-8000-000000000001"
CALL = "0" * 32
KEY = "chat-key"
UTTERANCE = "Make the heading blue."
OPENING = VoiceOpening("You want the blue heading.", False, "inception/mercury-3")


class Harness:
    """One warm call with every outside dependency replaced by a recording fake."""

    def __init__(self, monkeypatch, *, withheld=False):
        self.events: list[str] = []
        self.marks: list[str] = []
        self.speech = WarmCallSpeech(
            CallSpeechIdentity("owner", "session", "chat", CALL), cache=None, encryption=None, directus=None,
            secrets=None, chat_key=KEY, account_language="en", selected_context={}, send=AsyncMock(),
        )
        decision = None if withheld else SimpleNamespace(mate_id="mate", language="en")
        monkeypatch.setattr(warm_call_decisions, "decide_call_opening", AsyncMock(return_value=decision))
        monkeypatch.setattr(warm_call_decisions, "prepare_history", lambda history, text: history)
        monkeypatch.setattr(warm_call.turn_timeline, "bind_turn", lambda *_: None)
        monkeypatch.setattr(warm_call.turn_timeline, "mark", self.marks.append)

        async def enqueue(_segment):
            self.events.append("enqueued")

        track = SimpleNamespace(enqueue=enqueue, has_queued_speech=lambda: "enqueued" in self.events, cancel=AsyncMock())
        self.start_turn = AsyncMock(return_value=track)
        monkeypatch.setattr(self.speech, "start_turn", self.start_turn)
        self.record = AsyncMock(side_effect=lambda **_: self.events.append("recorded"))
        monkeypatch.setattr(warm_call, "record_call_prefix", self.record)
        monkeypatch.setattr(warm_call, "_PREFIX_RECORD_BACKOFF", 0)

    async def speak(self) -> None:
        draft = asyncio.get_running_loop().create_future()
        draft.set_result(OPENING)
        self.speech.final_transcript(TURN, UTTERANCE, draft)
        await self.speech._speak_opening(TURN, {
            "utterance": UTTERANCE, "chat_key": KEY, "expected_version": 4, "history": [], "source_version": 5,
        })

    def commit(self, version: int | None) -> None:
        self.speech._admission_receipt(TURN).set_result(version)


@pytest.fixture
def early(monkeypatch):
    monkeypatch.setenv("OPENMATES_FAST_VOICE_EARLY_OPENING", "1")


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_early_opening_speaks_before_the_turn_save_and_records_once(monkeypatch, early):
    harness = Harness(monkeypatch)
    # Speech and the heard prefix never wait for the turn save, so the main
    # answer's open is not held behind it either.
    await asyncio.wait_for(harness.speak(), 1)
    assert harness.events == ["enqueued", "recorded"]
    harness.commit(5)
    await asyncio.sleep(0.05)
    assert "voice_call_encrypted_admission_verified" in harness.marks
    assert "voice_call_opening_unsaved" not in harness.marks


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("version", [None, 9, "never"])
async def test_unconfirmed_turn_save_leaves_one_heard_sentence_and_no_second_opening(monkeypatch, early, version):
    # Worst case the owner accepted: the sentence was heard; the chat gets at
    # most that one recorded prefix (the worker keeps it instead of drafting
    # and speaking another opening), never a duplicate or broken message.
    monkeypatch.setattr(warm_call, "_EARLY_OPENING_RECEIPT_WAIT", 0.05)
    harness = Harness(monkeypatch)
    if version != "never":
        harness.commit(version)
    await harness.speak()
    await asyncio.sleep(0.15)
    assert harness.events == ["enqueued", "recorded"]
    assert harness.record.await_count == 1
    assert "voice_call_opening_unsaved" in harness.marks
    assert "voice_call_encrypted_admission_verified" not in harness.marks


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_early_opening_still_needs_the_safety_decision(monkeypatch, early):
    harness = Harness(monkeypatch, withheld=True)
    harness.commit(5)
    await harness.speak()
    assert harness.events == []
    harness.start_turn.assert_not_awaited()
    harness.record.assert_not_awaited()
    assert "voice_call_opening_jev_withheld" in harness.marks


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_without_the_flag_the_turn_save_still_gates_speech(monkeypatch):
    monkeypatch.delenv("OPENMATES_FAST_VOICE_EARLY_OPENING", raising=False)
    harness = Harness(monkeypatch)
    await harness.speak()
    assert harness.events == []
    assert "voice_call_opening_jev_unavailable" in harness.marks
    # The timed-out wait cancelled that receipt; a later attempt gets a fresh one.
    harness.speech._admission_receipts.clear()
    harness.commit(5)
    harness.speech._final.clear()
    await harness.speak()
    assert harness.events == ["enqueued", "recorded"]


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_transient_prefix_failure_is_retried_and_recorded_once(monkeypatch, early):
    harness = Harness(monkeypatch)
    calls = []

    async def flaky(**_):
        calls.append(1)
        if len(calls) == 1:
            raise OSError("store unavailable")
        harness.events.append("recorded")

    monkeypatch.setattr(warm_call, "record_call_prefix", flaky)
    harness.commit(5)
    await harness.speak()
    assert harness.events == ["enqueued", "recorded"]
    assert len(calls) == 2


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_prefix_failure_after_all_retries_never_raises_into_the_call(monkeypatch, early):
    harness = Harness(monkeypatch)
    harness.record.side_effect = OSError("store unavailable")
    harness.commit(5)
    await harness.speak()
    assert harness.record.await_count == warm_call._PREFIX_RECORD_ATTEMPTS
    assert "voice_call_opening_prefix_unsaved" in harness.marks


FAKE_ENGINE = f"""
import json, sys
def say(**event): print(json.dumps(event), flush=True)
def ask(name, turn, **args):
    say(ev="call", id=1, name=name, turn=turn, args=args or None)
    while (message := json.loads(sys.stdin.readline()))["op"] != "reply":
        waiting.append(message)
    return message["value"]
waiting, turn = [], "{TURN}"
while line := waiting or sys.stdin.readline():
    request = waiting.pop(0) if waiting else json.loads(line)
    if request["op"] == "admitted":
        words = request["admission"]["utterance"]
        if "crash" in words:
            sys.exit(1)
        if "silent" in words:
            continue
        heard = (not request["admission"]["special"] and ask("safe", turn, utterance=words, text="Blue it is.") is True
                 and ask("track", turn, mate_id="mate", language="en", source_version=5, text="Blue it is.") is True
                 and ask("record", turn, utterance=words, text="Blue it is.", model="anthropic/claude-haiku-5-5",
                         first=True, answer=dict(state="pending", usage=None, suggestion=None)) is True)
        say(ev="verdict", turn=turn, spoken=heard)
        if heard:
            ask("speak", turn, text="Blue it is. ", done=False)
    elif request["op"] == "saved":
        say(ev="mark", turn=turn, name="engine_told_unsaved", ago=0)
    elif request["op"] == "hangup":
        break
"""


class Store:
    """In-memory cache with the operations the handover uses."""

    def __init__(self):
        self.values = {}

        async def client():
            return self

        self._client = client

    @property
    def client(self):
        return self._client()

    async def set(self, key, value, ttl=None, ex=None, nx=False):
        if nx and key in self.values:
            return None
        self.values[key] = value
        return True

    async def get(self, key):
        value = self.values.get(key)
        return json.loads(value) if isinstance(value, str) and value.startswith("{") else value


@pytest.fixture
def store(monkeypatch):
    async def seal(_cache, _encryption, owner, body):
        return {"ct": json.dumps([owner, body])}

    async def unseal(_cache, _encryption, owner, data):
        sealed_for, body = json.loads(data["ct"])
        if sealed_for != owner:
            raise ValueError("wrong owner")
        return body

    monkeypatch.setattr(voice_opening_handoff, "seal", seal)
    monkeypatch.setattr(voice_opening_handoff, "unseal", unseal)
    marked = Store()
    marked.values[f"voice:engine-call:{CALL}"] = True
    return marked


async def with_engine(harness, monkeypatch, tmp_path, *, safe=True):
    script, path = tmp_path / "engine.py", tmp_path / "engine"
    script.write_text(FAKE_ENGINE)
    # The engine starts with an empty environment, where a relocated Python misses its own library.
    path.write_text(f'#!/bin/sh\nLD_LIBRARY_PATH="{sys.base_prefix}/lib" exec "{sys.executable}" -I "{script}"\n')
    path.chmod(path.stat().st_mode | stat.S_IXUSR)
    harness.speech._cache = SimpleNamespace(
        get_user_by_id=AsyncMock(return_value={}), set=AsyncMock(return_value=True))
    monkeypatch.setattr(warm_call, "is_payment_enabled", lambda: False)
    monkeypatch.setattr(warm_call, "call_engine_setup", AsyncMock(return_value={"models": [], "prompt": {}}))
    monkeypatch.setattr(warm_call, "evaluate_safety_decision", AsyncMock(return_value=safe))
    harness.record.side_effect = lambda **_: harness.events.append("recorded") or True
    await harness.speech.open_engine(str(path), config=None, restrictions={})


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_the_engine_answer_replaces_the_opening(monkeypatch, early, tmp_path):
    harness = Harness(monkeypatch)
    await with_engine(harness, monkeypatch, tmp_path)
    harness.commit(5)
    await harness.speak()
    async with asyncio.timeout(3):
        while len(harness.events) < 2:
            await asyncio.sleep(0.01)
    # The sealed copy that claims the turn comes before any sound, and no opening follows.
    assert harness.events == ["recorded", "enqueued"]
    assert harness.record.await_args.kwargs["first"] is True
    assert harness.start_turn.await_args.kwargs["require_funded"] is True


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("case", ["unsafe", "crash", "special", "no credit"])
async def test_without_an_engine_answer_the_present_way_speaks(monkeypatch, early, tmp_path, case):
    harness = Harness(monkeypatch)
    await with_engine(harness, monkeypatch, tmp_path, safe=case != "unsafe")
    harness.commit(5)
    if case == "no credit":
        harness.start_turn.side_effect = [None, harness.start_turn.return_value]
    if case == "special":
        harness.speech._selected_focus = "focus"
    if case == "crash":
        monkeypatch.setattr(sys.modules[__name__], "UTTERANCE", "crash")
    await asyncio.wait_for(harness.speak(), 3)
    assert harness.events == ["enqueued", "recorded"]
    assert harness.record.await_args.kwargs["opening"] == OPENING


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_an_unsaved_question_stops_the_engine_answer(monkeypatch, early, tmp_path):
    harness = Harness(monkeypatch)
    harness.start_turn.return_value.cancel = AsyncMock(side_effect=lambda: harness.events.append("cancelled"))
    marks = []
    monkeypatch.setattr(warm_call.turn_timeline, "mark", lambda name, **_: marks.append(name))
    await with_engine(harness, monkeypatch, tmp_path)
    harness.commit(None)
    await harness.speak()
    async with asyncio.timeout(3):
        while "engine_told_unsaved" not in marks:
            await asyncio.sleep(0.01)
    assert "cancelled" in harness.events


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_a_silent_engine_loses_the_turn_and_the_present_way_speaks(monkeypatch, early, tmp_path):
    harness = Harness(monkeypatch)
    monkeypatch.setattr(sys.modules[__name__], "UTTERANCE", "silent")
    monkeypatch.setattr(warm_call, "_ENGINE_VERDICT_WAIT", 0.2)
    monkeypatch.setattr(warm_call, "_ENGINE_EXIT_WAIT", 0.2)
    await with_engine(harness, monkeypatch, tmp_path)
    engine = harness.speech._engine
    harness.commit(5)
    await asyncio.wait_for(harness.speak(), 3)
    assert harness.events == ["enqueued", "recorded"]
    # An engine that wakes up late may neither claim nor speak the turn, and later turns skip it.
    assert not await harness.speech._engine_record(TURN, utterance=UTTERANCE, text="Late.", model="m", first=True,
                                                   answer={"state": "pending"})
    assert not await harness.speech._engine_track(TURN, mate_id="mate", language="en", source_version=5,
                                                    text="Blue it is.")
    assert harness.events == ["enqueued", "recorded"] and harness.speech._engine_silent
    await harness.speech._end_engine(engine)
    assert await asyncio.wait_for(engine.wait(), 3) != 0


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("claimed", [True, False])
async def test_the_time_limit_waits_for_a_claim_that_is_being_written(monkeypatch, early, tmp_path, claimed):
    harness = Harness(monkeypatch)
    monkeypatch.setattr(warm_call, "_ENGINE_VERDICT_WAIT", 0.5)
    await with_engine(harness, monkeypatch, tmp_path)
    writing, finish = asyncio.Event(), asyncio.Event()

    async def record(**fields):
        if fields.get("first"):
            writing.set()
            await finish.wait()
            return claimed
        harness.events.append("recorded")
        return True

    harness.record.side_effect = record
    harness.commit(5)
    turn = asyncio.create_task(harness.speak())
    await asyncio.wait_for(writing.wait(), 3)
    await asyncio.sleep(0.7)
    assert not harness.events and not turn.done()
    finish.set()
    await asyncio.wait_for(turn, 3)
    async with asyncio.timeout(3):
        while not harness.events:
            await asyncio.sleep(0.01)
    # One voice: the engine's sentence, or the present way's sentence with its own record.
    assert harness.events == (["enqueued"] if claimed else ["enqueued", "recorded"])


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_without_the_setting_no_engine_starts_and_the_worker_claims_nothing(monkeypatch, early, store):
    monkeypatch.delenv("OPENMATES_FAST_VOICE_DIRECT_ANSWER", raising=False)
    monkeypatch.delenv("OPENMATES_FAST_VOICE_DIRECT_ACCOUNTS", raising=False)
    monkeypatch.setenv("OPENMATES_VOICE_ENGINE_PATH", sys.executable)
    start = AsyncMock()
    monkeypatch.setattr(warm_call.asyncio, "create_subprocess_exec", start)
    harness = Harness(monkeypatch)
    harness.speech._cache = store
    store.values.clear()
    await harness.speech.open_engine(call_engine_program("owner"), config=None, restrictions={})
    harness.commit(5)
    await harness.speak()
    assert harness.events == ["enqueued", "recorded"]
    assert await voice_opening_handoff.read_call_prefix(store, None, request(), TASK) is None
    start.assert_not_awaited()
    assert store.values == {}


# contract-test: supporting surface=rest_api assertions=video-call.chat.answer-picture
async def test_the_engine_writes_pictures_only_where_wanted_and_hands_them_over_for_the_answer(monkeypatch, early, tmp_path):
    harness = Harness(monkeypatch)
    handed = AsyncMock(return_value=True)
    monkeypatch.setattr(warm_call, "written_picture", handed)
    told = []
    monkeypatch.setattr(harness.speech, "tell_engine", lambda operation, **fields: told.append((operation, fields)))
    await with_engine(harness, monkeypatch, tmp_path)
    assert told[0] == ("open", {"setup": {"models": [], "prompt": {"pictures": True}}})
    assert await harness.speech._engine_picture(TURN, data={"template": "fact"})
    assert [(call.args, call.kwargs) for call in handed.await_args_list] == [
        ((harness.speech.identity.user_id,), {}),
        ((harness.speech.identity.user_id,), {"answer_id": TASK, "picture": {"template": "fact"}})]


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_the_worker_follows_the_mark_of_the_call_and_not_its_own_setting(monkeypatch, store):
    # Only the API has the setting. Still exactly one of the two gets the turn.
    monkeypatch.delenv("OPENMATES_FAST_VOICE_DIRECT_ANSWER", raising=False)
    monkeypatch.delenv("OPENMATES_FAST_VOICE_DIRECT_ACCOUNTS", raising=False)
    store.values.clear()
    await voice_opening_handoff.mark_engine_call(store, CALL)
    assert await voice_opening_handoff.read_call_prefix(store, None, request(), TASK) is None
    assert not await record(store, first=True)


TASK = call_speech_task_id(TURN)
ANSWER = {"state": "done", "suggestion": "Why?", "usage": {
    "server": "anthropic", "server_model": "claude-haiku-5-5",
    "fields": {"input_tokens": 12, "output_tokens": 9, "total_tokens": 21, "cache_read_input_tokens": 3000}}}


def request(content=UTTERANCE, user="owner"):
    return SimpleNamespace(user_id=user, chat_id="chat", message_id=TURN, current_user_content=content,
                           voice_call_id=CALL)


async def record(store, state="done", first=False, text="Blue it is. Done."):
    return await voice_opening_handoff.record_call_prefix(
        cache=store, encryption=None, user_id="owner", chat_id="chat", message_id=TURN, task_id=TASK,
        utterance=UTTERANCE, first=first,
        opening=VoiceOpening(text, state == "done", "anthropic/claude-haiku-5-5", {**ANSWER, "state": state}))


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_only_the_same_turn_of_the_same_owner_gets_the_answer(store):
    assert await record(store, first=True)
    assert await voice_opening_handoff.call_answers(store, TASK)
    assert (await voice_opening_handoff.read_call_prefix(store, None, request(), TASK)).text == "Blue it is. Done."
    for other in (request("Another question"), request(user="somebody else")):
        assert await voice_opening_handoff.read_call_prefix(store, None, other, TASK) is None
    assert await voice_opening_handoff.read_call_prefix(store, None, request(), "0" * 64) is None


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_a_worker_that_was_first_keeps_the_turn(store):
    assert await voice_opening_handoff.read_call_prefix(store, None, request(), TASK) is None
    assert not await record(store, first=True)
    assert not await voice_opening_handoff.call_answers(store, TASK)


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_the_worker_waits_for_the_whole_answer_and_continues_a_broken_one(store, monkeypatch):
    await record(store, "pending", first=True, text="Blue it is. ")
    waiting = asyncio.create_task(voice_opening_handoff.read_call_prefix(store, None, request(), TASK))
    await asyncio.sleep(0.1)
    assert not waiting.done()
    await record(store)
    assert (await waiting).text == "Blue it is. Done." and waiting.result().alone
    monkeypatch.setattr(voice_opening_handoff, "CALL_ANSWER_STALLED_SECONDS", 0.05)
    for state in ("pending", "aborted", "handed"):
        await record(store, state)
        assert (await voice_opening_handoff.read_call_prefix(store, None, request(), TASK)).alone is False


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_a_spoken_answer_is_billed_once_with_its_own_route():
    from backend.core.api.app.utils.config_manager import config_manager

    opening = VoiceOpening("Blue it is.", True, "anthropic/claude-haiku-5-5", ANSWER)
    suggestion, summary, usage = voice_opening_handoff.answer_report(opening, config_manager, cache_pricing_enabled=True)
    assert suggestion["suggested_followup_message"] == "Why?"
    assert summary["__cumulative_llm_usage__"] is True
    assert (usage.input_tokens, usage.output_tokens, usage.cache_read_input_tokens) == (12, 9, 3000)
    assert usage._normalized_llm_usage.model_id == "anthropic/claude-haiku-5-5"
    luna = {**ANSWER, "usage": {"server": "openai", "server_model": "gpt-6-luna", "fields": {
        "input_tokens": 3100, "output_tokens": 9, "total_tokens": 3109, "cache_read_input_tokens": 3000,
        "cache_creation_input_tokens": 0, "reasoning_tokens": 0, "inference_host": "openai"}}}
    _, _, usage = voice_opening_handoff.answer_report(
        VoiceOpening("Blue it is.", True, "openai/gpt-6-luna", luna), config_manager, cache_pricing_enabled=True)
    assert usage._normalized_llm_usage.model_id == "openai/gpt-6-luna"


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,ai-model-routing.preferences.voice-call-model
async def test_the_engine_gets_the_chosen_call_model_first_and_only_permitted_ones():
    from types import SimpleNamespace
    import yaml
    from backend.apps.ai.assistant_speech.voice_context import call_engine_setup

    providers = Path(__file__).resolve().parents[1] / "providers"
    config = SimpleNamespace(
        get_provider_config=lambda name: yaml.safe_load((providers / f"{name}.yml").read_text()))

    async def models(**preferences):
        setup = await call_engine_setup(
            chat_id="chat", category=None, language="de-DE", preferences=preferences, config=config,
            cache=SimpleNamespace(get_discovered_apps_metadata=AsyncMock(return_value={})),
            secrets=SimpleNamespace(get_secret=AsyncMock(return_value=None)))
        assert setup["prompt"]["starts"][setup["language"]]
        return [model["id"] for model in setup["models"]]

    luna, haiku = "openai/gpt-6-luna", "anthropic/claude-haiku-5-5"
    assert await models() == [luna, haiku]
    assert await models(default_ai_model_voice_call=haiku) == [haiku, luna]
    assert await models(disabled_ai_providers=["openai"]) == [haiku]


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_identical_conversations_of_a_call_share_one_decision(monkeypatch):
    asked = []

    async def evaluate(**kwargs):
        asked.append(set(kwargs["questions"]))
        return SimpleNamespace(answers=dict.fromkeys(kwargs["questions"]))

    monkeypatch.setattr(warm_call_decisions, "evaluate_jev_decisions", evaluate)
    monkeypatch.setattr(warm_call_decisions, "call_jev_http_client", lambda: None)
    monkeypatch.setattr(warm_call_decisions, "noul_value", lambda *_: 2.0)
    memo = {}

    async def decide(**extra):
        return await warm_call_decisions.decide_call_opening(
            history=[{"role": "user", "content": UTTERANCE}], previous_category=None, mates_by_category={"m": "mate"},
            language="en", wellbeing_scores=None, secrets=None, telemetry_id=TURN, memo=memo, **extra)

    # Scores out of range still refuse the turn, with and without the engine's questions.
    assert await decide(extra={"complexity": None, "direct_needs_tools": {"type": "noul", "instructions": "x"}}) is None
    assert await decide() is None
    assert len(asked) == 1 and {"complexity", "direct_needs_tools"} <= asked[0]
    await decide(extra=None)
    memo.clear()
    await decide()
    assert "direct_needs_tools" not in asked[1]


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
def test_the_engine_is_off_unless_the_account_is_listed(monkeypatch):
    monkeypatch.setenv("OPENMATES_VOICE_ENGINE_PATH", sys.executable)
    monkeypatch.delenv("OPENMATES_FAST_VOICE_DIRECT_ANSWER", raising=False)
    monkeypatch.delenv("OPENMATES_FAST_VOICE_DIRECT_ACCOUNTS", raising=False)
    assert call_engine_program("owner") is None
    monkeypatch.setenv("OPENMATES_FAST_VOICE_DIRECT_ACCOUNTS", sha256(b"owner").hexdigest())
    assert call_engine_program("owner") and call_engine_program("other") is None


class Voice:
    """A provider session that notes what it was asked to voice and whether it was thrown away."""

    def __init__(self, error=None):
        self.ahead, self.cancelled, self.error = [], False, error

    async def begin_ahead(self, text):
        self.ahead.append(text)
        if self.error:
            raise self.error

    async def cancel(self):
        self.cancelled = True


def with_voice(harness, monkeypatch, *, error=None):
    speech, voice = harness.speech, Voice(error)
    monkeypatch.setattr(warm_call, "is_payment_enabled", lambda: False)
    opening = asyncio.get_running_loop().create_future()
    opening.set_result(None)
    speech._profiles["mate"] = "profile"
    speech._prepared_providers["profile", "en"] = warm_call._PreparedProvider(voice, opening, warm_call.monotonic())
    speech._verdicts[TURN] = asyncio.get_running_loop().create_future()
    return speech, voice


CLAUSE = {"mate_id": "mate", "language": "en", "text": "Blue it is."}


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_a_clause_voiced_during_its_check_is_used_for_exactly_that_clause(monkeypatch):
    harness = Harness(monkeypatch)
    speech, voice = with_voice(harness, monkeypatch)
    assert await speech._engine_voice_ahead(TURN, **CLAUSE) is True
    harness.start_turn.assert_not_awaited()
    harness.start_turn.return_value.uses = lambda session: session is voice
    assert await speech._engine_track(TURN, source_version=5, **CLAUSE) is True
    assert harness.start_turn.await_args.kwargs["voiced"] is voice
    assert voice.ahead == ["Blue it is. "] and not voice.cancelled


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("case", ["refused", "other words", "other voice", "provider failed", "no track"])
async def test_an_unapproved_or_different_clause_throws_its_sound_away(monkeypatch, case):
    harness = Harness(monkeypatch)
    speech, voice = with_voice(harness, monkeypatch, error=OSError() if case == "provider failed" else None)
    assert await speech._engine_voice_ahead(TURN, **CLAUSE) is True
    if case == "refused":
        speech._settle(TURN, False)
        assert await speech._engine_track(TURN, source_version=5, **CLAUSE) is False
    else:
        changed = {"other words": {"text": "Red it is."}, "other voice": {"language": "de"}}.get(case, {})
        if case == "no track":
            harness.start_turn.return_value = None
        await speech._engine_track(TURN, source_version=5, **CLAUSE | changed)
        assert (harness.start_turn.await_args.kwargs["voiced"] is voice) == (case == "no track")
    await asyncio.gather(*speech._retired_providers)
    assert voice.cancelled and not speech._voices_ahead


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("funding", ["missing", "pending", "refused"])
async def test_nothing_is_voiced_ahead_without_credit(monkeypatch, funding):
    harness = Harness(monkeypatch)
    speech, voice = with_voice(harness, monkeypatch)
    monkeypatch.setattr(warm_call, "is_payment_enabled", lambda: True)
    if funding != "missing":
        speech._funding = asyncio.get_running_loop().create_future()
    if funding == "refused":
        speech._funding.set_result(None)
    assert await speech._engine_voice_ahead(TURN, **CLAUSE) is False
    assert voice.ahead == []


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("case", ["worker was first", "time limit while the voice is taken"])
async def test_the_present_way_gets_a_fresh_voice_when_the_engine_gives_the_turn_back(monkeypatch, case):
    """A voice that already holds the engine's clause accepts no other words, so the turn would stay silent."""
    harness = Harness(monkeypatch)
    speech, voice = with_voice(harness, monkeypatch)
    tracks, late = [], case != "worker was first"

    class Track:
        def __init__(self, *, prepared_provider, **_):
            self.provider, self.cancelled = prepared_provider, False
            tracks.append(self)

        def prewarm(self):
            pass

        def uses(self, session):
            return self.provider is session

        async def enqueue(self, _segment):
            raise AssertionError("nothing is spoken here")

        def has_queued_speech(self):
            return False

        async def cancel(self):
            self.cancelled = True
            await self.provider.cancel()

    async def active(*_, **__):
        if late and not tracks:
            await asyncio.sleep(0.1)
        return SimpleNamespace(state="active", spoken=True)

    async def engine():
        assert await speech._engine_voice_ahead(TURN, **CLAUSE)
        taken = await speech._engine_track(TURN, source_version=5, **CLAUSE)
        assert taken is not late
        speech._settle(TURN, False)

    work = []
    monkeypatch.setattr(speech, "start_turn", warm_call.WarmCallSpeech.start_turn.__get__(speech))
    monkeypatch.setattr(warm_call, "require_active_call", active)
    monkeypatch.setattr(warm_call, "create_realtime_speech_turn", Track)
    monkeypatch.setattr(warm_call, "_ENGINE_VERDICT_WAIT", 0.05 if late else 1)
    monkeypatch.setattr(speech, "_prepare_provider", lambda profile, language: speech._prepared_providers.update({
        (profile, language): warm_call._PreparedProvider(Voice(), voice_ready, warm_call.monotonic())}))
    voice_ready = asyncio.get_running_loop().create_future()
    voice_ready.set_result(None)
    monkeypatch.setattr(speech, "tell_engine", lambda operation, **_: (
        work.append(asyncio.create_task(engine())) if operation == "admitted" else None))

    assert not await speech._engine_answers(TURN, {"utterance": UTTERANCE, "history": [], "source_version": 5}, 4)
    await asyncio.gather(*work)
    track = await speech.start_turn(TURN, assistant_id=warm_call.call_speech_task_id(TURN), mate_id="mate",
                                    language="en", source_version=5)
    assert voice.cancelled and not track.uses(voice) and not track.cancelled
