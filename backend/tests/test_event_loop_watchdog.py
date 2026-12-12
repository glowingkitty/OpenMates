"""The dev watchdog names the code holding the API event loop, and never runs in production."""
# contract-test-file: infrastructure

from __future__ import annotations

import asyncio
import time

import pytest

from backend.core.api.app.utils import event_loop_watchdog
from backend.core.api.app.utils.event_loop_watchdog import EventLoopWatchdog, start_dev_event_loop_watchdog


def hold_the_loop_without_yielding(seconds: float) -> None:
    time.sleep(seconds)


@pytest.mark.asyncio
async def test_a_blocking_call_is_reported_with_its_location(caplog):
    watchdog = EventLoopWatchdog(threshold_ms=100)
    watchdog.start()
    try:
        await asyncio.sleep(0.1)
        with caplog.at_level("WARNING", logger=event_loop_watchdog.__name__):
            hold_the_loop_without_yielding(0.4)
            await asyncio.sleep(0.1)
    finally:
        await watchdog.stop()
    reports = [record.getMessage() for record in caplog.records if "Event loop held" in record.getMessage()]
    assert len(reports) == 1
    assert "hold_the_loop_without_yielding" in reports[0]


@pytest.mark.asyncio
async def test_a_responsive_loop_reports_nothing(caplog):
    watchdog = EventLoopWatchdog(threshold_ms=100)
    watchdog.start()
    try:
        with caplog.at_level("WARNING", logger=event_loop_watchdog.__name__):
            for _ in range(10):
                await asyncio.sleep(0.02)
    finally:
        await watchdog.stop()
    assert not [record for record in caplog.records if "Event loop held" in record.getMessage()]


@pytest.mark.asyncio
async def test_production_never_starts_the_watchdog(monkeypatch):
    monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    assert start_dev_event_loop_watchdog() is None
