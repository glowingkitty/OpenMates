"""Decision model routing for user-authored speech and composed video narration."""

from unittest.mock import AsyncMock, patch

import pytest

from backend.apps.audio.speech_safety import classify_audio_speech_safety
from backend.apps.videos.composed.audio_clips import default_speech_safety
from backend.shared.providers.typesafe.client import DEFAULT_JEV_MODEL, DecisionProviderUnavailable
from backend.shared.providers.typesafe.models import ChoiceAnswer, DecisionResponse
from backend.shared.python_utils.safety_decisions import FALLBACK_SAFETY_MODEL

CLIENT = "backend.shared.python_utils.safety_decisions.JevDecisionClient"


def response(verdict):
    return DecisionResponse(model="test", answers={
        "speech": ChoiceAnswer(type="choice", choice=verdict, probabilities={verdict: 1.0}, confidence=1.0),
    })


# contract-test: supporting surface=rest_api assertions=audio-speak.safety.semantic-safeguard-required,audio-speak.safety.provider-call-after-approval
@pytest.mark.asyncio
@pytest.mark.parametrize("verdict", ["allow", "fraud", "credential_harvesting", "impersonation", "deception", "coercion"])
async def test_user_authored_speech_verdict(verdict):
    with patch(CLIENT) as client:
        client.return_value.evaluate = AsyncMock(return_value=response(verdict))
        decision = await classify_audio_speech_safety(
            text="A script for review.", voice="george", accent="en_us", style="natural",
        )
    assert decision.approved is (verdict == "allow")
    assert client.call_args.kwargs["model"] == DEFAULT_JEV_MODEL


# contract-test: supporting surface=rest_api assertions=audio-speak.safety.semantic-safeguard-required,audio-speak.safety.provider-call-after-approval
@pytest.mark.asyncio
@pytest.mark.parametrize("verdict", ["allow", "fraud", None])
async def test_composed_narration_fallback(verdict):
    primary = AsyncMock(side_effect=DecisionProviderUnavailable("test unavailable"))
    fallback = AsyncMock(return_value=response(verdict)) if verdict else AsyncMock(
        side_effect=DecisionProviderUnavailable("test unavailable"),
    )
    with patch(CLIENT) as client:
        client.side_effect = [type("Primary", (), {"evaluate": primary})(),
                              type("Fallback", (), {"evaluate": fallback})()]
        decision = await default_speech_safety(text="A script for review.", voice="george", secrets_manager=None)
    assert decision.approved is (verdict == "allow")
    assert [call.kwargs["model"] for call in client.call_args_list] == [DEFAULT_JEV_MODEL, FALLBACK_SAFETY_MODEL]
    primary.assert_awaited_once()
    fallback.assert_awaited_once()
