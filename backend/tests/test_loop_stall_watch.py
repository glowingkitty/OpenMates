"""The warm listener's stall watch names the blocking function, with no values."""
# contract-test-file: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline

import asyncio
import logging
import time

import pytest

from backend.apps.ai.tasks.loop_stall_watch import watch_loop_stalls


def _block_the_loop() -> None:
    time.sleep(0.5)


# contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
@pytest.mark.asyncio
async def test_reports_a_blocked_loop_with_the_blocking_function(monkeypatch, caplog):
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    caplog.set_level(logging.INFO, logger="backend.apps.ai.tasks.loop_stall_watch")
    watch = asyncio.create_task(watch_loop_stalls("test"))
    await asyncio.sleep(0.12)
    _block_the_loop()
    await asyncio.sleep(0.12)
    watch.cancel()
    await asyncio.gather(watch, return_exceptions=True)
    stalls = [record.getMessage() for record in caplog.records if "stalled_ms=" in record.getMessage()]
    assert stalls and "_block_the_loop@" in stalls[0]
    assert any("resumed_after_ms=" in record.getMessage() for record in caplog.records)


# contract-test: supporting surface=rest_api assertions=projects.agentic.edit-latency-timeline
@pytest.mark.asyncio
async def test_stays_off_outside_development(monkeypatch, caplog):
    monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    caplog.set_level(logging.INFO, logger="backend.apps.ai.tasks.loop_stall_watch")
    await asyncio.wait_for(watch_loop_stalls("test"), timeout=1)
    assert not caplog.records
