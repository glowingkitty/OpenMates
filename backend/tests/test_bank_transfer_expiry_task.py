# contract-test-file: infrastructure
# backend/tests/test_bank_transfer_expiry_task.py
#
# Unit test: the expiry task runs on a fresh event loop and always cleans up.

from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock
import importlib.util
import sys
from pathlib import Path


def _load(monkeypatch):
    celery_config = ModuleType("backend.core.api.app.tasks.celery_config")
    celery_config.app = SimpleNamespace(task=lambda **_kw: (lambda fn: fn))
    base_task = ModuleType("backend.core.api.app.tasks.base_task")
    base_task.BaseServiceTask = object
    monkeypatch.setitem(sys.modules, "backend.core.api.app.tasks.celery_config", celery_config)
    monkeypatch.setitem(sys.modules, "backend.core.api.app.tasks.base_task", base_task)
    path = Path(__file__).parents[1] / "core/api/app/tasks/bank_transfer_expiry_task.py"
    spec = importlib.util.spec_from_file_location("bank_transfer_expiry_under_test", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_expire_stale_transfers_runs_without_current_loop_and_cleans_up(monkeypatch):
    module = _load(monkeypatch)
    task = SimpleNamespace(
        initialize_services=AsyncMock(),
        cleanup_services=AsyncMock(),
        directus_service=SimpleNamespace(
            get_items=AsyncMock(return_value=[{"order_id": "o1", "reference": "r1"}]),
            update_items=AsyncMock(),
        ),
        cache_service=SimpleNamespace(delete_bank_transfer_keys=AsyncMock()),
    )
    result = module.expire_stale_bank_transfers(task)
    assert result == {"expired_count": 1, "errors": None}
    task.cache_service.delete_bank_transfer_keys.assert_awaited_once_with("o1", "r1")
    task.cleanup_services.assert_awaited_once()
