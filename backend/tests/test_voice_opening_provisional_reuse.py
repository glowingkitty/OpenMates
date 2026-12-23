"""A formatting-only final transcript reuses the early draft but is re-approved on the exact final text."""

import asyncio
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.processing import fast_voice_opening as opening
from backend.apps.ai.processing import voice_opening_handoff as handoff

DRAFT = opening.VoiceOpening("You want the blue heading.", False, "model")


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
@pytest.mark.parametrize("provisional,final,same", [
    ("make the heading blue", "Make the heading blue.", True),
    ("Make  the heading\nblue", "make the heading, blue", True),
    ("Make the heading blue", "Make the heading green", False),
    ("Make the heading", "Make the heading blue", False),
    ("", "...", False),
])
def test_same_spoken_words_ignores_only_formatting(provisional, final, same):
    assert handoff.same_spoken_words(provisional, final) is same


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,assistant-speech.safety.provider-after-approval
async def test_normalized_match_reuses_draft_and_checks_exact_final_text(monkeypatch):
    safety = AsyncMock(return_value=True)
    monkeypatch.setattr(handoff, "_opening_safety", safety)
    task = asyncio.create_task(asyncio.sleep(0, DRAFT))

    result = await handoff.reapprove_call_opening(task, "Make the heading blue.", "secrets", "turn")

    assert result == DRAFT
    assert safety.await_args.args[:3] == (DRAFT, "Make the heading blue.", "secrets")


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff,assistant-speech.safety.provider-after-approval
async def test_jev_rejection_on_final_text_yields_no_opening(monkeypatch):
    monkeypatch.setattr(handoff, "_opening_safety", AsyncMock(return_value=False))
    task = asyncio.create_task(asyncio.sleep(0, DRAFT))

    assert await handoff.reapprove_call_opening(task, "Make the heading blue.", None, "turn") is None


# contract-test: supporting surface=rest_api assertions=video-call.chat.fast-voice-handoff
async def test_missing_early_draft_never_reaches_jev(monkeypatch):
    safety = AsyncMock(return_value=True)
    monkeypatch.setattr(handoff, "_opening_safety", safety)
    task = asyncio.create_task(asyncio.sleep(0, None))

    assert await handoff.reapprove_call_opening(task, "Hello.", None, "turn") is None
    safety.assert_not_awaited()
