"""Voxtral realtime provider handshake, endpoint lifecycle and privacy boundary."""
from types import SimpleNamespace
import asyncio
import json

import aiohttp
import pytest

from backend.shared.providers import voxtral_voice as provider


class Socket:
    def __init__(self, *events):
        self.events = asyncio.Queue()
        self.sent = []
        self.closed = False
        for event in events:
            self.events.put_nowait(SimpleNamespace(type=aiohttp.WSMsgType.TEXT, data=json.dumps(event)))

    async def receive(self):
        return await self.events.get()

    async def send_json(self, event):
        self.sent.append(event)

    async def close(self):
        self.closed = True


class HTTP:
    def __init__(self, *sockets):
        self.sockets = iter(sockets)
        self.connections = []
        self.closed = False

    async def ws_connect(self, url, **kwargs):
        self.connections.append({"url": url, **kwargs})
        return next(self.sockets)

    async def close(self):
        self.closed = True


def speech_window(*events):
    return Socket({"type": "session.created"}, {"type": "session.updated"}, *events)


def open_transport(monkeypatch, *sockets, fast_endpoint=False):
    http = HTTP(*sockets)
    monkeypatch.setattr(provider.aiohttp, "ClientSession", lambda **_: http)
    return provider.VoxtralVoiceSession("server-secret", fast_endpoint=fast_endpoint), http


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.audio.complete-turn-admission
@pytest.mark.parametrize("fast_endpoint, delay, turn_detection", [
    (False, 480, {}),
    (True, 240, {"min_silence_ms": 320}),
])
async def test_first_audio_negotiates_voxtral_turn_detection_and_hints(monkeypatch, fast_endpoint, delay, turn_detection):
    socket = speech_window()
    session, http = open_transport(monkeypatch, socket, fast_endpoint=fast_endpoint)
    await session.open()
    await session.set_context_bias(["Kyiv"])
    assert not http.connections
    await session.send_audio("first-captured-frame")
    assert http.connections[0]["url"].endswith("?model=voxtral-mini-transcribe-realtime-3-0")
    assert http.connections[0]["headers"] == {"Authorization": "Bearer server-secret"}
    assert http.connections[0]["proxy"] is None
    assert socket.sent == [
        {"type": "session.update", "session": {
            "audio_format": {"encoding": "pcm_s16le", "sample_rate": 16000},
            "target_streaming_delay_ms": delay, "turn_detection": turn_detection, "context_bias": ["Kyiv"],
        }},
        {"type": "input_audio.append", "audio": "first-captured-frame"},
    ]
    await session.close()
    assert socket.closed and http.closed and session._key == ""


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("change_terms", [False, True])
async def test_first_window_can_warm_without_uploading_or_reusing_stale_context(monkeypatch, change_terms):
    now = 0.0
    monkeypatch.setattr(provider, "monotonic", lambda: now)
    warmed = speech_window()
    replacement = speech_window()
    session, http = open_transport(monkeypatch, warmed, replacement, fast_endpoint=True)
    await session.open()
    try:
        await session.prewarm_first_window()
        now = 7.0
        await session.end_audio()
        assert len(warmed.sent) == 1
        assert len(http.connections) == 1
        if change_terms:
            await session.set_context_bias(["Kyiv"])
            assert session._next_warmup is not None
            await session._next_warmup
            assert len(http.connections) == 2 and len(replacement.sent) == 1
        await session.send_audio("captured-frame")
        if change_terms:
            assert len(http.connections) == 2
            assert len(warmed.sent) == 1
            assert replacement.sent[0]["session"]["context_bias"] == ["Kyiv"]
            socket = replacement
        else:
            assert len(http.connections) == 1
            socket = warmed
        assert socket.sent[1] == {"type": "input_audio.append", "audio": "captured-frame"}
    finally:
        await session.close()
    assert warmed.closed


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.chat.fast-voice-handoff
async def test_fast_followup_prewarms_without_holding_the_final_transcript(monkeypatch):
    first = speech_window({"type": "transcription.done", "text": "Hello."})
    next_window = Socket({"type": "session.created"})
    session, http = open_transport(monkeypatch, first, next_window, fast_endpoint=True)
    await session.open()
    try:
        await session.send_audio("first-speech")
        await session.end_audio()
        assert await asyncio.wait_for(session.receive(), 1) == {"type": "transcription.text.delta", "text": "Hello."}
        assert await session.receive() == {"type": "turn.end", "drained_input_frame": 1}
        next_window.events.put_nowait(SimpleNamespace(type=aiohttp.WSMsgType.TEXT,
                                                      data=json.dumps({"type": "session.updated"})))
        await session._next_warmup
        assert len(http.connections) == 2 and len(next_window.sent) == 1
        await session.send_audio("user-followup")
        assert len(http.connections) == 2
        assert next_window.sent[1] == {"type": "input_audio.append", "audio": "user-followup"}
    finally:
        await session.close()
    assert first.closed and next_window.closed


# contract-test: supporting surface=gui.web assertions=video-call.chat.fast-voice-handoff,video-call.audio.complete-turn-admission
async def test_fast_voxtral_exposes_the_revised_full_transcript_before_drain(monkeypatch):
    first = speech_window({"type": "transcription.text.delta", "text": "Search Berlin."},
                          {"type": "transcription.done", "text": "Search Paris."})
    session, _ = open_transport(monkeypatch, first, speech_window(), fast_endpoint=True)
    await session.open()
    try:
        await session.send_audio("speech")
        await session.end_audio()
        assert await session.receive() == {"type": "transcription.text.delta", "text": "Search Berlin."}
        assert await session.receive() == {"type": "transcription.text.revision",
                                          "previous_text": "Search Berlin.", "text": "Search Paris."}
        assert await session.receive() == {"type": "turn.end", "drained_input_frame": 1}
    finally:
        await session.close()


# contract-test: supporting surface=gui.web assertions=video-call.lifecycle.recovery-and-billing,video-call.usage.provider-metering
async def test_quiet_parks_provider_without_pcm_and_resumes_the_same_logical_call(monkeypatch):
    first = speech_window({"type": "transcription.text.delta", "text": "Book for"},
                          {"type": "transcription.done", "text": "Book for two."})
    second = speech_window({"type": "turn.start"}, {"type": "transcription.text.delta", "text": "Thanks."})
    session, http = open_transport(monkeypatch, first, second)
    await session.open()
    await session.end_audio()
    assert not http.connections
    await session.send_audio("first-speech")
    await session.end_audio()
    await session.end_audio()
    assert await session.receive() == {"type": "transcription.text.delta", "text": "Book for"}
    assert await session.receive() == {"type": "transcription.text.delta", "text": " two."}
    assert await session.receive() == {"type": "turn.end", "drained_input_frame": 1}
    assert not http.closed
    idle_receive = asyncio.create_task(session.receive())
    await asyncio.sleep(0)
    assert first.closed and not idle_receive.done() and len(http.connections) == 1
    assert first.sent[1:] == [{"type": "input_audio.append", "audio": "first-speech"},
                             {"type": "input_audio.end"}]
    await session.send_audio("resumed-speech")
    assert await asyncio.wait_for(idle_receive, 1) == {"type": "turn.start"}
    assert await session.receive() == {"type": "transcription.text.delta", "text": "Thanks."}
    assert second.sent[0] == first.sent[0]
    assert second.sent[1:] == [{"type": "input_audio.append", "audio": "resumed-speech"}]
    await session.close()


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.audio.complete-turn-admission
async def test_final_words_and_next_speech_arrive_while_previous_socket_is_closing(monkeypatch):
    closing, release = asyncio.Event(), asyncio.Event()
    first = speech_window({"type": "transcription.done", "text": "A final word."})
    second = speech_window({"type": "turn.start"}, {"type": "transcription.done", "text": "Next."})
    session, http = open_transport(monkeypatch, first, second)

    async def slow_close():
        closing.set()
        await release.wait()
        first.closed = True

    monkeypatch.setattr(first, "close", slow_close)
    await session.open()
    try:
        await session.send_audio("first")
        await session.end_audio()
        final = await asyncio.wait_for(session.receive(), 0.5)
        assert final == {"type": "transcription.text.delta", "text": "A final word."}
        assert await session.receive() == {"type": "turn.end", "drained_input_frame": 1}
        await asyncio.wait_for(closing.wait(), 0.5)
        await session.send_audio("second")
        assert await asyncio.wait_for(session.receive(), 0.5) == {"type": "turn.start"}
        await session.end_audio()
        assert await asyncio.wait_for(session.receive(), 0.5) == {"type": "transcription.text.delta", "text": "Next."}
        assert await session.receive() == {"type": "turn.end", "drained_input_frame": 2}
        assert not first.closed
    finally:
        release.set()
        await session.close()
    assert first.closed and second.closed and http.closed


# contract-test: supporting surface=gui.web assertions=video-call.audio.complete-turn-admission,video-call.lifecycle.recovery-and-billing
async def test_speech_resuming_during_flush_keeps_events_in_audio_order(monkeypatch):
    first = speech_window({"type": "turn.end", "drained_input_frame": 42}, {"type": "transcription.text.delta", "text": "First."},
                          {"type": "transcription.done", "text": "First."})
    second = speech_window({"type": "turn.start"})
    session, _ = open_transport(monkeypatch, first, second)
    await session.open()
    await session.send_audio("first")
    await session.end_audio()
    await session.send_audio("second")
    events = [await session.receive() for _ in range(4)]
    assert [event["type"] for event in events] == ["turn.end", "transcription.text.delta", "turn.end", "turn.start"]
    assert "drained_input_frame" not in events[0] and events[2]["drained_input_frame"] == 1
    assert not second.closed
    await session.close()
    assert first.closed and second.closed


# contract-test: supporting surface=gui.web assertions=video-call.lifecycle.recovery-and-billing
@pytest.mark.parametrize("provider_notifies", [True, False])
async def test_provider_idle_expiry_is_recoverable_without_replaying_audio(monkeypatch, provider_notifies):
    if provider_notifies:
        first = speech_window({"type": "error", "error": {"code": 3804}})
    else:
        first = speech_window()
        monkeypatch.setattr(provider, "STREAM_RECEIVE_TIMEOUT", 0.01)

        async def stalled_close() -> None:
            first.closed = True
            await asyncio.Event().wait()

        monkeypatch.setattr(provider, "STREAM_CLOSE_TIMEOUT", 0.01)
        monkeypatch.setattr(first, "close", stalled_close)
    second = speech_window({"type": "turn.start"})
    session, http = open_transport(monkeypatch, first, second)
    await session.open()
    await session.send_audio("before-expiry")
    assert await session.receive() == {"type": "turn.end"}
    assert len(http.connections) == 1
    await session.send_audio("after-expiry")
    assert await session.receive() == {"type": "turn.start"}
    assert second.sent[1:] == [{"type": "input_audio.append", "audio": "after-expiry"}]
    await session.close()
    assert first.closed and second.closed


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.privacy
async def test_setup_failure_closes_socket_without_exposing_provider_text(monkeypatch):
    socket = Socket({"type": "error", "error": {"message": "PRIVATE PROVIDER DATA"}})
    session, http = open_transport(monkeypatch, socket)
    await session.open()
    with pytest.raises(RuntimeError) as error:
        await session.send_audio("frame")
    assert "PRIVATE" not in str(error.value) and socket.closed
    await session.close()
    assert http.closed


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.privacy
@pytest.mark.parametrize("code, expected", [(3804, 3804), (1234, 1234), (True, None),
                                           ("PRIVATE", None), (1000000, None), ({}, None)])
async def test_provider_errors_expose_only_safe_bounded_diagnostics(code, expected, caplog):
    socket = Socket({"type": "error", "error": {"code": code, "message": "PRIVATE USER TRANSCRIPT"}})
    try:
        with pytest.raises(provider.VoxtralVoiceError) as failure:
            await provider.VoxtralVoiceSession._read(socket)
        assert failure.value.provider_code == expected
        assert failure.value.provider_category == ("idle_timeout" if expected == 3804 else "provider_error")
        assert "PRIVATE" not in str(failure.value) + caplog.text
    finally:
        await socket.close()


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary
async def test_voxtral_speech_uses_the_scoped_proxy_without_changing_destination(monkeypatch):
    monkeypatch.setattr(provider, "isolated_voice_websocket_proxy", lambda: "http://runner-gateway:3128")
    socket = speech_window()
    session, http = open_transport(monkeypatch, socket)
    await session.open()
    try:
        await session.send_audio("synthetic-frame")
        assert http.connections[0]["url"].startswith(provider.VOXTRAL_VOICE_URL)
        assert http.connections[0]["proxy"] == "http://runner-gateway:3128"
    finally:
        await session.close()


class BrokenSendSocket(Socket):
    async def send_json(self, event):
        if event.get("type") == "input_audio.append":
            raise ConnectionResetError("transport reset")
        self.sent.append(event)


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.lifecycle.recovery-and-billing
async def test_failed_speech_window_is_replaced_and_the_call_continues(monkeypatch, caplog):
    first = speech_window({"type": "transcription.text.delta", "text": "Hello"},
                          {"type": "error", "error": {"code": 5000, "message": "PRIVATE"}})
    second = speech_window({"type": "turn.start"})
    session, http = open_transport(monkeypatch, first, second)
    await session.open()
    await session.send_audio("heard")
    assert await session.receive() == {"type": "transcription.text.delta", "text": "Hello"}
    # The words already heard still end the turn; the call is not torn down.
    assert await session.receive() == {"type": "turn.end", "drained_input_frame": 1, "recovered": True}
    await session.send_audio("next")
    assert await session.receive() == {"type": "turn.start"}
    assert len(http.connections) == 2
    assert "PRIVATE" not in caplog.text and "Hello" not in caplog.text
    # The failed window closes in the background; close() awaits those tasks.
    await session.close()
    assert first.closed and second.closed


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.lifecycle.recovery-and-billing
async def test_broken_send_moves_the_frame_to_a_fresh_window(monkeypatch):
    broken = Socket({"type": "session.created"}, {"type": "session.updated"})
    broken.__class__ = BrokenSendSocket
    fresh = speech_window({"type": "turn.start"})
    session, http = open_transport(monkeypatch, broken, fresh)
    await session.open()
    await session.send_audio("frame")
    assert fresh.sent[-1] == {"type": "input_audio.append", "audio": "frame"}
    assert len(http.connections) == 2
    await session.close()


# contract-test: supporting surface=gui.web assertions=video-call.provider.boundary,video-call.lifecycle.recovery-and-billing
async def test_repeated_window_failures_end_the_call_with_an_error(monkeypatch):
    monkeypatch.setattr(provider, "MAX_WINDOW_RECOVERIES", 1)
    failing = [speech_window({"type": "error", "error": {"code": 5000}}) for _ in range(2)]
    session, _ = open_transport(monkeypatch, *failing)
    await session.open()
    await session.send_audio("one")
    assert (await session.receive())["recovered"] is True
    await session.send_audio("two")
    with pytest.raises(provider.VoxtralVoiceError):
        await session.receive()
    await session.close()
