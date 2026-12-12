# contract-test-file: infrastructure
"""A warm Project edit's credit check runs beside the setup but still gates the turn."""

import asyncio

import pytest

from backend.apps.ai.processing import preprocessor
from backend.apps.ai.processing.concurrent_credit import ConcurrentCredit
from backend.apps.ai.processing.preprocessor import PreprocessingResult

REFUSED = PreprocessingResult(can_proceed=False, rejection_reason="insufficient_credits", error_message="No credits.")
ALLOWED = PreprocessingResult(can_proceed=True)


async def _check(result, delay=0.01):
    await asyncio.sleep(delay)
    return result


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_a_refusal_found_at_the_end_replaces_a_proceeding_result(monkeypatch):
    async def body(*_args, _credit, **_kwargs):
        _credit.start(_check(REFUSED))
        return ALLOWED

    monkeypatch.setattr(preprocessor, "_handle_preprocessing", body)
    assert asyncio.run(preprocessor.handle_preprocessing()) is REFUSED


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_a_model_step_joins_the_check_first_and_never_runs_after_a_refusal(monkeypatch):
    model_calls = []

    async def body(*_args, _credit, **_kwargs):
        _credit.start(_check(REFUSED))
        rejection = await _credit.settle()
        if rejection is not None:
            return rejection
        model_calls.append("jev")
        return ALLOWED

    monkeypatch.setattr(preprocessor, "_handle_preprocessing", body)
    assert asyncio.run(preprocessor.handle_preprocessing()) is REFUSED
    assert model_calls == []


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_a_passed_check_keeps_the_result_and_runs_beside_the_setup(monkeypatch):
    order = []

    async def body(*_args, _credit, **_kwargs):
        async def check():
            order.append("check_started")
            await asyncio.sleep(0.01)
            order.append("check_done")
            return None

        _credit.start(check())
        await asyncio.sleep(0)
        order.append("setup")
        return ALLOWED

    monkeypatch.setattr(preprocessor, "_handle_preprocessing", body)
    assert asyncio.run(preprocessor.handle_preprocessing()) is ALLOWED
    assert order == ["check_started", "setup", "check_done"]


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_a_failed_run_cancels_the_check_and_check_errors_propagate(monkeypatch):
    seen = {}

    async def failing_body(*_args, _credit, **_kwargs):
        seen["credit"] = _credit
        _credit.start(_check(ALLOWED, delay=5))
        raise RuntimeError("setup failed")

    monkeypatch.setattr(preprocessor, "_handle_preprocessing", failing_body)
    with pytest.raises(RuntimeError, match="setup failed"):
        asyncio.run(preprocessor.handle_preprocessing())
    assert seen["credit"]._task.cancelled()

    async def check_error():
        raise ConnectionError("balance store down")

    async def body(*_args, _credit, **_kwargs):
        _credit.start(check_error())
        return ALLOWED

    monkeypatch.setattr(preprocessor, "_handle_preprocessing", body)
    with pytest.raises(ConnectionError):
        asyncio.run(preprocessor.handle_preprocessing())


def test_the_check_starts_once_and_settles_once():
    async def run():
        credit = ConcurrentCredit()
        assert await credit.settle() is None
        credit = ConcurrentCredit()
        credit.start(_check(REFUSED))
        second = _check(None)
        with pytest.raises(RuntimeError):
            credit.start(second)
        second.close()
        assert await credit.settle() is REFUSED
        assert await credit.settle() is REFUSED
        assert not credit.pending

    asyncio.run(run())
