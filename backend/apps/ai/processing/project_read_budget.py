"""Fit one oversized Project file read into the private continuation handoff.

The transient private store caps a continuation at about 200 KB. A single large
file (e.g. a 180 KB Svelte component) used to exceed it on its own, so the model
got "content unavailable" and could not edit the file at all. Instead whole lines
from the middle of the longest file body are left out and the result is marked
truncated; `expected_base` still hashes the whole file, so an update patch on the
shown lines stays valid.
"""
from __future__ import annotations

import copy
from typing import Any, Callable

MAX_SHORTEN_ROUNDS = 12


def _content_holders(value: Any) -> list[dict[str, Any]]:
    """Every dict below `value` that carries a string `content` body."""
    found: list[dict[str, Any]] = []
    stack = [value]
    while stack:
        item = stack.pop()
        if isinstance(item, dict):
            if isinstance(item.get("content"), str):
                found.append(item)
            stack.extend(child for key, child in item.items() if key != "content")
        elif isinstance(item, list):
            stack.extend(item)
    return found


def _without_middle(lines: list[str], drop_chars: int) -> tuple[str, int, int]:
    """Drop whole lines around the middle until at least `drop_chars` are gone.

    Returns the new body and the 1-based first/last omitted line numbers.
    """
    middle = len(lines) // 2
    first = last = middle  # half-open [first, last)
    removed = 0
    while removed < drop_chars and (first > 0 or last < len(lines)):
        if last < len(lines):
            removed += len(lines[last])
            last += 1
        if removed < drop_chars and first > 0:
            first -= 1
            removed += len(lines[first])
    marker = f"[lines {first + 1}-{last} omitted to fit the context]\n"
    return "".join(lines[:first]) + marker + "".join(lines[last:]), first + 1, last


def shorten_reads_to_fit(
    results: list[dict[str, Any]],
    measure: Callable[[list[dict[str, Any]]], int],
    budget: int,
) -> list[dict[str, Any]]:
    """Return `results`, or a copy whose longest file body leaves out middle lines so `measure` fits `budget`.

    The start (imports, setup) and the end of the file stay; a single marker
    line stands where lines were left out. A result that cannot be shortened
    enough is returned as far as it got; the caller's own budget check still
    refuses it.
    """
    size = measure(results)
    if size <= budget:
        return results
    fitted = copy.deepcopy(results)
    holders = _content_holders(fitted)
    if not holders:
        return fitted
    holder = max(holders, key=lambda entry: len(entry["content"]))
    lines = holder["content"].splitlines(keepends=True)
    drop = 0
    for _ in range(MAX_SHORTEN_ROUNDS):
        # Each character costs at least one measured byte, so dropping the excess
        # (plus slack for the note) converges in a few rounds even with escaping.
        drop += size - budget + 2_048
        body, first, last = _without_middle(lines, drop)
        holder["content"] = body
        holder["truncated"] = True
        holder["truncation_note"] = (
            f"Lines {first}-{last} of {len(lines)} are left out to fit the context; the marker line "
            "stands in their place and is not part of the file, so never use it in a patch. "
            "expected_base still covers the whole file, so project_update_file works with a patch "
            "on the shown lines."
        )
        size = measure(fitted)
        if size <= budget:
            break
    return fitted
