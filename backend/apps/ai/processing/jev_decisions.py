"""Application helpers for Jev-backed bounded decisions."""

from __future__ import annotations

import asyncio
import logging
import weakref
from typing import Any, Mapping, Optional

import httpx

from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.shared.providers.typesafe.client import (
    TYPESAFE_DECISIONS_URL, DecisionResponseInvalid, JevDecisionClient, default_tls_context,
)
from backend.shared.providers.typesafe.models import ChoiceAnswer, DecisionResponse, NoulAnswer, ScoreAnswer
from backend.shared.python_utils.safety_decisions import evaluate_safety_decision

logger = logging.getLogger(__name__)

# One keep-alive pool per chat turn's event loop, like a voice call's warm
# session: the Stage-one and Stage-two decisions of a turn share one TLS
# connection, opened while the turn loads its context. Each request still
# carries its own timeout; the pool is closed with the turn's loop.
_turn_clients: "weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, httpx.AsyncClient]" = (
    weakref.WeakKeyDictionary()
)


def turn_decision_http_client() -> httpx.AsyncClient:
    loop = asyncio.get_running_loop()
    client = _turn_clients.get(loop)
    if client is None or client.is_closed:
        client = httpx.AsyncClient(
            verify=default_tls_context(),
            limits=httpx.Limits(max_keepalive_connections=4, keepalive_expiry=60),
        )
        _turn_clients[loop] = client
    return client


async def prewarm_turn_decision_connection() -> None:
    """Open the turn's decision connection early. Sends no user content."""
    try:
        # The decision route rejects HEAD; the request only opens the connection.
        await turn_decision_http_client().head(TYPESAFE_DECISIONS_URL, timeout=2.0)
    except httpx.HTTPError as exc:
        logger.warning("Decision connection warmup unavailable: %s", type(exc).__name__)


_warmups: set[asyncio.Task[None]] = set()


def start_turn_decision_warmup() -> None:
    task = asyncio.get_running_loop().create_task(prewarm_turn_decision_connection())
    _warmups.add(task)
    task.add_done_callback(_warmups.discard)


async def close_turn_decision_http_client() -> None:
    loop = asyncio.get_running_loop()
    pending = [task for task in _warmups if task.get_loop() is loop and not task.done()]
    for task in pending:
        task.cancel()
    await asyncio.gather(*pending, return_exceptions=True)
    client = _turn_clients.pop(loop, None)
    if client is not None:
        await client.aclose()


async def evaluate_jev_decisions(
    *,
    state: Any,
    questions: Mapping[str, Mapping[str, Any]],
    secrets_manager: Optional[SecretsManager],
    model_id: str,
    max_retries: int = 1,
    telemetry_task_id: Optional[str] = None,
    telemetry_purpose: Optional[str] = None,
    http_client: httpx.AsyncClient | None = None,
) -> DecisionResponse:
    if telemetry_purpose == "preprocess_decision":
        from backend.apps.ai.testing.voice_pipeline_fixture import jev_response
        fixture = jev_response(questions=questions, model=model_id)
        if fixture is not None:
            return fixture
    if telemetry_purpose == "preprocess_decision" and http_client is None:
        http_client = turn_decision_http_client()
    if telemetry_purpose in {"preprocess_decision", "postprocess_decision"}:
        def decode(response: DecisionResponse) -> DecisionResponse:
            if any(response.answers[key].type != question["type"] for key, question in questions.items()):
                raise DecisionResponseInvalid("Invalid preprocessing decision types")
            return response

        return await evaluate_safety_decision(
            state=state, questions=questions, secrets_manager=secrets_manager,
            task_id=telemetry_task_id, purpose=telemetry_purpose, decode=decode, http_client=http_client,
        )
    client = JevDecisionClient(secrets_manager=secrets_manager, model=model_id, max_retries=max_retries,
                               telemetry_task_id=telemetry_task_id, telemetry_purpose=telemetry_purpose,
                               http_client=http_client)
    return await client.evaluate(state=state, questions=questions)


def choice_value(response: DecisionResponse, question_id: str, *, min_confidence: float = 0.0) -> str:
    answer = response.answers.get(question_id)
    if not isinstance(answer, ChoiceAnswer) or answer.confidence < min_confidence:
        raise ValueError(f"unreliable choice decision: {question_id}")
    return answer.choice


def noul_value(response: DecisionResponse, question_id: str) -> float:
    answer = response.answers.get(question_id)
    if not isinstance(answer, NoulAnswer):
        raise ValueError(f"missing Noul decision: {question_id}")
    return answer.noul


def score_value(response: DecisionResponse, question_id: str, *, min_confidence: float = 0.0) -> float:
    answer = response.answers.get(question_id)
    if not isinstance(answer, ScoreAnswer) or answer.confidence < min_confidence:
        raise ValueError(f"unreliable score decision: {question_id}")
    return answer.score
