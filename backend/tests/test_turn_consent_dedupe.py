"""One turn's setup steps share a single stored-consent read; turns never share it."""
# contract-test-file: infrastructure

import asyncio
from types import SimpleNamespace
from unittest.mock import patch

import pytest

from backend.apps.ai.processing import project_sandbox_gate as gate

FOCUS = {"project_id": "p1", "team_id": None}


class _Reads:
    def __init__(self, decision="allowed"):
        self.calls = 0
        self.decision = decision

    async def get_decision(self, user_id, directus_service=None):
        self.calls += 1
        await asyncio.sleep(0)
        return {"decision": self.decision}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_steps_of_one_turn_share_one_consent_read():
    reads = _Reads()
    request = SimpleNamespace()
    with patch.object(gate.e2b_upload_consent, "get_decision", reads.get_decision):
        results = await asyncio.gather(*(gate.sandbox_applies_to_project(
            user_id="u1", focus=FOCUS, directus_service=None,
            turn_reads=gate.turn_consent_reads(request)) for _ in range(3)))
    assert results == [True, True, True]
    assert reads.calls == 1


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_a_new_turn_reads_consent_again():
    reads = _Reads()
    with patch.object(gate.e2b_upload_consent, "get_decision", reads.get_decision):
        for _ in range(2):
            await gate.sandbox_applies_to_project(
                user_id="u1", focus=FOCUS, directus_service=None,
                turn_reads=gate.turn_consent_reads(SimpleNamespace()))
    assert reads.calls == 2


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_without_turn_reads_every_call_reads_and_a_refusal_stays_a_refusal():
    reads = _Reads(decision="denied")
    with patch.object(gate.e2b_upload_consent, "get_decision", reads.get_decision):
        first = await gate.sandbox_applies_to_project(user_id="u1", focus=FOCUS, directus_service=None)
        second = await gate.sandbox_applies_to_project(user_id="u1", focus=FOCUS, directus_service=None)
    assert (first, second, reads.calls) == (False, False, 2)
