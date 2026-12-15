"""Application helpers for Jev-backed bounded decisions."""

from __future__ import annotations

from typing import Any, Mapping, Optional

import httpx

from backend.core.api.app.utils.secrets_manager import SecretsManager
from backend.shared.providers.typesafe.client import DecisionResponseInvalid, JevDecisionClient
from backend.shared.providers.typesafe.models import ChoiceAnswer, DecisionResponse, NoulAnswer, ScoreAnswer
from backend.shared.python_utils.safety_decisions import evaluate_safety_decision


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
