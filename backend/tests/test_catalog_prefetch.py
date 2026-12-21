"""Catalogue reads started beside Stage 1 are claimed once and never leak."""
# contract-test-file: infrastructure

import asyncio
from types import SimpleNamespace

import pytest

from backend.apps.ai.processing import preprocessor
from backend.apps.ai.processing.catalog_prefetch import CatalogPrefetch
from backend.apps.ai.processing.concurrent_credit import ConcurrentCredit


@pytest.mark.asyncio
async def test_prefetched_read_starts_before_stage_one_completes():
    events = []
    prefetch = CatalogPrefetch()
    request = SimpleNamespace()

    async def read():
        events.append("read_started")
        return ["candidate"]

    async def stage_one():
        prefetch.start("focus_catalog", read(), request)
        await asyncio.sleep(0)
        events.append("stage_one_done")

    await stage_one()
    assert events == ["read_started", "stage_one_done"]
    assert await prefetch.claim("focus_catalog") == ["candidate"]
    assert prefetch.claim("focus_catalog") is None


@pytest.mark.asyncio
async def test_failing_prefetched_read_raises_where_it_is_claimed():
    prefetch = CatalogPrefetch()

    async def broken():
        raise ValueError("directus unavailable")

    prefetch.start("workflow_metadata", broken(), SimpleNamespace())
    await asyncio.sleep(0)
    with pytest.raises(ValueError):
        await prefetch.claim("workflow_metadata")


@pytest.mark.asyncio
async def test_discard_cancels_reads_and_restores_flags():
    request = SimpleNamespace(_workflow_metadata_discovery_complete=False)
    prefetch = CatalogPrefetch()
    gate = asyncio.Event()

    async def slow():
        request._workflow_metadata_discovery_complete = True
        await gate.wait()

    async def broken():
        raise RuntimeError("never claimed")

    prefetch.start("workflow_metadata", slow(), request)
    prefetch.start("focus_catalog", broken(), request)
    task = prefetch._tasks["workflow_metadata"]
    await asyncio.sleep(0)
    await prefetch.discard()
    assert task.cancelled()
    assert prefetch.pending_names == []
    assert request._workflow_metadata_discovery_complete is False
    assert request._private_focus_candidates_discovery_complete is False


@pytest.mark.asyncio
async def test_early_exit_and_refusal_cancel_prefetch_and_credit_still_refuses(monkeypatch):
    seen = {}
    refusal = object()

    async def fake_handle(*args, _credit: ConcurrentCredit, _prefetch: CatalogPrefetch, **kwargs):
        async def forever():
            await asyncio.sleep(60)

        async def refused():
            return refusal

        _prefetch.start("focus_catalog", forever(), SimpleNamespace())
        seen["task"] = _prefetch._tasks["focus_catalog"]
        _credit.start(refused())
        return "main_may_start"

    monkeypatch.setattr(preprocessor, "_handle_preprocessing", fake_handle)
    result = await preprocessor.handle_preprocessing(request_data=SimpleNamespace())
    assert result is refusal
    assert seen["task"].cancelled()


@pytest.mark.asyncio
async def test_exception_exit_cancels_prefetch(monkeypatch):
    seen = {}

    async def fake_handle(*args, _credit, _prefetch, **kwargs):
        async def forever():
            await asyncio.sleep(60)

        _prefetch.start("workflow_metadata", forever(), SimpleNamespace())
        seen["task"] = _prefetch._tasks["workflow_metadata"]
        raise RuntimeError("stage one failed")

    monkeypatch.setattr(preprocessor, "_handle_preprocessing", fake_handle)
    with pytest.raises(RuntimeError):
        await preprocessor.handle_preprocessing(request_data=SimpleNamespace())
    assert seen["task"].cancelled()
