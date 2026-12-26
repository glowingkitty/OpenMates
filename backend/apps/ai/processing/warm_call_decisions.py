"""Use the ordinary public Jev questions on a call's exact utterance and authorized conversation."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass, field
from functools import lru_cache
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import yaml

from backend.apps.ai.processing import wellbeing_support
from backend.apps.ai.processing.jev_decisions import choice_value, evaluate_jev_decisions, noul_value
from backend.apps.ai.processing.jev_preprocessing import (
    VOICE_PRIORITY_QUESTIONS, _early_routing_questions, _messages, _public_decision_questions,
)
from backend.apps.ai.processing.metadata_language import resolve_metadata_language
from backend.apps.ai.processing.preprocessor import (
    _REPLY_LANGUAGES, _build_topic_areas_list, _resolve_category_from_topic_area, _sanitize_text_content,
    _voice_handoff_safety,
)
from backend.apps.ai.processing.request_purpose_policy import extract_purpose_decisions
from backend.apps.ai.processing.wellbeing_questions import wellbeing_question_ids
from backend.shared.providers.typesafe.client import DEFAULT_JEV_MODEL
from backend.shared.python_utils.url_normalizer import extract_urls_from_text
from backend.shared.python_utils.voice_turn_completion import _client as call_jev_http_client

MAX_CALL_CONTEXT_BYTES = 8_000


@lru_cache(maxsize=1)
def _decision_config() -> tuple[Any, dict[str, dict[str, Any]]]:
    path = Path(__file__).resolve().parents[1] / "app.yml"
    config = yaml.safe_load(path.read_text(encoding="utf-8"))
    ask = next(skill for skill in config["skills"] if skill["id"] == "ask")
    thresholds = SimpleNamespace(**ask["skill_config"]["preprocessing_thresholds"])
    definitions = _early_routing_questions(_build_topic_areas_list(), False)
    definitions.update(_public_decision_questions(False))
    return SimpleNamespace(preprocessing_thresholds=thresholds, definitions=definitions), {
        key: definitions[key] for key in definitions if key in VOICE_PRIORITY_QUESTIONS
    }


@dataclass(frozen=True)
class WarmCallDecision:
    mate_id: str
    language: str
    category: str = "general_knowledge"
    supportive: bool = False
    extra: dict[str, float | str] = field(default_factory=dict)


def prepare_history(history: list[dict[str, Any]], utterance: str) -> list[dict[str, str]] | None:
    """Keep the original user line and use only the ordinary bounded Jev projection."""
    latest = next((row for row in reversed(history) if isinstance(row, dict)
                   and row.get("role") == "user" and row.get("sender_name") != "async_tool_result"), None)
    if latest is None or latest.get("content") != utterance:
        return None
    messages = _messages(history)
    if not messages or messages[-1] != {"role": "user", "content": utterance}:
        return None
    if sum(len(row["content"].encode()) for row in messages) > MAX_CALL_CONTEXT_BYTES:
        return None
    if any(row["role"] == "user" and (
        extract_urls_from_text(row["content"]) or _sanitize_text_content(row["content"]) != row["content"]
    ) for row in messages):
        # URL and projection cases still need their complete ordinary safeguards.
        return None
    return messages


async def decide_call_opening(
    *, history: list[dict[str, str]], previous_category: str | None,
    mates_by_category: dict[str, str], language: str, wellbeing_scores: Any,
    secrets: Any, telemetry_id: str, memo: dict[str, asyncio.Task[Any]] | None = None,
    extra: dict[str, Any] | None = None,
) -> WarmCallDecision | None:
    """Fail closed on any missing current-turn safety or ambiguous playback routing.

    ``memo`` shares one evaluation between identical conversations of a call.
    ``extra`` adds the voice engine's questions; None stands for the existing wording.
    """
    config, questions = _decision_config()
    questions = {**questions, **{name: asked or config.definitions[name] for name, asked in (extra or {}).items()}}
    first = len(history) == 1
    memo, key = {} if memo is None else memo, json.dumps([history, previous_category])
    if (job := memo.get(key)) is None or job.done() and (job.cancelled() or job.exception()):
        job = memo[key] = asyncio.create_task(evaluate_jev_decisions(
        state={"messages": history, "previous_category": previous_category,
               "is_first_message": first, "recent_content_free_skill_activity": []},
        questions=questions, secrets_manager=secrets, model_id=DEFAULT_JEV_MODEL,
        telemetry_task_id=telemetry_id, telemetry_purpose="preprocess_decision", http_client=call_jev_http_client(),
        ))
    result = await asyncio.shield(job)
    if not questions.keys() <= set(result.answers):
        return None
    harm = noul_value(result, "harmful")
    misuse = noul_value(result, "misuse")
    wellbeing = {signal: noul_value(result, decision) for signal, decision in wellbeing_question_ids().items()}
    if any(not 0 <= score <= 1 for score in (harm, misuse, *wellbeing.values())):
        return None
    public = {
        "request_purpose": extract_purpose_decisions(result, choice_value, noul_value),
        "harmful_or_illegal": round(harm * 10, 2), "misuse_risk": round(misuse * 10),
        "wellbeing_scores": wellbeing,
    }
    request = SimpleNamespace(wellbeing_scores=wellbeing_scores)
    if (safety := _voice_handoff_safety(request, config, public)) is None:
        return None
    category = _resolve_category_from_topic_area(
        raw_task_area=choice_value(result, "task_area", min_confidence=.05),
        raw_topic_area=choice_value(result, "topic_area", min_confidence=.02),
        raw_topic_shift="noticeable_shift" if first else choice_value(result, "topic_shift"),
        previous_category=previous_category, available_category_ids=set(mates_by_category),
    ) or "general_knowledge"
    mate = mates_by_category.get(category)
    if mate is None:
        return None
    return WarmCallDecision(
        mate, resolve_metadata_language(choice_value(result, "language"), language, _REPLY_LANGUAGES), category,
        bool(wellbeing_support.instruction_for(wellbeing_support.assess(request, safety))),
        {name: noul_value(result, name) if questions[name]["type"] == "noul"
         else choice_value(result, name, min_confidence=.05) for name in extra or {}},
    )
