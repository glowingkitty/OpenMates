"""Admission for explicitly requested transcription of a Project recording."""

import re


_REQUEST = re.compile(
    r"(?:^|[.!?\n]\s*)(?:please\s+|(?:can|could|would) you\s+)?"
    r"(?:transcribe\s+|(?:write|make|create)\s+(?:a\s+)?transcript\s+(?:of|for)\s+)\S",
    re.IGNORECASE,
)
_NEGATION = re.compile(
    r"\b(?:no|never|avoid|without|do not|don't)\b[^.!?\n]{0,40}\b(?:transcribe|transcript|transcription)\b",
    re.IGNORECASE,
)


def requests_project_transcription(text: str | None) -> bool:
    """Keep automatic or inferred speech recognition out of Project processing."""
    return bool(text and _REQUEST.search(text.lstrip()) and not _NEGATION.search(text))
