# contract-test-file: infrastructure
"""An out-of-credits stream is an expected rejection, not a technical failure."""

import logging
from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest

from backend.apps.ai.processing.main_processor import AuthenticatedReservationLimitError
from backend.apps.ai.utils.main_processing_failure import (
    main_processing_failure,
    main_processing_failure_reason,
)
from backend.apps.ai.utils import stream_utils
from backend.shared.python_utils.chat_failure_notifications import EXPECTED_REJECTIONS


def test_insufficient_credits_is_a_valid_expected_failure_reason():
    marker = main_processing_failure("insufficient_credits")
    assert main_processing_failure_reason(marker) == "insufficient_credits"
    assert "insufficient_credits" in EXPECTED_REJECTIONS


@pytest.mark.asyncio
async def test_paragraph_aggregation_logs_credit_limit_as_warning(caplog):
    async def raw_stream():
        yield "Hello "
        raise AuthenticatedReservationLimitError("Personal inference input exceeds remaining credits")

    aggregator = stream_utils.aggregate_paragraphs
    with caplog.at_level(logging.DEBUG):
        with pytest.raises(AuthenticatedReservationLimitError):
            async for _ in aggregator(raw_stream()):
                pass
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]


@pytest.mark.asyncio
async def test_daily_inspiration_empty_result_is_warning_not_error(monkeypatch, caplog):
    from backend.core.api.app.tasks import daily_inspiration_tasks as tasks

    async def none(*_a, **_k):
        return []

    monkeypatch.setattr("backend.apps.ai.daily_inspiration.generator.generate_inspirations", none)
    monkeypatch.setattr("backend.apps.ai.daily_inspiration.wiki_generator.generate_wiki_inspirations", none)
    cache = SimpleNamespace(get_inspiration_topic_suggestions=AsyncMock(return_value=[]))
    with caplog.at_level(logging.DEBUG):
        result = await tasks.generate_and_deliver_inspirations_for_user(
            "49c9ffe9-0000-0000-0000-000000000000", 1, cache, MagicMock(), task_id="t",
        )
    assert result is False
    assert not [r for r in caplog.records if r.levelno >= logging.ERROR]
