"""The Project sandbox reaper lists running sandboxes with a typed E2B query.

The E2B SDK reads `query.metadata` and `query.state` as attributes; a plain dict
made every `project_sandbox.reap` run fail with
"'dict' object has no attribute 'metadata'".
"""
import asyncio
import datetime
import types

import e2b
import pytest

from backend.shared.providers import e2b_project_sandbox as provider


class _Paginator:
    def __init__(self, items):
        self._pages = [items]

    @property
    def has_next(self):
        return bool(self._pages)

    async def next_items(self):
        return self._pages.pop(0)


# contract-test: direct surface=rest_api assertions=projects.sandbox.lifetime
def test_list_project_sandbox_ids_passes_typed_query(monkeypatch: pytest.MonkeyPatch) -> None:
    seen = {}
    started = datetime.datetime(2026, 11, 30, 20, 0, tzinfo=datetime.timezone.utc)

    def fake_list(*, query, api_key):
        seen["query"], seen["api_key"] = query, api_key
        return _Paginator([types.SimpleNamespace(sandbox_id="sbx-1", started_at=started)])

    async def fake_key(_secrets_manager):
        return "test-key"

    monkeypatch.setattr(e2b.AsyncSandbox, "list", staticmethod(fake_list))
    monkeypatch.setattr(provider, "_api_key", fake_key)

    ids = asyncio.run(provider.list_project_sandbox_ids())

    assert ids == {"sbx-1": started.timestamp()}
    query = seen["query"]
    assert isinstance(query, e2b.SandboxQuery)
    assert query.metadata == provider.PROJECT_SANDBOX_METADATA
    assert query.state == [e2b.SandboxState.RUNNING]
    assert seen["api_key"] == "test-key"
