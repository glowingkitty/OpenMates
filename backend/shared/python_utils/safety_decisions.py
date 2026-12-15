"""Bounded model routing for safety checks over untrusted inputs."""

from __future__ import annotations

import asyncio
import logging
from typing import Any, Callable, Mapping, TypeVar

import httpx

from backend.shared.providers.typesafe.client import (
    DEFAULT_JEV_MODEL,
    DecisionProviderError,
    DecisionProviderUnavailable,
    DecisionRequestTooLarge,
    DecisionResponseInvalid,
    JevDecisionClient,
)
from backend.shared.providers.typesafe.models import ChoiceAnswer, DecisionResponse

logger = logging.getLogger(__name__)
FALLBACK_SAFETY_MODEL = "typesafe/jev-1.13"
T = TypeVar("T")


def safety_choice(response: DecisionResponse, key: str, *allowed: str) -> ChoiceAnswer:
    """Reject missing answers and values outside the server's decision vocabulary."""
    answer = response.answers.get(key)
    if not isinstance(answer, ChoiceAnswer) or answer.choice not in allowed:
        raise DecisionResponseInvalid(f"Invalid safety decision for {key}")
    return answer


async def evaluate_safety_decision(
    *,
    state: Any,
    questions: Mapping[str, Mapping[str, Any]],
    secrets_manager: Any,
    purpose: str,
    decode: Callable[[DecisionResponse], T],
    images: Mapping[str, bytes] | None = None,
    timeout_seconds: float = 4.0,
    task_id: str | None = None,
    enable_test_fixtures: bool = True,
    allowed_providers: Mapping[str, set[str]] | None = None,
    accounting: list[dict[str, Any]] | None = None,
    http_client: httpx.AsyncClient | None = None,
) -> T:
    """Try primary Jev, then a different typed decision model if no verdict was usable."""
    for model in (DEFAULT_JEV_MODEL, FALLBACK_SAFETY_MODEL):
        providers = allowed_providers.get(model, set()) if allowed_providers is not None else {"typesafe", "openrouter"}
        if not providers:
            continue
        try:
            async with asyncio.timeout(timeout_seconds):
                if images and model == FALLBACK_SAFETY_MODEL:
                    # The older text model cannot evaluate images. Use Google's
                    # Decisions API, which accepts the same bounded answer types.
                    from backend.shared.providers.google.decisions import GeminiDecisionClient, GeminiDecisionError

                    try:
                        async with httpx.AsyncClient() as http:
                            response = await GeminiDecisionClient(
                                secrets_manager=secrets_manager, timeout_seconds=timeout_seconds,
                                telemetry_task_id=task_id, telemetry_purpose=purpose,
                            ).evaluate(
                                http, state=state, questions=questions,
                                images={key: (image, "jpg") for key, image in images.items()},
                            )
                    except GeminiDecisionError as exc:
                        raise DecisionProviderUnavailable("Image decision fallback unavailable") from exc
                else:
                    client = JevDecisionClient(
                        secrets_manager=secrets_manager, model=model, max_retries=0,
                        **({"http_client": http_client} if http_client is not None else {}),
                        allow_gemini=False, timeout_seconds=timeout_seconds,
                        enable_test_fixtures=enable_test_fixtures,
                        provider=next(iter(providers)) if len(providers) == 1 else None,
                        telemetry_task_id=task_id, telemetry_purpose=purpose, accounting=accounting,
                    )
                    if images:
                        response = await client.evaluate_with_images(state=state, questions=questions, images=images)
                    else:
                        response = await client.evaluate(state=state, questions=questions)
                if set(response.answers) != set(questions):
                    raise DecisionResponseInvalid("Safety response IDs do not match questions")
                return decode(response)
        except DecisionRequestTooLarge:
            raise
        except (DecisionProviderError, TimeoutError) as exc:
            logger.warning("Safety model did not decide: purpose=%s error=%s", purpose, type(exc).__name__)
    raise DecisionProviderUnavailable(f"No usable decision for {purpose}")
