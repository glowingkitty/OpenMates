"""Use the ordinary public Jev questions on a call's exact utterance and authorized conversation."""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import yaml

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
    return SimpleNamespace(preprocessing_thresholds=thresholds), {
        key: definitions[key] for key in definitions if key in VOICE_PRIORITY_QUESTIONS
    }


@dataclass(frozen=True)
class WarmCallDecision:
    mate_id: str
    language: str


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
    secrets: Any, telemetry_id: str,
) -> WarmCallDecision | None:
    """Fail closed on any missing current-turn safety or ambiguous playback routing."""
    config, questions = _decision_config()
    first = len(history) == 1
    result = await evaluate_jev_decisions(
        state={"messages": history, "previous_category": previous_category,
               "is_first_message": first, "recent_content_free_skill_activity": []},
        questions=questions, secrets_manager=secrets, model_id=DEFAULT_JEV_MODEL,
        telemetry_task_id=telemetry_id, telemetry_purpose="preprocess_decision", http_client=call_jev_http_client(),
    )
    if set(result.answers) != questions.keys():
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
    if _voice_handoff_safety(SimpleNamespace(wellbeing_scores=wellbeing_scores), config, public) is None:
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
    return WarmCallDecision(mate, resolve_metadata_language(choice_value(result, "language"), language, _REPLY_LANGUAGES))
