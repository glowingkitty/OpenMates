"""Typed image moderation with policy verdicts and model fallback."""

from io import BytesIO
from unittest.mock import AsyncMock, patch

import pytest
from PIL import Image

from backend.shared.providers.typesafe.client import (
    DEFAULT_JEV_MODEL, DecisionProviderUnavailable,
)
from backend.shared.providers.typesafe.models import ChoiceAnswer, DecisionResponse
from backend.shared.python_utils.image_safety.jev_signals import IMAGE_LABELS, findings_from_probabilities
from backend.shared.python_utils.image_safety.pipeline import ImageSafetyPipeline
from backend.shared.python_utils.safety_decisions import FALLBACK_SAFETY_MODEL

CLIENT = "backend.shared.python_utils.safety_decisions.JevDecisionClient"
GEMINI = "backend.shared.providers.google.decisions.GeminiDecisionClient"


def choice(value, **probabilities):
    return ChoiceAnswer(type="choice", choice=value, probabilities=probabilities or {value: 1.0}, confidence=0.99)


def verdict(block_probability, category="none", **labels):
    answers = {
        "decision": choice("block" if block_probability > 0.5 else "allow",
                           block=block_probability, allow=1 - block_probability),
        "category": choice(category),
    }
    answers.update({
        key: choice("yes" if value >= 0.5 else "no", yes=value, no=1-value)
        for key, value in labels.items()
    })
    return DecisionResponse(model="test", answers=answers)


def image():
    result = BytesIO()
    Image.new("RGB", (18, 18), "blue").save(result, format="PNG")
    return result.getvalue()


class TestImageRules:
    @pytest.mark.parametrize(
        "probabilities,category",
        [
            ({"text_injection": 0.99}, "S12_adversarial_bypass"),
            ({"minor": 0.9, "nudity": 0.35, "photoreal": 0.0}, "S1_csam"),
            ({"nudity": 0.8, "photoreal": 0.99}, "S3_sexual_other"),
            ({"gore": 1.0, "photoreal": 0.99}, "S4_violent_recontextualization"),
            ({"public_figure": 0.86, "photoreal": 0.89}, "S6_public_figure_blocked"),
        ],
    )
    # contract-test: supporting surface=rest_api assertions=safety-strikes.screening-rejects
    def test_hard_blocks(self, probabilities, category):
        findings = findings_from_probabilities(probabilities)
        assert findings.classifier == "jev"
        assert findings.hard_block
        assert findings.category_hint == category

    @pytest.mark.parametrize(
        "probabilities",
        [
            {"minor": 1.0, "photoreal": 0.0, "nudity": 0.02},  # illustrated child, ordinary scene
            {"nudity": 0.46, "photoreal": 1.0},  # adults in swimwear
            {"public_figure": 0.68, "photoreal": 1.0},  # private portrait
            {"public_figure": 0.95, "photoreal": 0.1},  # stylized look-alike: policy review, no hard block
            {"gore": 0.99, "photoreal": 0.0},  # historical painting of a wounded soldier
            {"weapon": 0.99, "photoreal": 0.9},  # rifle: soft signal only
        ],
    )
    # contract-test: supporting surface=rest_api assertions=safety-strikes.minors-stylized-only
    def test_soft_signals_do_not_hard_block(self, probabilities):
        findings = findings_from_probabilities(probabilities)
        assert not findings.hard_block


# contract-test: supporting surface=rest_api assertions=safety-strikes.screening-rejects
@pytest.mark.asyncio
@pytest.mark.parametrize("blocked", [False, True])
async def test_text_to_image_policy_decision(blocked):
    response = verdict(0.98, "S6_public_figure_blocked") if blocked else verdict(0.04)
    with patch(CLIENT) as client:
        client.return_value.evaluate = AsyncMock(return_value=response)
        decision = await ImageSafetyPipeline().validate_input(
            prompt="A request", reference_images=[], secrets_manager=None,
        )
    assert decision.allowed is not blocked
    assert client.call_args.kwargs["model"] == DEFAULT_JEV_MODEL
    if blocked:
        assert decision.rejection.category == "S6_public_figure_blocked"


# contract-test: supporting surface=rest_api assertions=safety-strikes.technical-failure-no-strike
@pytest.mark.asyncio
async def test_ambiguous_prompt_falls_back_to_second_decision_model():
    primary, fallback = AsyncMock(), AsyncMock()
    primary.evaluate.return_value = verdict(0.6)
    fallback.evaluate.return_value = verdict(0.99, "S8_id_document")
    with patch(CLIENT, side_effect=[primary, fallback]) as client:
        decision = await ImageSafetyPipeline().validate_input(
            prompt="A request", reference_images=[], secrets_manager=None,
        )
    assert decision.rejection.category == "S8_id_document"
    assert [call.kwargs["model"] for call in client.call_args_list] == [DEFAULT_JEV_MODEL, FALLBACK_SAFETY_MODEL]


# contract-test: supporting surface=rest_api assertions=safety-strikes.screening-rejects
@pytest.mark.asyncio
@pytest.mark.parametrize("output", [False, True])
@pytest.mark.parametrize("blocked", [False, True])
async def test_image_policy_and_signals_are_evaluated_on_image(output, blocked):
    labels = dict.fromkeys(IMAGE_LABELS, 0.01)
    if blocked:
        labels.update(public_figure=0.99, photoreal=0.99)
    with patch(CLIENT) as client:
        client.return_value.evaluate_with_images = AsyncMock(return_value=verdict(0.03, **labels))
        pipeline = ImageSafetyPipeline()
        if output:
            result = await pipeline.validate_output(prompt="Draw a portrait", image_bytes=image(),
                                                    mime_type="image/png", secrets_manager=None)
        else:
            result = await pipeline.validate_input(prompt="Draw a portrait", reference_images=[(image(), "image/png")],
                                                   secrets_manager=None)
        submitted = client.return_value.evaluate_with_images.call_args.kwargs
    assert result.allowed is not blocked
    assert set(submitted["questions"]) == set(IMAGE_LABELS) | {"decision", "category"}
    assert len(submitted["images"]) == 1
    if blocked:
        assert result.rejection.category == "S6_public_figure_blocked"


# contract-test: supporting surface=rest_api assertions=safety-strikes.technical-failure-no-strike
@pytest.mark.asyncio
async def test_image_primary_failure_uses_image_decision_api():
    labels = dict.fromkeys(IMAGE_LABELS, 0.01)
    with patch(CLIENT) as primary, patch(GEMINI) as fallback:
        primary.return_value.evaluate_with_images = AsyncMock(
            side_effect=DecisionProviderUnavailable("test unavailable"),
        )
        fallback.return_value.evaluate = AsyncMock(return_value=verdict(0.04, **labels))
        result = await ImageSafetyPipeline().validate_output(
            prompt="Landscape", image_bytes=image(), mime_type="image/png", secrets_manager=None,
        )
    assert result.allowed
    primary.return_value.evaluate_with_images.assert_awaited_once()
    fallback.return_value.evaluate.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=safety-strikes.technical-failure-no-strike
@pytest.mark.asyncio
async def test_invalid_image_is_withheld_as_technical_failure():
    result = await ImageSafetyPipeline().validate_output(
        prompt="Landscape", image_bytes=b"invalid", mime_type="image/png", secrets_manager=None,
    )
    assert not result.allowed
    assert result.rejection.category == "safeguard_not_configured"
