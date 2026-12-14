"""Bounded, measured in-memory state a warm Project session holds between edits.

A session can hold the options of its last first model call (system prompt,
tools, model; no history or file content) and its last admitted request (chat
history included), both in worker memory only. They let the next edit start
its model call early. This module measures that state and caps it: a request
over the cap is dropped (the next edit then takes the unprimed warm path), so
one session never holds more than ``WARM_PROJECT_MAX_STATE_BYTES`` of it.
"""

from __future__ import annotations

import json
import logging
import os
from dataclasses import dataclass
from typing import Any

from backend.core.api.app.services.project_warm_rights_epoch import WarmProjectRights

logger = logging.getLogger(__name__)

# Serialized size cap of one session's held prompt plus request (worker memory).
WARM_PROJECT_MAX_STATE_BYTES = 2 * 1024 * 1024


@dataclass(slots=True)
class WarmSessionSeed:
    """What an ordinary Project turn hands to the session retained after it.

    ``rights`` are the epochs read before that turn's own rights checks; the
    prompt is used only while a fresh check at retention reads the same epochs
    and focus identity.
    """

    rights: WarmProjectRights | None
    prompt: Any = None
    request: Any = None


def _prompt_bytes(prompt: Any) -> int:
    options = getattr(prompt, "options", None)
    if not isinstance(options, dict):
        return 0
    return len(json.dumps(options, default=str, separators=(",", ":")).encode())


def _request_bytes(request: Any) -> int:
    if request is None:
        return 0
    return len(request.model_dump_json().encode())


def process_rss_bytes() -> int | None:
    """Current resident memory of this worker process (Linux), else None."""
    try:
        with open("/proc/self/statm", encoding="ascii") as statm:
            pages = int(statm.read().split()[1])
    except (OSError, ValueError, IndexError):
        return None
    return pages * os.sysconf("SC_PAGE_SIZE")


def bound_held_state(session: Any, *, sessions: int, event: str) -> int:
    """Measure the session's held prompt and request, drop what exceeds the cap, log sizes."""
    prompt_bytes = _prompt_bytes(session.prompt)
    request_bytes = _request_bytes(session.last_request)
    if prompt_bytes + request_bytes > WARM_PROJECT_MAX_STATE_BYTES:
        session.last_request = None
        request_bytes = 0
    if prompt_bytes > WARM_PROJECT_MAX_STATE_BYTES:
        session.prompt = None
        prompt_bytes = 0
    rss = process_rss_bytes()
    logger.info(
        "[project_edit] stage=warm_session_memory event=%s held_bytes=%d prompt_bytes=%d request_bytes=%d "
        "sessions=%d worker_rss_mib=%s", event, prompt_bytes + request_bytes, prompt_bytes, request_bytes,
        sessions, f"{rss / 1048576:.1f}" if rss is not None else "unknown",
    )
    return prompt_bytes + request_bytes
