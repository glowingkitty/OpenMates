"""Live-call speech provider order, failover and Mate voices."""
import asyncio
from types import SimpleNamespace

import pytest

from backend.apps.audio.assistant_speech import speech_failover, speech_providers
from backend.apps.audio.assistant_speech.voice_profiles import ASSISTANT_VOICE_PROVIDER_IDS
from backend.shared.providers.assemblyai.realtime import (
    AssemblyAIRealtimeEvent, AssemblyAIRealtimeSession, LeadingQuiet)


class ProviderError(RuntimeError):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class FakeSession:
    """Voices each flush, unless told to fail or stay silent."""

    def __init__(self, name, *, open_error=None, flush_error=None, silent=False):
        self.name, self.open_error, self.flush_error, self.silent = name, open_error, flush_error, silent
        self.texts, self.events, self.cancelled = [], asyncio.Queue(), False

    async def open(self):
        if self.open_error:
            raise ProviderError(self.open_error)

    async def append_text(self, text):
        self.texts.append(text)

    async def flush(self):
        if self.flush_error:
            self.events.put_nowait(ProviderError(self.flush_error))
        elif not self.silent:
            self.events.put_nowait(SimpleNamespace(audio_bytes=self.name.encode(), alignment=None, final=False))

    async def finish_input(self):
        if not self.silent and not self.flush_error:
            self.events.put_nowait(SimpleNamespace(audio_bytes=b"", alignment=None, final=True))

    async def audio_events(self):
        while True:
            event = await self.events.get()
            if isinstance(event, Exception):
                raise event
            yield event

    async def cancel(self):
        self.cancelled = True


@pytest.fixture(autouse=True)
def no_cooldowns():
    speech_failover._cooldown_until.clear()
    yield
    speech_failover._cooldown_until.clear()


async def speak(primary, fallback, text="Hello there. "):
    turn = speech_failover.FailoverSpeechSession(
        [("elevenlabs", lambda: primary), ("assemblyai", lambda: fallback)], first_audio_timeout=0.3)
    await turn.open()
    await turn.append_text(text)
    await turn.flush()
    await turn.finish_input()
    audio = []
    async with asyncio.timeout(5):
        async for event in turn.audio_events():
            audio.append(event.audio_bytes)
    return turn, b"".join(audio)


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
@pytest.mark.parametrize("failure", [
    {"open_error": "handshake_failed"}, {"flush_error": "quota_exceeded"}, {"silent": True},
])
async def test_fallback_voices_the_same_text_when_the_primary_fails(failure):
    primary, fallback = FakeSession("first", **failure), FakeSession("second")
    turn, audio = await speak(primary, fallback)
    assert audio == b"second" and fallback.texts == ["Hello there. "]
    assert turn.submitted_characters == len("Hello there. ")
    assert primary.cancelled


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
async def test_healthy_primary_is_used_alone_and_quota_demotes_it_for_later_turns():
    primary, fallback = FakeSession("first"), FakeSession("second")
    _, audio = await speak(primary, fallback)
    assert audio == b"first" and not fallback.texts
    await speak(FakeSession("first", flush_error="quota_exceeded"), FakeSession("second"))
    later_primary = FakeSession("first")
    _, audio = await speak(later_primary, FakeSession("second"))
    assert audio == b"second" and not later_primary.texts


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
async def test_every_provider_failing_is_reported():
    with pytest.raises(speech_failover.SpeechFailoverError):
        await speak(FakeSession("a", open_error="handshake_failed"), FakeSession("b", open_error="handshake_failed"))


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
async def test_first_provider_pcm_time_survives_the_failover_event_adapter():
    provider = FakeSession("assemblyai")
    provider.events.put_nowait(AssemblyAIRealtimeEvent(audio_bytes=b"audio", first_pcm_at_ms=123))
    provider.events.put_nowait(AssemblyAIRealtimeEvent(final=True))
    turn = speech_failover.FailoverSpeechSession([("assemblyai", lambda: provider)])
    observed = [event async for event in turn.audio_events()]
    assert [event.first_pcm_at_ms for event in observed] == [123, None]


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
def test_order_is_configurable_and_every_mate_has_matching_voices(monkeypatch):
    monkeypatch.delenv(speech_providers.PROVIDER_ORDER_ENV, raising=False)
    assert speech_providers.provider_order() == ("assemblyai", "elevenlabs")
    monkeypatch.setenv(speech_providers.PROVIDER_ORDER_ENV, "elevenlabs,assemblyai")
    assert speech_providers.provider_order() == ("elevenlabs", "assemblyai")
    for key in ASSISTANT_VOICE_PROVIDER_IDS:
        assert speech_providers.assemblyai_voice(key, "de-DE")[1] == "german"
        assert speech_providers.assemblyai_voice(key, "en")[1] == "english"


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
def test_assemblyai_word_times_include_padding_between_flushes():
    session = AssemblyAIRealtimeSession(voice_id="aai-selena", language="english")
    session._padding_before = {0: 0, 1: 250}
    timings = session._word_timings({"flush_id": 1, "words": [
        {"word": "It", "start": 2000, "end": 2100}, {"word": "-", "start": 2100, "end": 2100}]})
    assert (timings.chars, timings.char_start_times_ms, timings.timebase) == (("It",), (2250,), "turn")
    assert session._word_timings({"flush_id": 7, "words": []}) is None


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_only_a_provider_that_can_be_held_open_stays_prepared():
    held, plain = FakeSession("held"), FakeSession("plain")
    signals = []

    async def keep_alive():
        signals.append("kept")

    held.keep_alive = keep_alive
    for session in (held, plain):
        call = speech_failover.FailoverSpeechSession([(session.name, lambda session=session: session)])
        with pytest.raises(speech_failover.SpeechFailoverError):
            await call.keep_alive()
        await call.open()
        if session is held:
            await call.keep_alive()
        else:
            with pytest.raises(speech_failover.SpeechFailoverError):
                await call.keep_alive()
    assert signals == ["kept"]


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
async def test_an_opening_voiced_ahead_is_sent_and_counted_once():
    provider = FakeSession("first")
    turn = speech_failover.FailoverSpeechSession([("assemblyai", lambda: provider)])
    await turn.begin_ahead("Hello there. ")
    await turn.append_text("Hello there. ")
    await turn.flush()
    await turn.append_text("Goodbye. ")
    await turn.flush()
    await turn.finish_input()
    async with asyncio.timeout(5):
        audio = [event.audio_bytes async for event in turn.audio_events()]
    assert provider.texts == ["Hello there. ", "Goodbye. "]
    assert audio == [b"first", b"first", b""]
    assert turn.submitted_characters == len("Hello there. Goodbye. ")


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
async def test_other_words_never_use_an_opening_voiced_ahead():
    turn = speech_failover.FailoverSpeechSession([("assemblyai", lambda: FakeSession("first"))])
    await turn.begin_ahead("Hello there. ")
    with pytest.raises(speech_failover.SpeechFailoverError):
        await turn.append_text("Something else. ")


def pcm(*parts):
    """Samples as (level, milliseconds) at 24 kHz."""
    return b"".join(level.to_bytes(2, "little", signed=True) * (24 * ms) for level, ms in parts)


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
def test_near_silence_before_the_first_word_is_not_played():
    quiet = LeadingQuiet()
    assert quiet.pass_on(pcm((20, 80))) == b""
    assert quiet.pass_on(pcm((20, 10), (5000, 70))) == pcm((20, 10), (5000, 70))
    assert quiet.dropped_ms == 80
    # Pauses inside and after the sentence stay as spoken.
    assert quiet.pass_on(pcm((0, 300))) == pcm((0, 300))


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
def test_a_soft_start_and_long_silence_keep_their_sound():
    soft = LeadingQuiet()
    assert soft.pass_on(pcm((150, 80))) == pcm((150, 80)) and soft.dropped_ms == 0
    long = LeadingQuiet()
    assert long.pass_on(pcm((0, 300))) == pcm((0, 110)) and long.dropped_ms == 190
    ended = LeadingQuiet()
    assert ended.pass_on(pcm((0, 80))) == b"" and ended.rest() == pcm((0, 80))


# contract-test: supporting surface=rest_api assertions=assistant-speech.voice.call-provider-failover
def test_word_times_follow_the_sound_that_is_played():
    session = AssemblyAIRealtimeSession(voice_id="aai-selena", language="english", raw_pcm=True)
    session._padding_before = {0: 0}
    session._queue_native(session._leading_quiet.pass_on(pcm((0, 90), (5000, 10))))
    timings = session._word_timings({"flush_id": 0, "words": [
        {"word": "Lisbon", "start": 90, "end": 400}, {"word": "is", "start": 20, "end": 60}]})
    assert timings.char_start_times_ms == (10, 0)
    assert session._events.get_nowait().audio_bytes == pcm((0, 10), (5000, 10))
