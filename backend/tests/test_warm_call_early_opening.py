"""Verify the short call opening may play before its turn save, and what happens when the save fails."""

import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.assistant_speech import warm_call
from backend.apps.ai.assistant_speech.warm_call import CallSpeechIdentity, WarmCallSpeech
from backend.apps.ai.processing import warm_call_decisions
from backend.apps.ai.processing.fast_voice_opening import VoiceOpening

TURN = "00000000-0000-4000-8000-000000000001"
KEY = "chat-key"
UTTERANCE = "Make the heading blue."
OPENING = VoiceOpening("You want the blue heading.", False, "inception/mercury-3")


class Harness:
    """One warm call with every outside dependency replaced by a recording fake."""

    def __init__(self, monkeypatch, *, withheld=False):
        self.events: list[str] = []
        self.marks: list[str] = []
        self.speech = WarmCallSpeech(
            CallSpeechIdentity("owner", "session", "chat", "0" * 32), cache=None, encryption=None, directus=None,
            secrets=None, chat_key=KEY, account_language="en", selected_context={}, send=AsyncMock(),
        )
        decision = None if withheld else SimpleNamespace(mate_id="mate", language="en")
        monkeypatch.setattr(warm_call_decisions, "decide_call_opening", AsyncMock(return_value=decision))
        monkeypatch.setattr(warm_call_decisions, "prepare_history", lambda history, text: history)
        monkeypatch.setattr(warm_call.turn_timeline, "bind_turn", lambda *_: None)
        monkeypatch.setattr(warm_call.turn_timeline, "mark", self.marks.append)

        async def enqueue(_segment):
            self.events.append("enqueued")

        track = SimpleNamespace(enqueue=enqueue, has_queued_speech=lambda: "enqueued" in self.events)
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
