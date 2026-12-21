"""Readable notification body text from a message, with embeds as `[Type]` labels.

The single server formatter behind every notification body: chat replies,
Workflow outputs and reminders, for APNs (iOS, macOS, Watch) and Web Push. The
client core has the same rule (`packages/openmates-rust/src/notification_body.rs`)
for web and Apple local notifications; both are held to the shared vectors in
`packages/openmates-rust/src/notification_body_vectors.json`.

Rule (owner, 20 Dec 2026; spec `notifications.body.embed-labels`): an embed or
other non-text content (code, diff, table, image, file, map, event, app skill
result, ...) becomes one short English label in square brackets, such as
`[Code]` or `[Diff]`. Raw content, markdown, JSON and diff syntax never show.
The text before and after it stays as it is. A label on a line of its own joins
the neighbouring lines with a space ("Changed: [Diff] The page now lists...");
repeated identical labels next to each other collapse into one. Other lines of
prose keep their line breaks so the notification shows the first lines.

Deterministic and free of I/O, translation lookups or length limits: callers cut
the result to what their channel shows.
"""

from __future__ import annotations

import json
import re

# Embed `type` values (fenced or bare JSON references) to labels.
EMBED_TYPE_LABELS = {
    "code": "Code", "code_block": "Code", "code_run": "Code",
    "diff": "Diff", "patch": "Diff",
    "sheet": "Sheet", "table": "Sheet", "spreadsheet": "Sheet",
    "document": "Doc", "doc": "Doc", "pdf": "Doc",
    "image": "Image", "image_result": "Image",
    "video": "Video", "audio": "Audio",
    "file": "File",
    "map": "Map", "location": "Map", "place": "Map",
    "event": "Event", "calendar_event": "Event",
    "mermaid": "Diagram", "diagram": "Diagram", "mindmap": "Diagram",
    "math_plot": "Chart", "chart": "Chart", "plot": "Chart",
    "website": "Web", "web": "Web",
}

# App skill results, by app id, to labels; other apps use their title-cased id.
APP_LABELS = {
    "code": "Code", "docs": "Doc", "pdf": "Doc", "sheets": "Sheet",
    "images": "Image", "videos": "Video", "audio": "Audio", "music": "Audio",
    "files": "File", "maps": "Map", "events": "Event", "web": "Web",
}

# Fence info words (first word, lower case) that are not plain code.
FENCE_LANGUAGE_LABELS = {
    "diff": "Diff", "patch": "Diff", "mermaid": "Diagram",
    "csv": "Sheet", "tsv": "Sheet",
}

FALLBACK_LABEL = "File"

# Labels are carried as `\x00Label\x00` until the final pass.
_MARK = "\x00"
_MARK_RE = re.compile(r"\x00([^\x00\n]+)\x00")
_ID_RE = re.compile(r"[a-z][a-z0-9_-]*")
_UUID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_HUNK_RE = re.compile(r"@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@")
_DIFF_LINE_RE = re.compile(r"(?:[-+ ]|@@ |\\ No newline|diff --git |index [0-9a-f])")


def _mark(label: str) -> str:
    return f"{_MARK}{label}{_MARK}"


def embed_label(value: object) -> str:
    """Label of a decoded JSON value: an embed reference or other structured data.

    "" means the value shows nothing (an app skill reference without an app id).
    """
    if not isinstance(value, dict) or not isinstance(value.get("type"), str):
        return "Code"
    kind = value["type"].lower()
    if kind == "app_skill_use":
        app = value.get("app_id")
        if isinstance(app, str) and _ID_RE.fullmatch(app):
            return APP_LABELS.get(app) or app.replace("_", " ").replace("-", " ").title()
        # An app skill reference without a known app id says nothing readable.
        return ""
    return EMBED_TYPE_LABELS.get(kind, FALLBACK_LABEL)


def _partial_label(fragment: str) -> str:
    """Label of a JSON reference that does not parse (cut off mid-stream).

    Only its `type` and `app_id` string fields are read; an app skill reference
    whose app is not known yet, or a fragment without a type, gets no label.
    """
    kind = re.search(r'"type"\s*:\s*"([^"\\]*)"', fragment)
    if not kind:
        return ""
    app = re.search(r'"app_id"\s*:\s*"([^"\\]*)"', fragment)
    return embed_label({"type": kind.group(1), "app_id": app.group(1) if app else None})


def _json_object_end(text: str, start: int) -> int:
    """Index after the `}` closing the object at `start`, or -1 if it never closes."""
    depth, in_string, escaped = 0, False, False
    for index in range(start, len(text)):
        char = text[index]
        if in_string:
            if escaped:
                escaped = False
            elif char == "\\":
                escaped = True
            elif char == '"':
                in_string = False
        elif char == '"':
            in_string = True
        elif char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return index + 1
    return -1


def _replace_fences(text: str) -> str:
    out, cursor = [], 0
    opening = re.compile(r"(?m)(```|~~~)([^\n]*)$")
    while True:
        match = opening.search(text, cursor)
        if not match:
            out.append(text[cursor:])
            return "".join(out)
        out.append(text[cursor:match.start()])
        fence, info = match.group(1), match.group(2).strip()
        # The next same fence closes it; without one the block runs to the end
        # (a reply still streaming).
        close = text.find(fence, match.end())
        body_end = close if close >= 0 else len(text)
        cursor = close + len(fence) if close >= 0 else len(text)
        body = text[match.end():body_end].strip()
        language = info.split()[0].lower() if info else ""
        if language in FENCE_LANGUAGE_LABELS:
            label = FENCE_LANGUAGE_LABELS[language]
        elif body.startswith("{"):
            try:
                label = embed_label(json.loads(body))
            except ValueError:
                label = _partial_label(body)
        else:
            label = "Code"
        out.append(f"\n{_mark(label)}\n" if label else "\n")


def _replace_json_objects(text: str) -> str:
    out, cursor = [], 0
    pattern = re.compile(r'\{\s*"')
    while True:
        match = pattern.search(text, cursor)
        if not match:
            out.append(text[cursor:])
            return "".join(out)
        start = match.start()
        out.append(text[cursor:start])
        end = _json_object_end(text, start)
        if end < 0:
            # A reference cut off mid-stream: drop it to the end of its line.
            line_end = text.find("\n", start)
            label = _partial_label(text[start:] if line_end < 0 else text[start:line_end])
            out.append(_mark(label) if label else "")
            cursor = len(text) if line_end < 0 else line_end
            continue
        try:
            label = embed_label(json.loads(text[start:end]))
        except ValueError:
            label = "Code"
        out.append(_mark(label) if label else "")
        cursor = end


def _replace_diffs(text: str) -> str:
    lines = text.split("\n")
    out: list[str] = []
    index = 0
    while index < len(lines):
        line = lines[index]
        nxt = lines[index + 1] if index + 1 < len(lines) else ""
        header = line.find("--- ")
        starts_header = (header == 0 or (header > 0 and line[header - 1] in " \t")) and nxt.startswith("+++ ")
        starts_hunk = _HUNK_RE.match(line) is not None or line.startswith("diff --git ")
        if not (starts_header or starts_hunk):
            out.append(line)
            index += 1
            continue
        prefix = line[:header] if starts_header else ""
        index += 2 if starts_header else 1
        while index < len(lines) and lines[index] and _DIFF_LINE_RE.match(lines[index]):
            index += 1
        out.append(f"{prefix}\n{_mark('Diff')}")
    return "\n".join(out)


def _replace_tables(text: str) -> str:
    lines = text.split("\n")
    out: list[str] = []
    index = 0
    separator = re.compile(r"^\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?$")
    while index < len(lines):
        if not lines[index].strip().startswith("|"):
            out.append(lines[index])
            index += 1
            continue
        end = index
        while end < len(lines) and lines[end].strip().startswith("|"):
            end += 1
        block = lines[index:end]
        if any(separator.match(row.strip()) for row in block):
            out.append(_mark("Sheet"))
        else:
            out.extend(block)
        index = end
    return "\n".join(out)


def _inline_embed(match: re.Match) -> str:
    words = match.group(1).strip().lower().split()
    if words and words[0].isdigit():
        words = words[1:]
    word = words[0] if len(words) == 1 else ""
    singular = word[:-1] if word.endswith("s") and word[:-1] in EMBED_TYPE_LABELS else word
    return _mark(EMBED_TYPE_LABELS.get(singular, FALLBACK_LABEL))


def notification_body_text(content: str) -> str:
    """Return the notification body of `content`; "" when nothing readable is left."""
    text = (content or "").replace("\r\n", "\n").replace("\r", "\n").replace(_MARK, "")
    text = _replace_fences(text)
    text = _replace_json_objects(text)
    text = _replace_diffs(text)
    text = _replace_tables(text)
    text = re.sub(r"!?\[([^\]\n]*)\]\(embed:[^)\s]*\)", _inline_embed, text)
    text = re.sub(r"!\[[^\]\n]*\]\([^)\s]*\)", _mark("Image"), text)
    text = re.sub(r"\[([^\]\n]+)\]\([^)\s]*\)", r"\1", text)
    text = re.sub(r"\[embed:[^\]\s]*\]|embed:[^\s)\]]+", _mark(FALLBACK_LABEL), text)
    text = re.sub(r"(?m)^[ \t]{0,3}(?:-{3,}|\*{3,}|_{3,})[ \t]*$", "", text)
    text = re.sub(r"(?m)^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+|\d+[.)][ \t]+)", "", text)
    text = re.sub(r"(\*\*|__)(.+?)\1", r"\2", text)
    text = re.sub(r"(?<![\w*])\*(?!\s)([^*\n]+?)(?<!\s)\*(?![\w*])", r"\1", text)
    text = re.sub(r"(?<!\w)_(?!\s)([^_\n]+?)(?<!\s)_(?!\w)", r"\1", text)
    text = re.sub(r"`([^`\n]+)`", r"\1", text)
    text = _UUID_RE.sub("", text)
    lines = [re.sub(r"[ \t\f\v ]+", " ", line).strip() for line in text.split("\n")]
    lines = [line for line in lines if line]
    # A line holding only labels joins its neighbours with a space.
    merged: list[str] = []
    glue = False
    for line in lines:
        label_only = _MARK_RE.sub("", line).strip() == ""
        if merged and (glue or label_only):
            merged[-1] = f"{merged[-1]} {line}"
        else:
            merged.append(line)
        glue = label_only
    body = "\n".join(merged)
    body = re.sub(r"(\x00[^\x00\n]+\x00)(?:[ ]*\1)+", r"\1", body)
    body = _MARK_RE.sub(r"[\1]", body)
    return re.sub(r"[ ]{2,}", " ", body).strip()
