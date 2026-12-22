"""Helpers that keep each log line written to stdout exactly once.

The API process configures its loggers with dictConfig (setup_logging.py) and
later imports celery_config, whose setup_celery_logging() attaches its own
stdout handler to shared loggers such as httpx. Without this check the same
line reached stdout twice, and promtail stored it once more from api.log, so
OpenObserve showed every outbound request three times (TASK-8436).
"""

import logging
import sys


def writes_to_stdout(logger: logging.Logger) -> bool:
    """True when the logger already has a console handler writing to stdout."""
    for handler in logger.handlers:
        if isinstance(handler, logging.FileHandler) or not isinstance(handler, logging.StreamHandler):
            continue
        if handler.stream in (sys.stdout, sys.__stdout__):
            return True
    return False


def attach_stdout_handler(logger: logging.Logger, handler: logging.Handler) -> bool:
    """Attach handler unless the logger already writes to stdout; returns whether it was added."""
    if handler in logger.handlers or writes_to_stdout(logger):
        return False
    logger.addHandler(handler)
    return True
