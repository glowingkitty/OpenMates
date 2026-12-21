# contract-test-file: infrastructure
"""Main prelude reads overlap and keep their results and errors."""

import asyncio
import time

import pytest

from backend.apps.ai.processing.prelude_concurrency import (
    await_prelude_read,
    decrypt_entries_concurrently,
    start_prelude_read,
)


async def _slow(value, delay=0.05):
    await asyncio.sleep(delay)
    return value


@pytest.mark.asyncio
async def test_started_reads_overlap_and_keep_results():
    started = time.monotonic()
    reads = [start_prelude_read(_slow(i), name=f"r{i}", log_prefix="[t]") for i in range(4)]
    results = [await await_prelude_read(read) for read in reads]
    assert results == [0, 1, 2, 3]
    assert time.monotonic() - started < 0.15


@pytest.mark.asyncio
async def test_error_is_raised_where_result_is_awaited():
    async def boom():
        raise ValueError("read failed")

    read = start_prelude_read(boom(), name="boom", log_prefix="[t]")
    with pytest.raises(ValueError, match="read failed"):
        await await_prelude_read(read)


@pytest.mark.asyncio
async def test_unawaited_failure_is_logged_not_lost(caplog):
    async def boom():
        raise RuntimeError("never awaited")

    read = start_prelude_read(boom(), name="orphan", log_prefix="[t]")
    await asyncio.sleep(0.01)
    assert read.done()
    assert "orphan failed before it was awaited" in caplog.text


@pytest.mark.asyncio
async def test_decrypts_overlap_in_entry_order_with_own_errors():
    async def decrypt(key, entry):
        await asyncio.sleep(0.05)
        return (entry != "bad"), entry

    started = time.monotonic()
    result = await decrypt_entries_concurrently({"a": 1, "b": "bad", "c": 3}, decrypt)
    assert result == [("a", (True, 1)), ("b", (False, "bad")), ("c", (True, 3))]
    assert time.monotonic() - started < 0.12
