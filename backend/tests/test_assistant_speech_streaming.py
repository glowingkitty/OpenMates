# backend/tests/test_assistant_speech_streaming.py
#
# Contract coverage for scheduling immutable speech alongside authoritative text.
# Speech work may run concurrently, but it cannot delay, mutate, or truncate
# cumulative assistant text events or final text persistence.
#

import asyncio
import hashlib
import inspect

from backend.apps.ai.assistant_speech.streaming import (
    MAX_AUTOMATIC_PARAGRAPH_LENGTH,
    ImmutableSpeechBoundaryTracker,
    stream_text_with_speech_dispatch,
)
from backend.apps.ai.tasks import stream_consumer
from backend.core.api.app.utils.override_parser import UserOverrides


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,assistant-speech.segmentation.immutable-source
def test_vetted_opener_hands_off_on_its_own_task_with_canonical_segment_identity() -> None:
    metadata = {
        "chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1,
        "voice_mode": True, "voice_call_id": "call-1", "selected_mate_id": "george", "language": "en",
    }
    direct: list[dict[str, object]] = []
    scheduled: list[dict[str, object]] = []
    source = "I’ll check your chats.\n\n"

    async def exercise() -> None:
        opening_task = asyncio.current_task()

        async def enqueue_opener(segment: dict[str, object]) -> None:
            assert asyncio.current_task() is opening_task
            direct.append(segment)

        async def enqueue_stream(segment: dict[str, object]) -> None:
            scheduled.append(segment)

        opener = ImmutableSpeechBoundaryTracker(metadata=metadata, dispatch_speech=enqueue_opener, fast_call=True)
        stream = ImmutableSpeechBoundaryTracker(metadata=metadata, dispatch_speech=enqueue_stream, fast_call=True)
        await opener.enqueue_call_opening(source)
        stream.observe(source)
        await stream.wait_for_handoff()

    asyncio.run(exercise())

    assert len(direct) == 1
    assert direct == scheduled


# contract-test: direct surface=rest_api assertions=assistant-speech.execution.text-stream-independent,assistant-speech.execution.first-segment-progressive
def test_dispatches_an_immutable_segment_without_waiting_for_later_text() -> None:
    dispatched: list[dict[str, object]] = []

    async def text_events():
        yield {"type": "text", "content": "First paragraph.\n\n"}
        yield {"type": "text", "content": "First paragraph.\n\nSecond paragraph."}
        yield {"type": "final", "content": "First paragraph.\n\nSecond paragraph."}

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def exercise() -> list[dict[str, object]]:
        return [
            event
            async for event in stream_text_with_speech_dispatch(text_events(), dispatch_speech=dispatch)
        ]

    events = asyncio.run(exercise())

    assert [event["content"] for event in events if "content" in event] == [
        "First paragraph.\n\n",
        "First paragraph.\n\nSecond paragraph.",
        "First paragraph.\n\nSecond paragraph.",
    ]
    assert dispatched == [
        {"sequence": 0, "kind": "prose_paragraph", "speakable_text": "First paragraph."}
    ]


# contract-test: direct surface=rest_api assertions=assistant-speech.execution.text-stream-independent,assistant-speech.failure.nonblocking-visible-resumable
def test_speech_dispatch_failure_is_published_without_failing_text_stream() -> None:
    async def text_events():
        yield {"type": "text", "content": "Only paragraph."}
        yield {"type": "final", "content": "Only paragraph."}

    async def failed_dispatch(_segment: dict[str, object]) -> None:
        raise RuntimeError("provider unavailable")

    async def exercise() -> list[dict[str, object]]:
        return [
            event
            async for event in stream_text_with_speech_dispatch(text_events(), dispatch_speech=failed_dispatch)
        ]

    events = asyncio.run(exercise())

    assert events[-1] == {"type": "final", "content": "Only paragraph."}
    assert {
        "type": "assistant_speech_status",
        "status": "error",
        "sequence": 0,
        "error": "Speech is temporarily unavailable.",
    } in events


# contract-test: direct surface=rest_api assertions=assistant-speech.segmentation.immutable-source,assistant-speech.execution.text-stream-independent
def test_tracker_dispatches_each_cumulative_boundary_once_and_flushes_final_remainder() -> None:
    dispatched: list[dict[str, object]] = []

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={
                "chat_id": "chat-1",
                "assistant_message_id": "assistant-1",
                "source_version": 4,
                "selected_mate_id": "george",
                "language": "en",
            },
            dispatch_speech=dispatch,
        )
        assert tracker.has_new_boundary("First paragraph.\n\n") is True
        tracker.observe("First paragraph.\n\n")
        assert tracker.has_new_boundary("First paragraph.\n\n") is False
        tracker.observe("First paragraph.\n\n")
        tracker.observe("First paragraph.\n\nSecond paragraph.")
        tracker.observe("First paragraph.\n\nSecond paragraph.", is_final=True)
        await tracker.wait_for_handoff()

    asyncio.run(exercise())

    assert [(segment["sequence"], segment["speakable_text"]) for segment in dispatched] == [
        (0, "First paragraph."),
        (1, "Second paragraph."),
    ]
    assert all(segment["source_version"] == 4 for segment in dispatched)
    assert all(segment["selected_mate_id"] == "george" for segment in dispatched)


# contract-test: direct surface=rest_api assertions=assistant-speech.execution.text-stream-independent,assistant-speech.execution.first-segment-progressive
def test_tracker_completes_durable_handoffs_before_owner_event_loop_closes() -> None:
    dispatched: list[int] = []
    finalized: list[list[str]] = []

    async def dispatch(segment: dict[str, object]) -> None:
        await asyncio.sleep(0)
        dispatched.append(int(segment["sequence"]))

    async def finalize(metadata: dict[str, object]) -> None:
        finalized.append(list(metadata["segment_ids"]))

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1},
            dispatch_speech=dispatch,
            finalize_speech=finalize,
        )
        tracker.observe("Generated reply.", is_final=True)
        await tracker.wait_for_handoff()

    asyncio.run(exercise())

    assert dispatched == [0]
    assert len(finalized) == 1
    assert len(finalized[0]) == 1


# contract-test: direct surface=rest_api assertions=assistant-speech.execution.app-skill-progressive,assistant-speech.execution.first-segment-progressive
def test_tracker_dispatches_passive_app_use_before_offset_response_paragraphs() -> None:
    dispatched: list[dict[str, object]] = []

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1},
            dispatch_speech=dispatch,
            sequence_offset=1,
        )
        tracker.dispatch_projected_segment(
            sequence=0,
            kind="app_use_announcement",
            speakable_text="I will use the Weather app to fulfill your request. One second.",
        )
        tracker.observe("Forecast paragraph.", is_final=True)
        await asyncio.sleep(0)

    asyncio.run(exercise())

    assert [(segment["sequence"], segment["kind"]) for segment in dispatched] == [
        (0, "app_use_announcement"),
        (1, "prose_paragraph"),
    ]


# contract-test: direct surface=rest_api assertions=assistant-speech.projection.deterministic-semantic
def test_tracker_collapses_duplicate_semantic_search_announcements() -> None:
    dispatched: list[dict[str, object]] = []
    fence = '```json\n{"type":"app_skill_use","app_id":"web","skill_id":"search","embed_id":"search-1"}\n```'

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1},
            dispatch_speech=dispatch,
        )
        tracker.observe(f"{fence}\n\n{fence}\n\nAnswer prose.", is_final=True)
        await asyncio.sleep(0)

    asyncio.run(exercise())

    assert [(segment["sequence"], segment["kind"], segment["speakable_text"]) for segment in dispatched] == [
        (0, "embed_summary", "Search results are available."),
        (1, "prose_paragraph", "Answer prose."),
    ]


# contract-test: direct surface=rest_api assertions=assistant-speech.execution.text-stream-independent
def test_stream_consumer_publishes_visible_text_before_speech_observation() -> None:
    source = inspect.getsource(stream_consumer._consume_main_processing_stream)
    publish_index = source.index("await content_publisher.publish(payload, log_message)")
    boundary_index = source.index("speech_tracker.has_new_boundary(speech_snapshot)", publish_index)
    first_flush_index = source.index("await content_publisher.flush()", boundary_index)
    observe_index = source.index("speech_tracker.observe(speech_snapshot)", first_flush_index)

    assert publish_index < boundary_index < first_flush_index < observe_index


# contract-test: direct surface=rest_api assertions=assistant-speech.execution.text-stream-independent,assistant-speech.execution.first-segment-progressive
def test_stream_consumer_waits_for_final_speech_handoff() -> None:
    source = inspect.getsource(stream_consumer._consume_main_processing_stream)
    final_observe_index = source.index("speech_tracker.observe(aggregated_response, is_final=True)")
    wait_index = source.index("await speech_tracker.wait_for_handoff()", final_observe_index)

    assert final_observe_index < wait_index


# contract-test: direct surface=rest_api assertions=assistant-speech.segmentation.immutable-source,assistant-speech.execution.text-stream-independent
def test_tracker_invalidates_rewritten_frozen_source_before_dispatching_replacement() -> None:
    dispatched: list[dict[str, object]] = []
    invalidated: list[dict[str, object]] = []

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def invalidate(segment: dict[str, object]) -> None:
        invalidated.append(segment)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 4},
            dispatch_speech=dispatch,
            invalidate_speech=invalidate,
        )
        tracker.observe("Original paragraph.\n\n")
        tracker.observe("Rewritten paragraph.\n\n", is_final=True)
        await asyncio.sleep(0)

    asyncio.run(exercise())

    assert [segment["speakable_text"] for segment in invalidated] == ["Original paragraph."]
    assert [segment["speakable_text"] for segment in dispatched] == [
        "Original paragraph.",
        "Rewritten paragraph.",
    ]


# contract-test: direct surface=rest_api assertions=assistant-speech.preference.chat-scoped-default-off,assistant-speech.execution.text-stream-independent
def test_disabled_tracker_does_not_schedule_speech_work() -> None:
    dispatched: list[dict[str, object]] = []

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1},
            dispatch_speech=dispatch,
            enabled=False,
        )
        tracker.observe("No speech.\n\n", is_final=True)
        await asyncio.sleep(0)

    asyncio.run(exercise())

    assert dispatched == []


# contract-test: supporting surface=rest_api assertions=assistant-speech.segmentation.immutable-source,assistant-speech.projection.deterministic-semantic
def test_oversized_paragraphs_prefer_complete_sentences_and_preserve_text() -> None:
    from backend.apps.ai.assistant_speech.streaming import _split_automatic_paragraph

    first = ("A complete sentence. " * 70).strip()
    second = ("The following sentence has more words. " * 30).strip()
    paragraph = f"{first} {second}"
    chunks = _split_automatic_paragraph(paragraph)
    assert len(chunks) == 2
    assert " ".join(chunks) == paragraph
    assert all(len(chunk) <= 2_000 and chunk.endswith(".") for chunk in chunks)
    assert [len(chunk) for chunk in _split_automatic_paragraph("x" * 4001)] == [2000, 2000, 1]


# contract-test: supporting surface=gui.web assertions=assistant-speech.playback.fast-call-order
def test_fast_call_keeps_complete_summary_clauses_and_leaves_later_prose_in_chat() -> None:
    from backend.apps.ai.assistant_speech.streaming import FAST_CALL_SPOKEN_CHARACTER_LIMIT

    opening = "You wanted the heading changed."
    summary = "I saved the verified Project result in the chat card."
    detail = "The full implementation and the verification details are available in the Project."
    tail = "This final sentence remains in the chat."
    prefix = f"{opening}\n\n{summary}\n\n"
    content = prefix + "\n\n".join([detail] * 8 + [tail])

    async def exercise(fast_call: bool) -> list[str]:
        dispatched: list[str] = []
        completed = asyncio.Event()

        async def dispatch(segment: dict[str, object]) -> None:
            dispatched.append(str(segment["speakable_text"]))

        async def finish(_metadata: dict[str, object]) -> None:
            completed.set()

        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1,
                      "voice_call_id": "call", "voice_mode": True},
            dispatch_speech=dispatch, finalize_speech=finish, fast_call=fast_call,
        )
        tracker.observe(prefix)
        tracker.observe(content, is_final=True)
        await tracker.wait_for_handoff()
        assert completed.is_set()
        return dispatched

    quick = asyncio.run(exercise(True))
    ordinary = asyncio.run(exercise(False))
    assert ordinary[-1] == tail
    assert quick[:2] == [opening, summary]
    assert quick == ordinary[:len(quick)] and len(quick) < len(ordinary)
    assert sum(len(clause) + 1 for clause in quick) <= FAST_CALL_SPOKEN_CHARACTER_LIMIT


# contract-test: direct surface=rest_api assertions=assistant-speech.segmentation.immutable-source
def test_tracker_deterministically_splits_automatic_paragraphs_at_the_safe_bound() -> None:
    dispatched: list[dict[str, object]] = []
    paragraph = ("word " * 500).strip()

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1},
            dispatch_speech=dispatch,
        )
        tracker.observe(paragraph, is_final=True)
        await asyncio.sleep(0)

    asyncio.run(exercise())

    assert len(dispatched) > 1
    assert all(len(str(segment["speakable_text"])) <= MAX_AUTOMATIC_PARAGRAPH_LENGTH for segment in dispatched)
    assert " ".join(str(segment["speakable_text"]) for segment in dispatched) == paragraph


# contract-test: direct surface=rest_api assertions=assistant-speech.segmentation.immutable-source
def test_tracker_uses_server_secret_hmac_for_source_identity(monkeypatch) -> None:
    from backend.apps.ai.assistant_speech import streaming

    monkeypatch.setattr(streaming, "_speech_source_identity", lambda text: f"hmac:{text}")
    dispatched: list[dict[str, object]] = []

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1},
            dispatch_speech=dispatch,
        )
        tracker.observe("Secret paragraph.", is_final=True)
        await asyncio.sleep(0)

    asyncio.run(exercise())

    assert dispatched[0]["source_hash"] == "hmac:Secret paragraph."
    assert dispatched[0]["source_hash"] != hashlib.sha256(b"Secret paragraph.").hexdigest()


# contract-test: direct surface=rest_api assertions=assistant-speech.failure.nonblocking-visible-resumable
def test_detached_automatic_dispatch_reports_a_content_free_recoverable_status() -> None:
    statuses: list[dict[str, object]] = []

    async def failed_dispatch(_segment: dict[str, object]) -> None:
        raise RuntimeError("private paragraph must not be emitted")

    async def report_status(status: dict[str, object]) -> None:
        statuses.append(status)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat-1", "assistant_message_id": "assistant-1", "source_version": 1},
            dispatch_speech=failed_dispatch,
            report_status=report_status,
        )
        tracker.observe("Private paragraph.", is_final=True)
        await asyncio.sleep(0)
        await asyncio.sleep(0)

    asyncio.run(exercise())

    assert statuses == [{"type": "assistant_speech_status", "status": "error", "sequence": 0, "error": "Speech is temporarily unavailable."}]


# contract-test: direct surface=rest_api assertions=assistant-speech.projection.deterministic-semantic,assistant-speech.segmentation.immutable-source
def test_german_news_fences_stay_atomic_and_preserve_every_following_paragraph() -> None:
    import json

    dispatched: list[dict[str, object]] = []
    payload = json.dumps({"type": "app_skill_use", "app_id": "news", "skill_id": "search", "query": "private" * 500})
    fence = f"```json\n\n{payload}\n\n```"
    content = f"Einleitung.\n\n{fence}\n{fence}\n\nErster Absatz.\n\nZweiter Absatz."

    async def dispatch(segment: dict[str, object]) -> None:
        dispatched.append(segment)

    async def exercise() -> None:
        tracker = ImmutableSpeechBoundaryTracker(
            metadata={"chat_id": "chat", "assistant_message_id": "message", "source_version": 1, "language": "de-DE"},
            dispatch_speech=dispatch,
        )
        # Blank lines in unfinished tool JSON must not become immutable speech.
        tracker.observe("Einleitung.\n\n```json\n\n" + payload + "\n\n")
        await asyncio.sleep(0)
        assert [item["speakable_text"] for item in dispatched] == ["Einleitung."]
        tracker.observe(content, is_final=True)
        await asyncio.sleep(0)

    asyncio.run(exercise())
    assert [item["speakable_text"] for item in dispatched] == [
        "Einleitung.", "Ich habe die News-Suche verwendet.", "Erster Absatz.", "Zweiter Absatz.",
    ]
    assert [item["sequence"] for item in dispatched] == [0, 1, 2, 3]


# contract-test: supporting surface=rest_api assertions=assistant-speech.execution.text-stream-independent,assistant-speech.failure.nonblocking-visible-resumable
def test_explicit_focus_activation_defers_speech_until_resolved_continuation() -> None:
    from types import SimpleNamespace

    def request(**changes):
        values = dict(is_external=False, is_incognito=False, active_focus_id=None,
                      active_project_focus=None, project_focus_candidates=[], auto_speak_response=False)
        return SimpleNamespace(**(values | changes))

    preprocessing = SimpleNamespace(user_requested_focus_only=True, relevant_focus_modes=["study-learn_topic"])
    trusted = UserOverrides(focus_modes=[("study", "learn_topic")])
    gate = stream_consumer._should_prepare_assistant_speech
    # The routing-only request has no answer/profile; automatic audio preference
    # does not change this. The actual answer continuation keeps speech available.
    assert gate(request(), preprocessing, trusted) is False
    assert gate(request(auto_speak_response=True), preprocessing, trusted) is False
    assert gate(request(active_focus_id="study-learn_topic"), preprocessing, trusted) is True
    assert gate(request(active_focus_id="study-learn_topic", auto_speak_response=True), preprocessing, trusted) is True


# contract-test: direct surface=rest_api assertions=assistant-speech.execution.text-stream-independent,assistant-speech.failure.nonblocking-visible-resumable
def test_project_consent_only_routing_does_not_prepare_speech_without_an_answer() -> None:
    from types import SimpleNamespace

    request = SimpleNamespace(is_external=False, is_incognito=False, active_focus_id=None,
                              active_project_focus=None, project_focus_candidates=[{"project_id": "one"}])
    preprocessing = SimpleNamespace(routing_only=True, user_requested_focus_only=True,
                                    relevant_focus_modes=["project-one"], selected_mate_id=None)
    gate = stream_consumer._should_prepare_assistant_speech
    assert gate(request, preprocessing, None) is False
    preprocessing.routing_only = False
    assert gate(request, preprocessing, None) is True  # A real answer still surfaces a missing profile.


# contract-test: supporting surface=rest_api assertions=assistant-speech.failure.nonblocking-visible-resumable
def test_focus_speech_deferral_requires_exact_trusted_activation_not_missing_profile() -> None:
    from types import SimpleNamespace

    request = SimpleNamespace(is_external=False, is_incognito=False, active_focus_id=None,
                              active_project_focus=None, project_focus_candidates=[], auto_speak_response=False)
    preprocessing = SimpleNamespace(user_requested_focus_only=True, relevant_focus_modes=["study-learn_topic"])
    gate = stream_consumer._should_prepare_assistant_speech
    assert gate(request, preprocessing, None) is True
    assert gate(request, preprocessing, UserOverrides(focus_modes=[("study", "other")])) is True
    preprocessing.user_requested_focus_only = False
    assert gate(request, preprocessing, UserOverrides(focus_modes=[("study", "learn_topic")])) is True
    preprocessing.user_requested_focus_only = True
    preprocessing.relevant_focus_modes = ["project-one"]
    request.project_focus_candidates = [{"project_id": "one"}]
    assert gate(request, preprocessing, UserOverrides(focus_modes=[("project", "one")])) is True
    request.is_external = True
    assert gate(request, preprocessing, None) is False
    request.is_external = False
    request.is_incognito = True
    assert gate(request, preprocessing, None) is False


# contract-test: supporting surface=rest_api assertions=assistant-speech.failure.nonblocking-visible-resumable
def test_focus_deferral_does_not_remove_real_missing_profile_error() -> None:
    source = inspect.getsource(stream_consumer._consume_main_processing_stream)
    gate = source.index("if _should_prepare_assistant_speech(")
    missing_profile = source.index("if selected_mate is None:", gate)
    failure_status = source.index('"status": "error"', missing_profile)
    assert gate < missing_profile < failure_status
