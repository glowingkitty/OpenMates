"""Calls whose speech the caller's device transcribes (Apple app, on-device Voz).

The device sends only text: no speech provider opens, audio is refused and no
transcription is billed, while endpointing and turn admission stay the same.
In-memory transport fixtures only (shared with test_voice_call_protocol.py).
"""
from __future__ import annotations

import asyncio
import base64
import json
import uuid
from unittest.mock import AsyncMock

import pytest

from backend.core.api.app.routes import voice_call as route
from backend.shared.providers.device_voice import DeviceTranscriptError, DeviceTranscriptionSession
from backend.tests import test_voice_call_protocol as protocol_tests
from backend.tests.test_voice_call_protocol import Socket

# Shared pytest fixtures, bound by name so pytest finds them in this module.
runtime = protocol_tests.runtime
_cleanup_authority_for_existing_flow_fixtures = protocol_tests._cleanup_authority_for_existing_flow_fixtures

AUTH = {"user_id": "owner", "session_hash": "session", "logical_session_id": "session"}


async def start_device_call(monkeypatch, *, fast: bool = False):
    opened = []

    async def no_server_provider(_socket):
        opened.append(True)
        raise AssertionError("A device transcription call must not open a speech provider")

    monkeypatch.setattr(route, "_provider", no_server_provider)
    monkeypatch.setattr(route, "fast_voice_model", (lambda: "inception/mercury-3") if fast else (lambda: None))
    socket = Socket()
    socket.push({"type": "start", "speech_output_transport": route.SPEECH_OUTPUT_TRANSPORT,
                 "chat_id": str(uuid.uuid4()), "startup_audio_allowance_ms": 0, "transcription": "device"})
    task = asyncio.create_task(route.voice_call(socket, AUTH))
    return socket, task, opened


async def stop(socket, task):
    if not task.done():
        socket.push({"type": "hangup"})
    await asyncio.wait_for(task, 2)


def say(socket, utterance, text, *, final=False, committed=""):
    socket.push({"type": "device_transcript", "utterance_id": utterance, "text": text,
                 "committed": committed, "final": final})


# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription,video-call.lifecycle.recovery-and-billing
async def test_device_call_opens_no_provider_and_is_not_billed_for_speech(runtime, monkeypatch):
    charge = AsyncMock()
    monkeypatch.setattr(route, "_charge_voice", charge)
    socket, task, opened = await start_device_call(monkeypatch)
    ready = await socket.event("ready")
    assert ready["provider"] == "device" and ready["transcription"] == "device"
    assert ready["billing_basis"] == "chat_usage"
    assert ready["rates"] == {"stt_credits_per_second": 0, "stt_credits_per_started_minute": 0}
    say(socket, "u1", "Book a table")
    say(socket, "u1", "Book a table for two.", final=True)
    final = await socket.until(lambda _: socket.finals())
    assert [event["text"] for event in final] == ["Book a table for two."]
    assert len(runtime.issued) == 1
    await stop(socket, task)
    assert not opened
    charge.assert_not_awaited()
    usage = [event for event in socket.sent if event["type"] == "usage"]
    assert all(event["stt_duration_seconds"] == 0 for event in usage)


# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription,video-call.privacy
async def test_device_call_refuses_audio(runtime, monkeypatch):
    socket, task, opened = await start_device_call(monkeypatch)
    await socket.event("ready")
    socket.push({"type": "mic_audio", "data": base64.b64encode(bytes(3200)).decode()})
    await asyncio.wait_for(task, 2)
    assert (await socket.event("error"))["code"] == "call_unavailable"
    assert not opened and not runtime.issued


# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription
async def test_server_call_refuses_device_transcripts(runtime):
    socket, _provider, task = await runtime.start()
    socket.push({"type": "device_transcript", "utterance_id": "u1", "text": "Hello", "committed": "", "final": True})
    await asyncio.wait_for(task, 2)
    assert (await socket.event("error"))["code"] == "call_unavailable"
    assert not socket.finals()


# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription,video-call.audio.complete-turn-admission
async def test_fast_device_revisions_reach_the_final_and_each_utterance_is_one_turn(runtime, monkeypatch):
    socket, task, _ = await start_device_call(monkeypatch, fast=True)
    await socket.event("ready")
    say(socket, "u1", "Search Berlin")
    await socket.event("transcript")
    say(socket, "u1", "Search Paris")
    say(socket, "u1", "Search Paris hotels.", final=True)
    await socket.until(lambda _: socket.finals())
    # A repeated final (client retry) does not submit again.
    say(socket, "u1", "Search Paris hotels.", final=True)
    say(socket, "u2", "Thanks.", final=True)
    await socket.until(lambda _: len(socket.finals()) == 2)
    assert [event["text"] for event in socket.finals()] == ["Search Paris hotels.", "Thanks."]
    assert runtime.completion_texts[0] == "Search Paris hotels."
    await stop(socket, task)


# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription
async def test_silent_device_utterance_creates_no_turn(runtime, monkeypatch):
    socket, task, _ = await start_device_call(monkeypatch)
    await socket.event("ready")
    say(socket, "u1", "", final=True)
    with pytest.raises(TimeoutError):
        await socket.until(lambda events: any(event["type"] == "transcript" for event in events), timeout=0.3)
    await stop(socket, task)
    assert not runtime.issued


@pytest.mark.parametrize("event", [
    {"utterance_id": "bad id!", "text": "x", "final": False},
    {"utterance_id": "u1", "text": 3, "final": False},
    {"utterance_id": "u1", "text": "x", "final": "yes"},
    {"utterance_id": "u1", "text": "x" * 8001, "final": False},
    {"utterance_id": "u1", "text": "ab", "committed": "abc", "final": False},
])
# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription
def test_malformed_device_transcripts_are_rejected(event):
    with pytest.raises(DeviceTranscriptError):
        DeviceTranscriptionSession(revisions=True).feed(event)


# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription
def test_device_updates_are_rate_limited():
    session = DeviceTranscriptionSession(revisions=True)
    with pytest.raises(DeviceTranscriptError):
        for index in range(50):
            session.feed({"utterance_id": "u1", "text": "word " * (index + 1), "final": False})


# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription
async def test_without_revisions_only_committed_words_stream_before_the_final():
    session = DeviceTranscriptionSession(revisions=False)
    session.feed({"utterance_id": "u1", "text": "Book a tab", "committed": "Book a", "final": False})
    session.feed({"utterance_id": "u1", "text": "Book a table", "committed": "Book a", "final": False})
    session.feed({"utterance_id": "u1", "text": "Book a table for two", "committed": "Book a table for two", "final": True})
    events = [await session.receive() for _ in range(4)]
    assert [event["type"] for event in events] == [
        "turn.start", "transcription.text.delta", "transcription.text.delta", "turn.end"]
    assert "".join(event.get("text", "") for event in events) == "Book a table for two"
    assert events[-1]["device_final"] is True


# contract-test: direct surface=rest_api assertions=video-call.audio.on-device-transcription
def test_transcription_mode_must_be_known():
    assert route._device_transcription(json.dumps({"transcription": "device"}))
    assert not route._device_transcription(json.dumps({}))
    with pytest.raises(ValueError):
        route._device_transcription(json.dumps({"transcription": "browser"}))
