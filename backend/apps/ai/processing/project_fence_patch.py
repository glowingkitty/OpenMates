"""Canonical form of a model-written ```diff:<Project path> fence, without reading the file.

The appliers (cloud sandbox, machine CLI, browser preview) accept only an exact
unified diff: file headers, hunk counts and new-file coordinates must all agree.
Models write the changed lines correctly but often miscount a hunk, leave out the
file headers or drop the space prefix of an empty context line. Those parts are
derived from the hunk lines themselves, so they are rebuilt here. Where each hunk
applies (its old start) and every context and removed line stay exactly as the
model wrote them; the applier still refuses a patch that does not match the file.
"""

from __future__ import annotations

import re

_HUNK = re.compile(r"^@@ -(\d+)(?:,\d+)? \+\d+(?:,\d+)? @@(.*)$")
_EXACT_HUNK = re.compile(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@")
_NO_NEWLINE = "\\ No newline at end of file"


def canonical_fence_patch(path: str, patch: str) -> str:
    """The fence diff with headers, hunk counts and new starts rebuilt; unchanged when it has no hunks."""
    rows = patch.replace("\r\n", "\n").split("\n")
    if rows and rows[-1] == "":
        rows.pop()
    hunks: list[tuple[int, str, list[str]]] = []
    for row in rows:
        match = _HUNK.match(row)
        if match:
            hunks.append((int(match.group(1)), match.group(2), []))
        elif hunks:
            # An empty row inside a hunk is an empty context line whose space was dropped.
            hunks[-1][2].append(row if row else " ")
        elif not row.startswith(("---", "+++", "diff ", "index ")) and row.strip():
            return patch  # Text before the first hunk that is not a header: leave it to the applier.
    if not hunks:
        return patch
    if _already_exact(path, rows, hunks):
        return patch
    out = [f"--- a/{path}", f"+++ b/{path}"]
    shift = 0
    for old_start, tail, lines in hunks:
        if any(line[:1] not in (" ", "-", "+") and line != _NO_NEWLINE for line in lines):
            return patch  # A row without a diff prefix has no safe meaning: leave it to the applier.
        while lines and lines[-1] == " ":
            lines.pop()  # Trailing blank rows belong to the fence, not to the hunk.
        old_count = sum(1 for line in lines if line[:1] in (" ", "-"))
        new_count = sum(1 for line in lines if line[:1] in (" ", "+"))
        new_start = (old_start if old_count else old_start + 1) + shift
        if new_count == 0:
            new_start -= 1
        out.append(f"@@ -{old_start},{old_count} +{new_start},{new_count} @@{tail}")
        out.extend(lines)
        shift += new_count - old_count
    return "\n".join(out) + "\n"


def _already_exact(path: str, rows: list[str], hunks: list[tuple[int, str, list[str]]]) -> bool:
    """True when the fence already is the exact diff, so it is passed on byte for byte."""
    headers = [row for row in rows if row.startswith(("---", "+++"))][:2]
    if headers != [f"--- a/{path}", f"+++ b/{path}"] and headers != [f"--- {path}", f"+++ {path}"]:
        return False
    if any(not row for row in rows):
        return False
    declared = [_EXACT_HUNK.match(row) for row in rows if row.startswith("@@")]
    shift = 0
    for match, (old_start, _tail, lines) in zip(declared, hunks):
        old_count = sum(1 for line in lines if line[:1] in (" ", "-"))
        new_count = sum(1 for line in lines if line[:1] in (" ", "+"))
        new_start = (old_start if old_count else old_start + 1) + shift - (0 if new_count else 1)
        given = [int(value) if value is not None else 1 for value in match.group(2, 3, 4)]
        if given != [old_count, new_start, new_count]:
            return False
        shift += new_count - old_count
    return True
