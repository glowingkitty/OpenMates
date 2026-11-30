"""The assistant's code.run start: provider refusals that started nothing never fail the turn.

Dev promo run, 30 Nov: the model asked for the tests and the build side by side; the second
sandbox create hit the one-per-second provider limit, the 429 aborted the whole reply and the
chat stayed "Working" for good.
"""

from __future__ import annotations

import pytest

from backend.apps.code.skills import run_code_skill
from backend.core.api.app.routes import code_execution
from backend.shared.python_utils.chat_recovery_context import SkillRequestRejected


async def _no_sleep(_seconds: float) -> None:
    return None


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
@pytest.mark.anyio
async def test_a_rate_limited_start_waits_for_the_create_window(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[dict] = []

    async def start(**kwargs: object) -> str:
        calls.append(dict(kwargs))
        if len(calls) < 3:
            raise code_execution.CodeRunNotStarted("rate_limited", "starting sandboxes too quickly")
        return "started"

    monkeypatch.setattr(code_execution, "start_code_run_execution", start)
    monkeypatch.setattr(run_code_skill.asyncio, "sleep", _no_sleep)

    assert await run_code_skill.start_code_run_for_assistant(target_path="web-app") == "started"
    assert len(calls) == 3 and all(call == {"target_path": "web-app"} for call in calls)


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
@pytest.mark.anyio
@pytest.mark.parametrize("reason", ["capacity", "user_active"])
async def test_other_refusals_reach_the_model_as_a_tool_error(
    monkeypatch: pytest.MonkeyPatch, reason: str,
) -> None:
    calls = 0

    async def start(**_kwargs: object) -> str:
        nonlocal calls
        calls += 1
        raise code_execution.CodeRunNotStarted(reason, "no sandbox free")

    monkeypatch.setattr(code_execution, "start_code_run_execution", start)
    monkeypatch.setattr(run_code_skill.asyncio, "sleep", _no_sleep)

    with pytest.raises(SkillRequestRejected) as refused:
        await run_code_skill.start_code_run_for_assistant()
    assert calls == 1 and refused.value.detail == "no sandbox free"


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
@pytest.mark.anyio
async def test_a_lasting_rate_limit_stops_after_bounded_attempts(monkeypatch: pytest.MonkeyPatch) -> None:
    calls = 0

    async def start(**_kwargs: object) -> str:
        nonlocal calls
        calls += 1
        raise code_execution.CodeRunNotStarted("rate_limited", "starting sandboxes too quickly")

    monkeypatch.setattr(code_execution, "start_code_run_execution", start)
    monkeypatch.setattr(run_code_skill.asyncio, "sleep", _no_sleep)

    with pytest.raises(SkillRequestRejected):
        await run_code_skill.start_code_run_for_assistant()
    assert calls == run_code_skill.START_RATE_LIMIT_ATTEMPTS


# contract-test: supporting surface=rest_api assertions=code-run.cloud.commands
def test_the_rest_route_still_answers_429() -> None:
    assert code_execution.CodeRunNotStarted("capacity", "full").status_code == 429
