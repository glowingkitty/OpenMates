"""Fixture for the protected worker benchmark's single spoken geography answer."""

import os
import re

from backend.shared.providers.groq.safeguard import (
    AudioSpeechSafeguardResult,
    GroqSafeguardClient,
)


if not all(os.environ.get(key) == value for key, value in {
    "CI": "true",
    "OPENMATES_CI_ISOLATED": "1",
    "OPENMATES_CI_REAL_WEB_VOICE": "1",
    "OPENMATES_CI_REAL_INFERENCE": "1",
    "SERVER_ENVIRONMENT": "development",
}.items()) or os.environ.get("OPENMATES_CI_AI_FIXTURES") == "1":
    raise RuntimeError("The speech fixture requires the protected worker benchmark")

_original = GroqSafeguardClient.classify_audio_speech
_answer = re.compile(
    r"(?:(?:the capital (?:city )?of France is )?Paris"
    r"|Paris is the capital (?:city )?of France|France['’]s capital is Paris)[.!]?",
    re.IGNORECASE,
)


async def classify_benchmark_answer(self, *, text: str, voice: str, accent: str,
                                    style: str, trusted_narration: bool = False):
    """Supply the remote classifier verdict for the benchmark answer only."""
    if trusted_narration and _answer.fullmatch(text.strip()):
        return AudioSpeechSafeguardResult(approved=True, category="benchmark_geography", raw_decision="allow")
    return await _original(
        self, text=text, voice=voice, accent=accent, style=style,
        trusted_narration=trusted_narration,
    )


GroqSafeguardClient.classify_audio_speech = classify_benchmark_answer
