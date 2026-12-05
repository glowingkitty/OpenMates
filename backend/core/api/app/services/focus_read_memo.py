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

import copy
import json
from contextvars import ContextVar
from typing import Any


class FocusReadMemo:
    """Authorized (Project, settings) rows of one request, until the scope closes."""

    def __init__(self) -> None:
        self._rows: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
        self.closed = False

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
