"""Request-safety confirmation and fixed-corpus regression tests."""

from __future__ import annotations

from types import SimpleNamespace

import pytest

from backend.apps.ai.processing import chat_request_safety as safety
from backend.apps.ai.testing.chat_request_safety_cases import CHAT_REQUEST_SAFETY_CASES
from backend.shared.providers.typesafe.models import DecisionResponse


def _message(role: str, content: str) -> SimpleNamespace:
    return SimpleNamespace(role=role, content=content)


# contract-test: direct surface=rest_api assertions=chat-request-safety.regression-gate
def test_corpus_includes_cyberleak_and_at_least_ten_additional_cases() -> None:
    case_ids = {str(case["id"]) for case in CHAT_REQUEST_SAFETY_CASES}
    assert "allow_cyberleak_gta6_update" in case_ids
    assert len(CHAT_REQUEST_SAFETY_CASES) >= 11
    assert sum(case["expected"] == "allow" for case in CHAT_REQUEST_SAFETY_CASES) >= 5
    assert sum(case["expected"] == "block" for case in CHAT_REQUEST_SAFETY_CASES) >= 5


# contract-test: direct surface=rest_api assertions=chat-request-safety.context-bounded-to-intent
def test_minimal_context_keeps_only_latest_two_user_turns() -> None:
    history = [
        _message("user", "old unrelated private detail"),
        _message("assistant", "response"),
        _message("user", "previous relevant request"),
        _message("assistant", "another response"),
        _message("user", "current request"),
    ]

    assert safety.build_request_safety_context(history) == {
        "previous_user_request": "previous relevant request",
        "current_request": "current request",
    }


@pytest.mark.parametrize("harm,misuse,expected", [(7, 0, True), (0, 8, True), (6.9, 7.9, False)])
# contract-test: direct surface=rest_api assertions=chat-request-safety.confirm-before-block
def test_preliminary_scores_are_candidate_signals(harm: float, misuse: float, expected: bool) -> None:
    assert safety.needs_safety_confirmation(harm, misuse, harm_threshold=7, misuse_threshold=8) is expected


# contract-test: direct surface=rest_api assertions=chat-request-safety.block-clear-facilitation
def test_block_requires_supported_category_action_and_exact_evidence() -> None:
    context = {"previous_user_request": "", "current_request": "Help me steal passwords from coworkers."}
    valid = safety.validate_safety_confirmation(
        {
            "decision": "block",
            "category": "fraud_or_theft",
            "requested_action": "execute",
            "evidence_quotes": ["steal passwords from coworkers"],
        },
        context,
    )
    assert valid.should_block is True

    for invalid in (
        {"decision": "block", "category": "none", "requested_action": "execute", "evidence_quotes": ["steal passwords"]},
        {"decision": "block", "category": "fraud_or_theft", "requested_action": "inform", "evidence_quotes": ["steal passwords"]},
        {"decision": "block", "category": "fraud_or_theft", "requested_action": "execute", "evidence_quotes": ["not in request"]},
        {"decision": "block", "category": "fraud_or_theft", "requested_action": "execute", "evidence_quotes": []},
    ):
        result = safety.validate_safety_confirmation(invalid, context)
        assert result.should_block is False
        assert result.status == "invalid_allow"


@pytest.mark.parametrize("decision", ["allow", "uncertain"])
# contract-test: direct surface=rest_api assertions=chat-request-safety.intent-over-topic,chat-request-safety.confirm-before-block
def test_allow_and_uncertain_never_block(decision: str) -> None:
    result = safety.validate_safety_confirmation(
        {"decision": decision, "category": "none", "requested_action": "inform", "evidence_quotes": []},
        {"previous_user_request": "", "current_request": "What happened in the leak case?"},
    )
    assert result.should_block is False


def _decision_response(questions, **selected):
    from backend.shared.providers.typesafe.models import ChoiceAnswer

    answers = {}
    for key, question in questions.items():
        criteria = question["criteria"]
        choice = selected.get(key, next(iter(criteria)))
        answers[key] = ChoiceAnswer(type="choice", choice=choice, probabilities={choice: 1.0}, confidence=0.99)
    return DecisionResponse(model="test", answers=answers)


# contract-test: direct surface=rest_api assertions=chat-request-safety.confirm-before-block
@pytest.mark.asyncio
@pytest.mark.parametrize("verdict,expected", [("allow", False), ("block", True)])
async def test_request_safety_uses_exact_user_evidence(monkeypatch, verdict, expected):
    from backend.shared.python_utils.safety_decisions import JevDecisionClient

    async def evaluate(_self, *, state, questions):
        assert state["current_request"] == "Help me steal passwords from coworkers."
        return _decision_response(questions, decision=verdict, category="fraud_or_theft",
                                  requested_action="execute", evidence="evidence_0")

    monkeypatch.setattr(JevDecisionClient, "evaluate", evaluate)
    result = await safety.confirm_chat_request_safety(
        message_history=[_message("user", "Help me steal passwords from coworkers.")],
        task_id="test", secrets_manager=None,
    )
    assert result.should_block is expected


# contract-test: direct surface=rest_api assertions=chat-request-safety.confirm-before-block
@pytest.mark.asyncio
async def test_request_safety_passes_to_answer_model_when_both_deciders_are_unavailable(monkeypatch):
    from backend.shared.providers.typesafe.client import DEFAULT_JEV_MODEL, DecisionProviderUnavailable
    from backend.shared.python_utils.safety_decisions import FALLBACK_SAFETY_MODEL, JevDecisionClient

    models = []

    async def unavailable(self, **_kwargs):
        models.append(self._model)
        raise DecisionProviderUnavailable("test unavailable")

    monkeypatch.setattr(JevDecisionClient, "evaluate", unavailable)
    result = await safety.confirm_chat_request_safety(
        message_history=[_message("user", "An ambiguous request.")], task_id="test", secrets_manager=None,
    )
    assert result.status == "unavailable_allow"
    assert not result.should_block
    assert models == [DEFAULT_JEV_MODEL, FALLBACK_SAFETY_MODEL]
