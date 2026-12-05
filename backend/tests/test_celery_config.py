# backend/tests/test_celery_config.py
# contract-test-file: infrastructure
#
# Tests Celery worker boot helpers that are too small for integration tests.
# Worker process startup preloads process-local caches before any queued task can
# run, which prevents first-request latency spikes after worker restarts. These
# tests keep that boot-time contract explicit without starting a real worker.

import os
import subprocess
import sys

import pytest

pytest.importorskip("celery")


def test_warm_translation_cache_preloads_english(monkeypatch):
    from backend.core.api.app.tasks import celery_config

    calls: list[str] = []

    class FakeTranslationService:
        def warm_cache(self, *languages: str) -> None:
            calls.extend(languages)

    monkeypatch.setattr(celery_config, "TranslationService", FakeTranslationService)

    celery_config.warm_translation_cache()

    assert calls == ["en"]


def test_ai_worker_preloads_shared_token_estimator_encodings(monkeypatch):
    import tiktoken
    from backend.core.api.app.tasks import celery_config

    calls = []
    monkeypatch.setattr(celery_config, "_worker_needs_ai_services", lambda: True)
    monkeypatch.setattr(tiktoken, "get_encoding", calls.append)
    celery_config.warm_ai_tokenizers()
    assert calls == ["o200k_base", "cl100k_base"]


def test_non_ai_worker_does_not_load_ai_tokenizers(monkeypatch):
    import tiktoken
    from backend.core.api.app.tasks import celery_config

    calls = []
    monkeypatch.setattr(celery_config, "_worker_needs_ai_services", lambda: False)
    monkeypatch.setattr(tiktoken, "get_encoding", calls.append)
    celery_config.warm_ai_tokenizers()
    assert calls == []


def test_custom_workflow_task_names_route_execution_to_isolated_queue():
    from backend.core.api.app.tasks import celery_config

    assert celery_config.get_expected_queue_for_task("workflows.cleanup_expired_temporary") == "persistence"
    assert celery_config.get_expected_queue_for_task("workflows.run") == "workflow"
    assert celery_config.get_expected_queue_for_task("workflows.run_scheduled_trigger") == "workflow"
    assert celery_config.get_expected_queue_for_task("workflows.scan_due_triggers") == "workflow"
    assert celery_config.get_expected_queue_for_task("workflows.dispatch_event") == "persistence"
    assert celery_config.get_expected_queue_for_task("workflows.expire_assistant_proposals") == "persistence"
    assert celery_config.get_expected_queue_for_task("workflows.execute_assistant_countdown") == "persistence"


def test_worker_queue_filter_limits_imported_task_modules():
    from backend.core.api.app.tasks import celery_config

    modules = celery_config._task_modules_for_worker_queues("app_pdf")

    assert modules == ["backend.apps.pdf.tasks"]
    assert not any(module.startswith("backend.apps.ai.tasks") for module in modules)


def test_routing_worker_does_not_register_the_chat_inference_task():
    from backend.core.api.app.tasks import celery_config

    modules = celery_config._task_modules_for_worker_queues("app_ai_routing")
    assert set(modules) == {
        "backend.apps.ai.tasks.stage_one_task",
        "backend.apps.ai.tasks.focus_mode_auto_confirm_task",
    }


def test_beat_can_publish_every_schedule_entry_without_importing_task_modules():
    script = """
from backend.core.api.app.tasks.celery_config import app, include_modules
assert include_modules == []
assert app.conf.beat_schedule
for entry in app.conf.beat_schedule.values():
    assert entry['options']['queue']
    assert entry['task'] not in app.tasks, entry['task']
"""
    result = subprocess.run(
        [sys.executable, "-c", script],
        env={**os.environ, "CELERY_BEAT_ONLY": "1", "CELERY_QUEUES": ""},
        capture_output=True, text=True, timeout=30,
    )
    assert result.returncode == 0, result.stderr


def test_speech_worker_loads_segment_task_without_media_or_maintenance_tasks():
    from backend.core.api.app.tasks import celery_config

    segment_module = "backend.apps.audio.assistant_speech.segment_task"
    assert celery_config._task_modules_for_worker_queues("app_speech") == [segment_module]
    assert segment_module in celery_config._task_modules_for_worker_queues("app_music")

def test_workflow_queue_imports_workflow_tasks_module():
    from backend.core.api.app.tasks import celery_config

    modules = celery_config._task_modules_for_worker_queues("workflow")

    assert modules == ["backend.core.api.app.tasks.workflow_tasks"]


def test_api_key_new_device_alert_is_registered_on_email_worker():
    """The API dispatcher names a distinct task from the ordinary new-device alert."""
    from backend.core.api.app.tasks import celery_config

    task_name = "app.tasks.email_tasks.new_api_key_device_email_task.send_new_api_key_device_email"
    assert "backend.core.api.app.tasks.email_tasks" in celery_config._task_modules_for_worker_queues("email")
    assert task_name in celery_config.app.tasks
    assert celery_config.get_expected_queue_for_task(task_name) == "email"
