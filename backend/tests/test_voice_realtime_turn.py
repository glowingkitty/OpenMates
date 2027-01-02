"""Pure continuous-turn orchestration tests; no live provider or product E2E."""
from __future__ import annotations

import asyncio
import logging
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.audio.assistant_speech.realtime_turn import (
    MAX_TURN_CHARACTERS, RealtimeSpeechTurn, RealtimeTurnUnavailable,
)
from backend.apps.audio.assistant_speech import call_credit
from backend.apps.audio.assistant_speech.voice_profiles import resolve_assistant_voice_profile
from backend.apps.audio.pricing import (
    ASSISTANT_RESPONSE_SPEECH_MODEL, ELEVEN_V4_TURBO_SPEECH_MODEL,
    calculate_assistant_response_speech_credits,
)


@pytest.fixture
def speech_diagnostics(caplog, monkeypatch):
    # A neighboring test loads Celery, which installs non-propagating backend
    # logging. Capture this logger directly across either test order.
    logger = logging.getLogger("backend.apps.audio.assistant_speech.realtime_turn")
    monkeypatch.setattr(logger, "propagate", False)
    caplog.set_level(logging.INFO, logger=logger.name)
    logger.addHandler(caplog.handler)
    try:
        yield caplog
    finally:
        logger.removeHandler(caplog.handler)


class Provider:
    def __init__(self):
        self.events = asyncio.Queue()
        self.open_count = self.cancel_count = self.submitted_characters = 0
        self.inputs = []
        self.finished = False

    async def open(self):
        self.open_count += 1

    async def append_text(self, text):
        self.inputs.append(text)
        self.submitted_characters += len(text)
        self.events.put_nowait(SimpleNamespace(audio_bytes=b"mp3-chunk", alignment=None, final=False))

    async def flush(self):
        return None

    async def finish_input(self):
        self.finished = True
        self.events.put_nowait(SimpleNamespace(audio_bytes=b"", alignment=None, final=True))

    async def cancel(self):
        self.cancel_count += 1

    async def audio_events(self):
        while True:
            event = await self.events.get()
            yield event
            if event.final:
                return


def make_turn(provider=None, *, active=None, publish=None, seconds=2, admit_live_playback=None):
    provider = provider or Provider()
    events = []
    first_audio = asyncio.Event()

    async def publish_event(channel, event):
        events.append(event)
        if event["payload"]["phase"] == "chunk":
            first_audio.set()
        return True

    finalize = AsyncMock()
    credits = AsyncMock()
    owner = RealtimeSpeechTurn(
        context={"chat_id": "chat", "message_id": "message", "voice_call_id": "call",
                 "segment_id": "track", "sequence": 0, "kind": "voice_prose_turn",
                 "source_version": 1, "user_id_hash": "owner"},
        provider_factory=lambda: provider, prepare=AsyncMock(return_value=3),
        ensure_active=active or AsyncMock(),
        credit_check=credits, publish_event=publish or publish_event, finalize=finalize, max_seconds=seconds,
        admit_live_playback=admit_live_playback,
    )
    return owner, provider, events, first_audio, finalize, credits


def span(sequence, text):
    return {"segment_id": f"clause-{sequence}", "sequence": sequence, "speakable_text": text}


# contract-test: supporting surface=rest_api assertions=video-call.usage.provider-metering
async def test_unused_call_hold_uses_the_billing_protocol_release_reason(monkeypatch):
    execute = AsyncMock()
    monkeypatch.setattr(call_credit, "SubChatOrchestrationService", lambda _: SimpleNamespace(execute=execute))
    grant = call_credit.CallSpeechCredit("call-charge", 4, "owner-hash", object())

    await grant.release_unused()
    execute.assert_awaited_once_with("release_billing_reservation", {
        "protocol_version": 1, "charge_id": "call-charge", "subject_kind": "personal",
        "subject_hash": "owner-hash", "actor_user_hash": "owner-hash", "reason": "cancelled_before_dispatch",
    })
    grant.durable_usage = True
    await grant.release_unused()
    execute.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=assistant-speech.playback.fast-call-order
async def test_hangup_during_successful_finalization_preserves_speech_settlement():
    owner, _, _, first, finalize, _ = make_turn()
    finalizing = asyncio.Event()
    release = asyncio.Event()
    settled = asyncio.Event()

    async def finalize_speech(success, characters):
        assert success and characters > 0
        finalizing.set()
        await release.wait()
        settled.set()

    finalize.side_effect = finalize_speech
    await owner.enqueue(span(0, "Opening."))
    await asyncio.wait_for(first.wait(), 1)
    owner.finish_input()
    await asyncio.wait_for(finalizing.wait(), 1)
    async with asyncio.TaskGroup() as group:
        group.create_task(owner.cancel())
        group.create_task(owner.cancel())
        await asyncio.sleep(0)
        release.set()
    assert settled.is_set()
    finalize.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,assistant-speech.playback.fast-call-order
async def test_canonical_text_registers_early_spoken_clause_without_replaying_it():
    owner, provider, _events, audible, _finalize, _credits = make_turn()
    segment = {**span(0, "You want the blue heading."), "kind": "voice_prose_clause"}
    await owner.enqueue(segment)
    await asyncio.wait_for(audible.wait(), 1)

    registering = asyncio.Event()
    release_registration = asyncio.Event()

    async def write_registration():
        registering.set()
        await release_registration.wait()

    register = AsyncMock(side_effect=write_registration)
    async with asyncio.TaskGroup() as group:
        group.create_task(owner.enqueue(segment, register=register))
        try:
            await asyncio.wait_for(registering.wait(), 1)
            await owner.enqueue(segment, register=register)
        finally:
            release_registration.set()
    await owner.enqueue(span(1, "The heading has been updated."))
    owner.finish_input()
    await owner.wait()

    register.assert_awaited_once()
    assert provider.open_count == 1
    assert provider.inputs == ["You want the blue heading. ", "The heading has been updated. "]


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response,video-call.chat.ethics
async def test_one_open_session_forwards_audio_before_later_input_and_final_answer():
    owner, provider, events, first, finalize, credits = make_turn()
    await owner.enqueue(span(0, "First released prose."))
    await asyncio.wait_for(first.wait(), 1)
    assert not provider.finished
    assert provider.inputs == ["First released prose. "]
    assert not finalize.called
    await owner.enqueue(span(1, "Next released prose."))
    owner.finish_input()
    await owner.wait()
    assert provider.open_count == 1 and provider.cancel_count == 1
    assert provider.inputs == ["First released prose. ", "Next released prose. "]
    expected_count = sum(map(len, provider.inputs))
    finalize.assert_awaited_once_with(True, expected_count)
    assert [call.args for call in credits.await_args_list] == [(len(provider.inputs[0]),), (expected_count,)]
    assert [row["payload"]["phase"] for row in events] == ["start", "chunk", "chunk", "end"]
    assert [row["payload"]["chunk_index"] for row in events] == [0, 0, 1, 2]
    assert len({row["payload"]["attempt_id"] for row in events}) == 1
    # Provisional version until the background claim lands; the end event carries it.
    assert events[-1]["payload"]["execution_version"] == 3
    assert "First released prose" not in str(events)
    assert "alignment" not in {row["payload"]["phase"] for row in events}


# contract-test: supporting surface=rest_api assertions=assistant-speech.playback.fast-call-order,assistant-speech.safety.provider-after-approval
async def test_live_playback_waits_for_permission_and_credit_but_can_precede_the_database():
    granted = asyncio.Event()
    credit_ready = asyncio.Event()
    durable = asyncio.Event()

    owner, provider, events, first, finalize, credits = make_turn(admit_live_playback=granted.wait)

    async def check_credit(_characters):
        await credit_ready.wait()

    async def persist():
        await durable.wait()
        return 1

    owner._prepare = persist
    credits.side_effect = check_credit
    try:
        await owner.enqueue(span(0, "A permitted opening."))
        await asyncio.sleep(0)
        assert not provider.inputs
        granted.set()
        await asyncio.sleep(0)
        assert not events
        credit_ready.set()
        await asyncio.wait_for(first.wait(), 1)
        assert not durable.is_set()
        assert provider.inputs == ["A permitted opening. "]
        assert [row["payload"]["phase"] for row in events] == ["start", "chunk"]
        owner.finish_input()
        durable.set()
        await owner.wait()
        finalize.assert_awaited_once_with(True, len(provider.inputs[0]))
    finally:
        granted.set()
        credit_ready.set()
        durable.set()
        await owner.cancel()


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics,video-call.chat.skill-integration
async def test_duplicate_immutable_handoff_never_resubmits_or_reopens():
    owner, provider, _events, first, finalize, _credits = make_turn()
    await owner.enqueue(span(0, "First."))
    await asyncio.wait_for(first.wait(), 1)
    await owner.enqueue(span(0, "First."))
    owner.finish_input()
    await owner.wait()
    await owner.wait()
    finalize.assert_awaited_once_with(True, len("First. "))
    assert provider.inputs == ["First. "] and provider.open_count == 1
    with pytest.raises(RealtimeTurnUnavailable):
        await owner.enqueue(span(1, "Late text."))


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics,video-call.audio.spoken-rich-response
async def test_authority_loss_stops_a_stalled_turn_and_rejects_late_audio(monkeypatch):
    from backend.apps.audio.assistant_speech import realtime_turn
    monkeypatch.setattr(realtime_turn, "AUTHORITY_INTERVAL_SECONDS", 0.01)
    active = True

    async def check():
        if not active:
            raise RuntimeError("PRIVATE registry failure")

    owner, provider, events, first, finalize, _credits = make_turn(active=check)
    await owner.enqueue(span(0, "Safe released prose."))
    await asyncio.wait_for(first.wait(), 1)
    active = False
    await owner.wait()
    assert provider.cancel_count == 1
    assert not provider.finished
    finalize.assert_awaited_once_with(False, 0)
    count = len(events)
    provider.events.put_nowait(SimpleNamespace(audio_bytes=b"late-private-audio", final=False))
    await asyncio.sleep(0)
    assert len(events) == count
    assert "PRIVATE" not in str(events)


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics
async def test_explicit_cancel_is_not_a_draining_close_and_never_bills_partial_work():
    owner, provider, events, first, finalize, _credits = make_turn()
    await owner.enqueue(span(0, "Partial prose."))
    await asyncio.wait_for(first.wait(), 1)
    await owner.cancel()
    assert provider.cancel_count == 1 and not provider.finished
    finalize.assert_awaited_once_with(False, 0)
    assert events[-1]["payload"]["phase"] == "error"


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics
async def test_bounded_memory_rejects_oversized_text_before_paid_work():
    owner, provider, _events, _first, finalize, _credits = make_turn()
    with pytest.raises(RealtimeTurnUnavailable):
        await owner.enqueue(span(0, "x" * MAX_TURN_CHARACTERS))
    assert provider.open_count == 0 and provider.inputs == []
    finalize.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics
async def test_failed_audio_publication_cancels_provider_without_paid_retry():
    publish = AsyncMock(return_value=False)
    owner, provider, _events, _first, finalize, _credits = make_turn(publish=publish)
    await owner.enqueue(span(0, "Released prose."))
    owner.finish_input()
    await owner.wait()
    assert provider.open_count == 1 and provider.cancel_count == 1
    finalize.assert_awaited_once_with(False, 0)


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics
async def test_lifetime_bound_closes_idle_provider():
    owner, provider, _events, first, finalize, _credits = make_turn(seconds=0.05)
    await owner.enqueue(span(0, "Released prose."))
    await asyncio.wait_for(first.wait(), 1)
    await owner.wait()
    assert provider.cancel_count == 1 and not provider.finished
    finalize.assert_awaited_once_with(False, 0)


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
def test_call_v3_profiles_preserve_all_curated_voices_and_manual_mistral_rate():
    from backend.apps.audio.assistant_speech.voice_profiles import ASSISTANT_VOICE_PROVIDER_IDS
    assert len(ASSISTANT_VOICE_PROVIDER_IDS) == 17
    for key, expected in ASSISTANT_VOICE_PROVIDER_IDS.items():
        call = resolve_assistant_voice_profile(key, version=3)
        manual = resolve_assistant_voice_profile(key, version=2)
        assert call.provider == "elevenlabs" and call.model == ELEVEN_V4_TURBO_SPEECH_MODEL
        assert call.elevenlabs_request()["voice_id"] == expected
        assert manual.provider == "mistral" and manual.model == ASSISTANT_RESPONSE_SPEECH_MODEL
    assert calculate_assistant_response_speech_credits(submitted_characters=1000, model=call.model) == 40
    assert calculate_assistant_response_speech_credits(submitted_characters=1000, model=manual.model) == 20


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
def test_actual_consumer_handoff_does_not_wait_for_audio_before_canonical_final():
    source = (Path(__file__).resolve().parents[1] / "apps/ai/tasks/stream_consumer.py").read_text()
    assert "queue_provider_work=not continuous" in source
    assert "await realtime_speech_turn.enqueue(segment, register=register_segment)" in source
    assert source.index("realtime_speech_turn.finish_input()") < source.index("await realtime_speech_turn.wait()")
    assert source.index("completion_timing.mark_final_marker()") < source.index("await realtime_speech_turn.wait()")
    assert "turn_track_id=realtime_speech_turn.track_id" in source


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics,video-call.audio.spoken-rich-response
@pytest.mark.parametrize("failed", [False, True])
async def test_outer_lifetime_drains_after_postprocessing_and_cancels_on_every_exit(failed):
    import ast
    from contextvars import ContextVar
    from functools import wraps
    source = (Path(__file__).resolve().parents[1] / "apps/ai/tasks/ask_skill_task.py").read_text()
    tree = ast.parse(source)
    nodes = [node for node in tree.body if
             (isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name)
              and node.target.id == "_owned_live_speech")
             or (isinstance(node, ast.FunctionDef) and node.name == "_owns_live_speech")]
    namespace = {"asyncio": asyncio, "ContextVar": ContextVar, "wraps": wraps}
    exec(compile(ast.Module(body=nodes, type_ignores=[]), "speech_lifetime", "exec"), namespace)
    trace = []
    owner = SimpleNamespace(wait=AsyncMock(side_effect=lambda: trace.append("audio-drain")),
                            cancel=AsyncMock(side_effect=lambda: trace.append("cancel")))

    async def pipeline():
        namespace["_owned_live_speech"].get().append(owner)
        trace.append("canonical-final")
        if failed:
            raise RuntimeError("pipeline failure")
        trace.append("postprocessing-complete")
        return "result"

    wrapped = namespace["_owns_live_speech"](pipeline)
    if failed:
        with pytest.raises(RuntimeError, match="pipeline failure"):
            await wrapped()
        assert trace == ["canonical-final", "cancel"]
        owner.wait.assert_not_awaited()
    else:
        assert await wrapped() == "result"
        assert trace == ["canonical-final", "postprocessing-complete", "audio-drain", "cancel"]
    owner.cancel.assert_awaited_once()
    assert namespace["_owned_live_speech"].get() is None


class MetadataStore:
    """Small conditional metadata store; rejects any generated-asset collection."""
    def __init__(self):
        self.rows = {"assistant_speech_manifests": [], "assistant_speech_segments": []}

    async def get_items(self, collection, *, params, no_cache):
        assert no_cache
        rows = self.rows[collection]
        for key, value in params.items():
            if key.startswith("filter["):
                field = key[len("filter["):].split("]")[0]
                rows = [row for row in rows if row.get(field) == value]
        return [dict(row) for row in rows]

    async def create_item(self, collection, record):
        row = {"id": f"row-{collection}-{len(self.rows[collection])}", **record}
        self.rows[collection].append(row)
        return dict(row), None

    async def update_item_if_version(self, collection, row_id, patch, version, *, version_field, extra_filters=None):
        row = next(row for row in self.rows[collection] if row["id"] == row_id)
        if row.get(version_field) != version or any(row.get(key) != value for key, value in (extra_filters or {}).items()):
            return None
        row.update(patch)
        return dict(row)

    async def update_item(self, collection, row_id, patch):
        row = next(row for row in self.rows[collection] if row["id"] == row_id)
        row.update(patch)


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
@pytest.mark.parametrize("version,model", [(2, ASSISTANT_RESPONSE_SPEECH_MODEL), (3, ELEVEN_V4_TURBO_SPEECH_MODEL)])
async def test_actual_manifest_records_correct_model_and_track_bills_once_without_assets(version, model):
    from backend.apps.audio.assistant_speech.persistence import (
        claim_speech_segment_execution, complete_segment_billing, create_manifest_and_segments,
        finalize_speech_segment_execution, prepare_next_segment_billing,
    )
    store = MetadataStore()
    manifest = await create_manifest_and_segments(
        store, user_id="owner", chat_id="chat", assistant_message_id="assistant",
        source_version=1, voice_profile={"key": "sophia", "version": version},
        voice_call_id="call" if version == 3 else None,
        segments=[{"segment_id": "track", "sequence": 0, "source_hash": "private-source-identity",
                   "kind": "voice_prose_turn" if version == 3 else "prose_paragraph"}],
    )
    assert manifest["model"] == model
    claimed = await claim_speech_segment_execution(store, "track", lease_id="lease")
    assert claimed
    assert await finalize_speech_segment_execution(
        store, "track", {"status": "ready", "billable_character_count": 123, "duration_seconds": 1},
        lease_id="lease", execution_version=claimed["execution_version"], completed_live=version == 3,
    )
    billing = await prepare_next_segment_billing(store, manifest["manifest_id"])
    assert billing["model"] == model and billing["submitted_characters"] == 123
    assert await complete_segment_billing(store, billing, usage_id="idempotent-usage")
    assert await prepare_next_segment_billing(store, manifest["manifest_id"]) is None
    assert set(store.rows) == {"assistant_speech_manifests", "assistant_speech_segments"}
    assert "speakable_text" not in str(store.rows) and "audio_bytes" not in str(store.rows)
    assert all(not row.get("generated_asset_id") for row in store.rows["assistant_speech_segments"])


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
async def test_projection_releases_first_rich_sentence_before_provider_input_eos(monkeypatch):
    from backend.apps.ai.assistant_speech import streaming
    monkeypatch.setattr(streaming, "_token_secret", lambda: b"test-only-key")
    owner, provider, _events, first, finalize, _credits = make_turn()

    async def finish(_metadata):
        owner.finish_input()

    tracker = streaming.ImmutableSpeechBoundaryTracker(
        metadata={"chat_id": "chat", "assistant_message_id": "message", "source_version": 1,
                  "voice_mode": True, "voice_call_id": "call"},
        dispatch_speech=owner.enqueue, finalize_speech=finish,
    )
    initial = "# Results\n\nHere are the images I found. "
    tracker.observe(initial)
    await asyncio.wait_for(first.wait(), 1)
    assert "Here are the images I found. " in provider.inputs
    assert not provider.finished and not finalize.called
    tracker.observe(initial + "See [the source](https://example.com).\n\n[!](embed:image-ref)\n", is_final=True)
    await tracker.wait_for_handoff()
    await owner.wait()
    assert provider.open_count == 1
    assert all("embed:" not in text and "https://" not in text and "#" not in text for text in provider.inputs)
    finalize.assert_awaited_once_with(True, sum(map(len, provider.inputs)))


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics
async def test_authority_watchdog_covers_provider_handshake(monkeypatch):
    from backend.apps.audio.assistant_speech import realtime_turn
    monkeypatch.setattr(realtime_turn, "AUTHORITY_INTERVAL_SECONDS", 0.01)
    provider = Provider()
    opened = asyncio.Event()
    active = True

    async def stalled_open():
        provider.open_count += 1
        opened.set()
        await asyncio.Event().wait()

    async def check():
        if not active:
            raise RuntimeError("lost authority")

    provider.open = stalled_open
    owner, provider, _events, _first, finalize, _credits = make_turn(provider, active=check, seconds=0.1)
    await owner.enqueue(span(0, "Released prose."))
    await asyncio.wait_for(opened.wait(), 1)
    active = False
    await owner.wait()
    assert provider.cancel_count == 1 and not provider.inputs
    finalize.assert_awaited_once_with(False, 0)


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
async def test_first_useful_audio_stops_waiting_preparation_before_playback_start():
    owner, _provider, events, first, _finalize, _credits = make_turn()
    stopped = AsyncMock()
    owner._on_first_audio = stopped
    await owner.enqueue(span(0, "Useful prose."))
    await asyncio.wait_for(first.wait(), 1)
    assert events[0]["payload"]["phase"] == "start"
    owner.finish_input()
    await owner.wait()
    stopped.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response,video-call.chat.ethics,video-call.privacy
async def test_expressive_provider_input_credits_bind_exact_tagged_text():
    from backend.apps.ai.assistant_speech.projection import project_streaming_speech_segment
    owner, provider, events, _first, finalize, credits = make_turn()
    _, text = project_streaming_speech_segment(
        '<!-- voice:curious -->A useful answer.', voice_mode=True)
    await owner.enqueue(span(0, text))
    owner.finish_input()
    await owner.wait()
    submitted = '[curious] A useful answer. '
    assert provider.inputs == [submitted]
    assert credits.await_args_list[-1].args == (len(submitted),)
    finalize.assert_awaited_once_with(True, len(submitted))
    assert 'curious' not in str(events) and 'A useful answer' not in str(events)


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response,video-call.privacy
@pytest.mark.parametrize('failure,expected_cause,expected_code', [
    ('provider', 'provider', 'invalid_alignment'),
    ('unexpected', 'unexpected', 'none'),
    ('unknown_provider_code', 'provider', 'unknown'),
])
async def test_failure_diagnostics_are_content_free_and_identify_reader_stage(speech_diagnostics, failure, expected_cause, expected_code):
    class ProviderError(RuntimeError):
        def __init__(self, code):
            self.code = code
            super().__init__('PRIVATE provider body')
    class FailingProvider(Provider):
        async def audio_events(self):
            if failure == 'unexpected':
                raise RuntimeError('PRIVATE credentials https://private.example/token')
            raise ProviderError('invalid_alignment' if failure == 'provider' else 'PRIVATE_TOKEN')
            yield  # pragma: no cover: retain async-iterator protocol
    owner, provider, _events, _first, finalize, _credits = make_turn(FailingProvider())
    await owner.enqueue(span(0, 'PRIVATE spoken prose.'))
    owner.finish_input()
    await owner.wait()
    assert f'stage=reading cause={expected_cause} code={expected_code}' in speech_diagnostics.text
    assert 'PRIVATE' not in speech_diagnostics.text and 'https://' not in speech_diagnostics.text
    finalize.assert_awaited_once_with(False, 0)


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response,video-call.privacy
@pytest.mark.parametrize('timed_out,expected', [(False, 'cancelled'), (True, 'timeout')])
async def test_cancellation_diagnostics_distinguish_timeout_without_draining(speech_diagnostics, timed_out, expected):
    owner, provider, _events, first, finalize, _credits = make_turn()
    await owner.enqueue(span(0, 'PRIVATE spoken prose.'))
    await asyncio.wait_for(first.wait(), 1)
    await owner.cancel(timed_out=timed_out)
    assert f'cause={expected} code=none' in speech_diagnostics.text
    assert 'PRIVATE' not in speech_diagnostics.text
    assert not provider.finished and provider.cancel_count == 1
    finalize.assert_awaited_once_with(False, 0)


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response,video-call.privacy
async def test_cancel_during_audio_publication_is_not_misdiagnosed_as_transport_failure(speech_diagnostics):
    publishing = asyncio.Event()
    async def blocked_publish(*_args):
        publishing.set()
        await asyncio.Event().wait()
    owner, provider, _events, _first, finalize, _credits = make_turn(publish=blocked_publish)
    await owner.enqueue(span(0, 'PRIVATE spoken prose.'))
    await asyncio.wait_for(publishing.wait(), 1)
    await owner.cancel()
    assert 'cause=cancelled code=none' in speech_diagnostics.text
    assert 'publication_failed' not in speech_diagnostics.text and 'PRIVATE' not in speech_diagnostics.text
    assert not provider.finished
    finalize.assert_awaited_once_with(False, 0)


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response,assistant-speech.safety.provider-after-approval
async def test_prewarm_opens_transport_once_before_first_span_without_text_or_track_state():
    owner, provider, events, first, finalize, credits = make_turn()
    owner.prewarm()
    owner.prewarm()
    await asyncio.sleep(0)
    assert provider.open_count == 1 and provider.inputs == []
    owner._prepare.assert_not_awaited()
    credits.assert_not_awaited()
    await owner.enqueue(span(0, "First released prose."))
    await asyncio.wait_for(first.wait(), 1)
    owner.finish_input()
    await owner.wait()
    assert provider.open_count == 1
    assert provider.inputs == ["First released prose. "]
    finalize.assert_awaited_once_with(True, len("First released prose. "))


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
async def test_unused_prewarmed_transport_closes_without_finalizing_a_track():
    owner, provider, events, _first, finalize, _credits = make_turn()
    owner.prewarm()
    await asyncio.sleep(0)
    await owner.wait()
    assert provider.cancel_count == 1 and provider.inputs == [] and events == []
    finalize.assert_not_awaited()
    cancelled, cancelled_provider, cancelled_events, _f, cancelled_finalize, _c = make_turn()
    cancelled.prewarm()
    await asyncio.sleep(0)
    await cancelled.cancel()
    assert cancelled_provider.cancel_count == 1 and cancelled_events == []
    cancelled_finalize.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response,assistant-speech.safety.provider-after-approval
async def test_first_complete_model_clause_checks_run_while_registering_but_no_audio_can_overtake_it(monkeypatch):
    from backend.apps.ai.assistant_speech import streaming

    monkeypatch.setattr(streaming, "_token_secret", lambda: b"test-only-key")
    registration_started = asyncio.Event()
    registered = asyncio.Event()
    credit_started = asyncio.Event()
    release_claim = asyncio.Event()

    async def credit(_characters):
        credit_started.set()

    async def prepare():
        await release_claim.wait()
        return 3

    owner, provider, events, first, finalize, credits = make_turn()
    owner._prepare = prepare
    credits.side_effect = credit

    async def register():
        registration_started.set()
        await registered.wait()

    async def handoff(segment):
        await owner.enqueue(segment, register=register)

    async def finish(_metadata):
        owner.finish_input()

    tracker = streaming.ImmutableSpeechBoundaryTracker(
        metadata={"chat_id": "chat", "assistant_message_id": "message", "source_version": 1,
                  "voice_mode": True, "voice_call_id": "call"},
        dispatch_speech=handoff, finalize_speech=finish,
    )
    tracker.observe("The cache reuses completed results")
    await asyncio.sleep(0)
    assert not registration_started.is_set()
    tracker.observe("The cache reuses completed results. ")
    try:
        await asyncio.wait_for(asyncio.gather(registration_started.wait(), credit_started.wait()), 1)
        credits.assert_awaited_once_with(len("The cache reuses completed results. "))
        assert provider.inputs == [] and events == []
        registered.set()
        await tracker.wait_for_handoff()
        assert provider.inputs == [] and events == []
        release_claim.set()
        await asyncio.wait_for(first.wait(), 1)
        assert provider.inputs == ["The cache reuses completed results. "]
        assert not provider.finished and not finalize.called
        assert [row["payload"]["phase"] for row in events] == ["start", "chunk"]
        assert all(row["payload"]["execution_version"] == 3 for row in events)
        tracker.observe("The cache reuses completed results. ", is_final=True)
        await tracker.wait_for_handoff()
        await owner.wait()
        finalize.assert_awaited_once_with(True, len(provider.inputs[0]))
    finally:
        registered.set()
        release_claim.set()
        await owner.cancel()


# contract-test: supporting surface=rest_api assertions=video-call.chat.ethics,assistant-speech.safety.provider-after-approval
@pytest.mark.parametrize("failure", ["registration", "previous_attempt", "cancel"])
async def test_unconfirmed_registration_never_sends_paid_input_or_allows_later_span_to_pass(failure):
    held = asyncio.Event()
    registering = asyncio.Event()
    owner, provider, events, _first, finalize, credits = make_turn()

    async def register():
        registering.set()
        await held.wait()
        if failure == "registration":
            raise RuntimeError("registration rejected")

    if failure == "previous_attempt":
        async def previous_attempt():
            await held.wait()
            raise RealtimeTurnUnavailable("Speech track already attempted")
        owner._prepare = previous_attempt

    first_span = span(0, "The first sentence.")
    registration = AsyncMock(side_effect=register)
    handoff = asyncio.create_task(owner.enqueue(first_span, register=registration))
    try:
        await asyncio.wait_for(registering.wait(), 1)
        await owner.enqueue(first_span, register=registration)
        registration.assert_awaited_once()
        credits.assert_awaited_once_with(len("The first sentence. "))
        if failure == "cancel":
            await owner.cancel()
        else:
            # This registration can complete first. Its text must remain second.
            await owner.enqueue(span(1, "The second sentence."), register=AsyncMock())
        held.set()
        if failure == "registration":
            with pytest.raises(RuntimeError, match="registration rejected"):
                await handoff
        else:
            await handoff
        owner.finish_input()
        await owner.wait()
        assert provider.inputs == [] and not provider.finished and provider.cancel_count == 1
        assert all(row["payload"]["phase"] == "error" for row in events)
        if failure == "previous_attempt":
            finalize.assert_not_awaited()
        else:
            finalize.assert_awaited_once_with(False, 0)
    finally:
        held.set()
        await asyncio.gather(handoff, return_exceptions=True)
        await owner.cancel()


class AlignedProvider(Provider):
    """Real v4 shape: leading words unaligned, each event's times restart at 0."""

    def __init__(self, script):
        super().__init__()
        self.script = script

    async def append_text(self, text):
        self.inputs.append(text)
        self.submitted_characters += len(text)
        for audio, chars in self.script.pop(0):
            alignment = None
            if chars:
                starts = [index * 100 for index in range(len(chars))]
                alignment = SimpleNamespace(chars=tuple(chars), char_start_times_ms=tuple(starts),
                                            char_durations_ms=tuple(100 for _ in chars))
            self.events.put_nowait(SimpleNamespace(audio_bytes=audio, alignment=alignment, final=False))


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response,video-call.privacy
async def test_alignment_becomes_display_only_word_starts_on_the_track_timeline():
    provider = AlignedProvider([
        # 160 bytes of unaligned audio = 10 ms before the first aligned character.
        [(b"x" * 160, None), (b"y" * 320, " big cat"), (b"z" * 80, " sat.")],
        [(b"w" * 80, "Ok.")],
    ])
    owner, provider, events, first, finalize, _credits = make_turn(provider)
    await owner.enqueue(span(0, "The big cat sat."))
    await owner.enqueue(span(1, "Ok."))
    owner.finish_input()
    await owner.wait()
    words = [row["payload"]["word_starts"] for row in events if row["payload"]["phase"] == "words"]
    # "The" was never aligned: indices still count it. Event 1 starts at 10 ms
    # and lasts 800 ms; event 2 starts after it; span 2 continues the timeline.
    assert words == [[[1, 110], [2, 510]], [[3, 910]], [[4, 1310]]]
    assert "cat" not in str(words)
    assert all(row["payload"]["chunk_index"] >= 0 for row in events)
    finalize.assert_awaited_once_with(True, sum(map(len, provider.inputs)))


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
async def test_status_lines_are_spoken_in_order_without_advancing_answer_word_highlighting():
    provider = AlignedProvider([[(b"x" * 160, "Okay. I used web search. ")], [(b"y" * 160, "The big cat. ")]])
    owner, provider, events, first, finalize, _credits = make_turn(provider)
    await owner.enqueue({"segment_id": "status-0", "sequence": -2, "kind": "voice_status",
                         "speakable_text": "Okay. I used web search."})
    await owner.enqueue(span(0, "The big cat."))
    owner.finish_input()
    await owner.wait()
    words = [row["payload"]["word_starts"] for row in events if row["payload"]["phase"] == "words"]
    # Status words are voiced first, yet the answer's own words are counted from zero.
    assert provider.inputs == ["Okay. I used web search. ", "The big cat. "]
    assert words[0][0][0] == 0
    assert [index for batch in words for index, _ in batch] == [0, 1, 2]


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
async def test_delivery_cue_tags_are_voiced_but_never_counted_as_shown_words():
    provider = AlignedProvider([[(b"x" * 160, "[curious] The big cat. ")]])
    owner, provider, events, first, finalize, _credits = make_turn(provider)
    await owner.enqueue(span(0, "[curious] The big cat."))
    owner.finish_input()
    await owner.wait()
    words = [row["payload"]["word_starts"] for row in events if row["payload"]["phase"] == "words"]
    # The written answer shows "The big cat." only: its first word is index 0.
    assert provider.inputs == ["[curious] The big cat. "]
    assert [index for batch in words for index, _ in batch] == [0, 1, 2]


# contract-test: supporting surface=rest_api assertions=assistant-speech.safety.provider-after-approval,assistant-speech.playback.live-call-streaming
async def test_assistant_reply_and_status_lines_are_spoken_without_safety_review(monkeypatch):
    owner, provider, events, first, finalize, _credits = make_turn(seconds=4)
    from backend.apps.audio import speech_safety
    from backend.apps.audio.skills import speak_skill

    forbidden = AsyncMock(side_effect=AssertionError("Assistant speech must not be sent to a classifier"))
    monkeypatch.setattr(speech_safety, "classify_audio_speech_safety", forbidden)
    monkeypatch.setattr(speak_skill, "classify_audio_speech_safety", forbidden)
    announcement = span(0, "I will look that up.") | {"kind": "voice_status"}
    recap = span(1, "I used web search.") | {"kind": "voice_status"}
    await owner.enqueue(announcement)
    await asyncio.wait_for(first.wait(), 1)
    await owner.enqueue(recap)
    await owner.enqueue(span(2, "Here is what I found."))
    owner.finish_input()
    await owner.wait()

    forbidden.assert_not_called()
    assert provider.inputs == ["I will look that up. ", "I used web search. ", "Here is what I found. "]
    assert [row["payload"]["phase"] for row in events] == ["start", "chunk", "chunk", "chunk", "end"]
    finalize.assert_awaited_once_with(True, sum(map(len, provider.inputs)))


# contract-test: supporting surface=rest_api assertions=assistant-speech.safety.provider-after-approval,assistant-speech.playback.live-call-streaming
async def test_first_audio_waits_for_claim_and_runs_concurrently_with_check():
    order = []
    release = asyncio.Event()

    async def slow_prepare():
        order.append("prepare-start")
        await release.wait()
        order.append("prepare-done")
        return 5

    owner, provider, events, first, finalize, _credits = make_turn()
    owner._prepare = slow_prepare
    await owner.enqueue(span(0, "Claimed first prose."))
    await asyncio.sleep(0.05)
    # Claim and synthesis both started; no audio before the claim lands.
    assert order == ["prepare-start"] and provider.inputs and not events
    release.set()
    await asyncio.wait_for(first.wait(), 1)
    assert events[0]["payload"]["execution_version"] == 5
    owner.finish_input()
    await owner.wait()
    finalize.assert_awaited_once_with(True, len("Claimed first prose. "))


# contract-test: supporting surface=rest_api assertions=assistant-speech.safety.provider-after-approval
async def test_rejected_claim_emits_no_audio():
    owner, _provider, events, _first, finalize, _credits = make_turn()
    owner._prepare = AsyncMock(side_effect=RealtimeTurnUnavailable("Speech track already attempted"))
    await owner.enqueue(span(0, "Replayed prose."))
    owner.finish_input()
    await owner.wait()
    assert {row["payload"]["phase"] for row in events} == {"error"}
    finalize.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=assistant-speech.billing.segment-success-once,video-call.lifecycle.recovery-and-billing
async def test_credit_gate_fails_closed_per_clause():
    owner, provider, events, first, _finalize, credits = make_turn()
    await owner.enqueue(span(0, "Funded first clause."))
    await asyncio.wait_for(first.wait(), 1)
    credits.side_effect = RealtimeTurnUnavailable("Insufficient credits")
    await owner.enqueue(span(1, "Unfunded second clause."))
    owner.finish_input()
    await owner.wait()
    assert provider.inputs == ["Funded first clause. "]
    assert events[-1]["payload"]["phase"] == "error"


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
async def test_early_claim_runs_before_text_and_still_waits_for_clause_registration():
    owner, provider, events, first, finalize, credits = make_turn()
    claimed = asyncio.Event()

    async def prepare():
        claimed.set()
        return 3

    owner._prepare = prepare
    owner.prewarm()
    owner.claim_early()
    await asyncio.wait_for(claimed.wait(), 1)
    # The claim alone sends nothing paid and publishes no audio.
    assert provider.inputs == [] and events == []
    credits.assert_not_awaited()

    registered = asyncio.Event()

    async def register():
        await registered.wait()

    handoff = asyncio.create_task(owner.enqueue(span(0, "Paris is the capital."), register=register))
    try:
        await asyncio.sleep(0.05)
        assert provider.inputs == [] and events == []
        registered.set()
        await asyncio.wait_for(handoff, 1)
        await asyncio.wait_for(first.wait(), 1)
        assert provider.inputs == ["Paris is the capital. "]
    finally:
        registered.set()
        await owner.cancel()


# contract-test: supporting surface=rest_api assertions=video-call.audio.spoken-rich-response
@pytest.mark.parametrize("finish", ["wait", "cancel"])
async def test_unused_early_claim_is_released_when_the_reply_has_no_speech(finish):
    owner, provider, events, _first, finalize, credits = make_turn()
    release_claim = asyncio.Event()

    async def prepare():
        await release_claim.wait()
        return 3

    owner._prepare = prepare
    owner.prewarm()
    owner.claim_early()
    await asyncio.sleep(0)
    # The claim may still be in flight when the reply ends without prose.
    stop = asyncio.create_task(owner.wait() if finish == "wait" else owner.cancel())
    await asyncio.sleep(0.05)
    assert not stop.done()
    release_claim.set()
    await asyncio.wait_for(stop, 1)
    finalize.assert_awaited_once_with(False, 0)
    assert provider.inputs == [] and events == []
    await owner.cancel()
    finalize.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,assistant-speech.playback.fast-call-order
@pytest.mark.parametrize("gate", ["credit", "permission"])
async def test_sound_made_ahead_is_held_until_credit_and_permission_passed(gate):
    passed = asyncio.Event()
    provider = Provider()
    provider.events.put_nowait(SimpleNamespace(audio_bytes=b"ahead", alignment=None, final=False))
    owner, provider, events, audible, _finalize, credits = make_turn(
        provider, admit_live_playback=passed.wait if gate == "permission" else None)
    if gate == "credit":
        async def credit(_characters):
            await passed.wait()

        credits.side_effect = credit
    owner.prewarm()
    await owner.enqueue({**span(0, "Blue it is."), "kind": "voice_prose_clause"})
    await asyncio.sleep(0.05)
    assert events == []
    passed.set()
    await asyncio.wait_for(audible.wait(), 1)
    assert provider.inputs == ["Blue it is. "]
    owner.finish_input()
    await owner.wait()


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,assistant-speech.playback.fast-call-order
async def test_sound_made_ahead_without_credit_is_never_heard():
    provider = Provider()
    provider.events.put_nowait(SimpleNamespace(audio_bytes=b"ahead", alignment=None, final=False))
    owner, provider, events, _audible, _finalize, credits = make_turn(provider)
    credits.side_effect = RealtimeTurnUnavailable("No credit")
    await owner.enqueue({**span(0, "Blue it is."), "kind": "voice_prose_clause"})
    await owner.wait()
    assert provider.cancel_count and not any(event["payload"]["phase"] == "chunk" for event in events)
