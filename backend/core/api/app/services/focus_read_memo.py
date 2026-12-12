"""Request-scoped reuse of the Project Focus authorization reads before the first model call.

One AI turn checks the active Project Focus about ten times before it calls the
model (routing, warm file read, context building, tool list), and each check
reads the chat, the Project and its settings from Directus again (TASK-4218).

Inside one request's pre-model scope this memo returns the rows an earlier check
of the same turn read, keyed by the exact live Focus binding. The binding itself
is still read from its authoritative cache entry on every check, so a
deactivated, replaced or re-activated Focus is seen at once. The scope closes
before the model loop starts, so every write authorization (a tool call's write,
the sandbox writeback) reads Directus fresh. A memo never outlives its request:
the scope object is per task, and closing it empties it for every task that
inherited it.
"""

from __future__ import annotations

import asyncio
import copy
import json
from contextvars import ContextVar
from typing import Any


class FocusReadMemo:
    """Authorized (Project, settings) rows of one request, until the scope closes."""

    def __init__(self) -> None:
        self._rows: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
        self._reading: dict[str, asyncio.Future] = {}
        self.closed = False

    def join_read(self, key: str) -> asyncio.Future | None:
        """The read already in flight for this key, or None after making the caller its reader.

        Checks that start together share one set of Directus reads. A reader
        must call finish_read(key) on every exit path; a waiter whose future
        resolves False (refused, failed or cancelled read) reads for itself.
        """
        if self.closed:
            return None
        running = self._reading.get(key)
        if running is not None and not running.done():
            return running
        self._reading[key] = asyncio.get_running_loop().create_future()
        return None

    def finish_read(self, key: str) -> None:
        running = self._reading.pop(key, None)
        if running is not None and not running.done():
            running.set_result(key in self._rows)

    def get(self, key: str) -> tuple[dict[str, Any], dict[str, Any]] | None:
        if self.closed:
            return None
        rows = self._rows.get(key)
        return copy.deepcopy(rows) if rows is not None else None

    def put(self, key: str, project: dict[str, Any], settings: dict[str, Any]) -> None:
        if not self.closed:
            self._rows[key] = copy.deepcopy((project, settings))

    def close(self) -> None:
        self.closed = True
        self._rows.clear()
        for running in self._reading.values():
            if not running.done():
                running.set_result(False)
        self._reading.clear()


_CURRENT: ContextVar[FocusReadMemo | None] = ContextVar("project_focus_read_memo", default=None)


def open_pre_model_focus_reads() -> FocusReadMemo:
    """Start this request's pre-model scope; child tasks created afterwards share it."""
    memo = FocusReadMemo()
    _CURRENT.set(memo)
    return memo


def close_pre_model_focus_reads() -> None:
    """End the scope before the first model call (and on every exit path)."""
    memo = _CURRENT.get()
    if memo is not None:
        memo.close()


def current_focus_read_memo() -> FocusReadMemo | None:
    memo = _CURRENT.get()
    return memo if memo is not None and not memo.closed else None


def focus_read_key(user_id: str, chat_id: str, binding: dict[str, Any]) -> str:
    """The exact owner, chat and live binding the rows were authorized for."""
    return json.dumps([user_id, chat_id, binding], sort_keys=True, separators=(",", ":"), default=str)
