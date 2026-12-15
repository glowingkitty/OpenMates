"""Build a transient call speech track from server-owned turn metadata."""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable
from typing import TYPE_CHECKING, Any

from backend.apps.ai.testing.voice_pipeline_fixture import speech_fixture_context
from backend.apps.ai.assistant_speech.remote_call_turn import RemoteCallSpeechTurn
from backend.apps.audio.assistant_speech.realtime_turn import RealtimeSpeechTurn, create_realtime_speech_turn
from backend.shared.python_utils import turn_timeline

if TYPE_CHECKING:
    from backend.apps.ai.processing.fast_voice_opening import VoiceOpening
    from backend.apps.ai.processing.preprocessor import PreprocessingResult


def speech_delivery_metadata(request: Any, assistant_id: str, mate_id: str, language: str) -> dict:
    return {
        "chat_id": request.chat_id,
        "assistant_message_id": assistant_id,
        "source_version": request.assistant_response_source_revision,
        "selected_mate_id": mate_id,
        "language": language,
        "voice_mode": request.voice_mode,
        "voice_call_id": request.voice_call_id,
        "voice_turn_id": request.voice_turn_id,
    }


def make_live_speech_turn(
    *, request: Any, metadata: dict, profile: dict, directus: Any, cache: Any, secrets: Any,
    fast_voice_call: bool, on_first_audio: Callable[[], Awaitable[None]] | None = None,
    encryption: Any = None,
) -> RealtimeSpeechTurn | RemoteCallSpeechTurn:
    """Create the same call track before or after final selection."""
    if fast_voice_call and getattr(request, "_call_owns_speech", False) and encryption is not None:
        return RemoteCallSpeechTurn(
            request=request, metadata=metadata, profile=profile, cache=cache, encryption=encryption, directus=directus,
        )
    fixture = speech_fixture_context(request)
    return create_realtime_speech_turn(
        metadata=metadata, user_id=request.user_id, voice_profile=profile, directus=directus,
        cache=cache, secrets_manager=secrets, on_first_audio=on_first_audio,
        admit_before_store=fast_voice_call,
        live_mock_context={
            "live_mock_mode": fixture.get("live_mock_mode", request.live_mock_mode),
            "live_mock_group": fixture.get("live_mock_group", request.live_mock_group),
        },
    )


async def enqueue_vetted_voice_handoff(
    *, request: Any, draft_task: asyncio.Task[VoiceOpening | None], track: RealtimeSpeechTurn | RemoteCallSpeechTurn,
    metadata: dict, cache: Any, safety: PreprocessingResult,
) -> VoiceOpening | None:
    """Release neutral, checked prose on the same track the ordinary worker will use."""
    from backend.apps.ai.assistant_speech.streaming import ImmutableSpeechBoundaryTracker
    from backend.apps.ai.processing.fast_voice_opening import approved_voice_opening

    # The caller owns the current-turn Jev result and the paid canonical
    # admission. The opening still has to pass its own fidelity and answer
    # checks, and the track separately verifies live playback and speech credit.
    opening = await approved_voice_opening(
        draft_task=draft_task, request=request, preprocessing=safety,
        cache=cache, explicit_route=True,
    )
    if opening is None:
        return None
    tracker = ImmutableSpeechBoundaryTracker(metadata=metadata, dispatch_speech=track.enqueue, fast_call=True)
    tracker.observe(f"{opening.text}\n\n")
    await tracker.wait_for_handoff()
    if not track.has_queued_speech():
        return None
    turn_timeline.mark("voice_vetted_handoff_enqueued")
    return opening
