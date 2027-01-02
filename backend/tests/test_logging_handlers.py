# contract-test-file: tooling
"""Each log line reaches stdout once even when API and Celery logging both configure a logger.

Regression for TASK-8436: httpx lines in the API process were printed to stdout
twice (dictConfig console handler plus setup_celery_logging's handler), which
with promtail's api.log copy made every Brave request appear three times.
Run: python3 -m pytest backend/tests/test_logging_handlers.py
"""

import io
import logging
import sys

from backend.core.api.app.utils.logging_handlers import attach_stdout_handler, writes_to_stdout


def _fresh(name: str) -> logging.Logger:
    logger = logging.getLogger(name)
    logger.handlers.clear()
    logger.propagate = False
    return logger


def test_existing_console_handler_prevents_a_second_stdout_copy(monkeypatch, tmp_path) -> None:
    buffer = io.StringIO()
    monkeypatch.setattr(sys, "stdout", buffer)
    logger = _fresh("test.logging_handlers.api_process")
    logger.setLevel(logging.INFO)
    logger.addHandler(logging.StreamHandler(sys.stdout))
    logger.addHandler(logging.FileHandler(tmp_path / "api.log"))

    celery_handler = logging.StreamHandler(sys.stdout)
    assert attach_stdout_handler(logger, celery_handler) is False
    logger.info("GET https://fixture.invalid/search")

    assert buffer.getvalue().count("GET https://fixture.invalid/search") == 1
    assert (tmp_path / "api.log").read_text().count("GET https://fixture.invalid/search") == 1


def test_logger_without_console_gets_the_celery_handler(monkeypatch, tmp_path) -> None:
    buffer = io.StringIO()
    monkeypatch.setattr(sys, "stdout", buffer)
    logger = _fresh("test.logging_handlers.worker_process")
    logger.setLevel(logging.INFO)
    logger.addHandler(logging.FileHandler(tmp_path / "worker.log"))
    assert not writes_to_stdout(logger)

    handler = logging.StreamHandler(sys.stdout)
    assert attach_stdout_handler(logger, handler) is True
    assert attach_stdout_handler(logger, handler) is False
    logger.info("worker line")

    assert buffer.getvalue().count("worker line") == 1
