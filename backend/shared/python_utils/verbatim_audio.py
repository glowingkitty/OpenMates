"""Recognize explicit transcript-only turns and retrieve their resolved audio."""

import json
import re
from collections.abc import Iterable
from typing import Optional

from toon_format import decode

_AUDIO_REFERENCE = re.compile(r"```json[ \t]*\r?\n(.*?)\r?\n```", re.DOTALL)
_RESOLVED_EMBED = re.compile(r"(?m)^```toon[ \t]*\n(.*?)\n```", re.DOTALL)
_PROMPT = re.compile(
    r"\s*(?:please\s+)?transcribe(?:\s+(?:this|the|attached|audio|recording|file|clip)){0,6}"
    r"\s+verbatim(?:\s*[,;:.\-]\s*(?:no commentary|without commentary))?\s*[:.!]?\s*",
    re.IGNORECASE,
)


def verbatim_audio_reference_count(content: Optional[str]) -> int:
    """Return the number of recording references in a transcript-only request."""
    if not content:
        return 0
    references = _AUDIO_REFERENCE.findall(content)
    if not references or not _PROMPT.fullmatch(_AUDIO_REFERENCE.sub("", content)):
        return 0
    for reference in references:
        try:
            row = json.loads(reference)
        except (TypeError, ValueError):
            return 0
        if not isinstance(row, dict) or row.get("type") != "audio-recording" or not row.get("embed_id"):
            return 0
    return len(references)


def resolved_verbatim_audio_reply(
    content: Optional[str],
    message_id: str,
    history: Iterable,
) -> Optional[str]:
    """Copy original transcript text from the same message's resolved embeds."""
    count = verbatim_audio_reference_count(content)
    if not count:
        return None
    current = next((message for message in history if message.message_id == message_id and message.role == "user"), None)
    if current is None:
        return None
    transcripts = []
    for block in _RESOLVED_EMBED.findall(current.content):
        try:
            embed = decode(block)
        except (TypeError, ValueError):
            return None
        if not isinstance(embed, dict) or embed.get("type") != "audio-recording":
            return None
        transcript = embed.get("transcript")
        if not isinstance(transcript, str):
            return None
        transcripts.append(transcript)
    if len(transcripts) != count:
        return None
    return "\n\n".join(transcripts)
