"""Which providers speak live calls, in which order, with which voices.

``VOICE_CALL_TTS_PROVIDERS`` (comma separated) sets the order; the first entry is
the default and the rest are fallbacks. AssemblyAI is the default; set it to
``elevenlabs,assemblyai`` to make ElevenLabs primary.
"""
from __future__ import annotations

import os
import re
from types import MappingProxyType
from typing import Any

from backend.apps.ai.assistant_speech.projection import VOICE_DELIVERY_CUES
from backend.apps.audio.assistant_speech.speech_failover import FailoverSpeechSession
from backend.shared.providers.assemblyai import AssemblyAIRealtimeSession

PROVIDER_ORDER_ENV = "VOICE_CALL_TTS_PROVIDERS"
DEFAULT_PROVIDER_ORDER = ("assemblyai", "elevenlabs")

# One AssemblyAI voice per Mate, matching the gender of its ElevenLabs voice.
ASSEMBLYAI_VOICES_EN = MappingProxyType({
    "ace": "aai-charlotte", "burton": "aai-peter", "colin": "aai-gregorio",
    "denise": "aai-nancy", "elton": "aai-montgomery", "finn": "aai-hoyt",
    "george": "aai-irwin", "hiro": "aai-ernest", "leon": "aai-wallace",
    "lisa": "aai-selena", "makani": "aai-kyla", "mark": "aai-arvid",
    "melvin": "aai-arno", "monika": "aai-darla", "scarlett": "aai-kendra",
    "sophia": "aai-selena", "suki": "aai-lawanda",
})
# AssemblyAI currently offers one female and two male German library voices.
_FEMALE = frozenset({"ace", "denise", "lisa", "makani", "monika", "scarlett", "sophia", "suki"})
_GERMAN_MALE = ("aai-gunther", "aai-horstpeter")
ASSEMBLYAI_VOICES_DE = MappingProxyType({
    key: "aai-magdalena" if key in _FEMALE else _GERMAN_MALE[index % 2]
    for index, key in enumerate(ASSEMBLYAI_VOICES_EN)
})
# Other languages the model speaks use AssemblyAI's default voice of that language.
_OTHER_VOICES = MappingProxyType({
    "es": ("spanish", "aai-antonioluis"), "fr": ("french", "aai-donatien"),
    "it": ("italian", "aai-giada"), "pt": ("portuguese", "aai-nelson"),
})
_CUE_TAG = re.compile(r"\[(?:" + "|".join(map(re.escape, VOICE_DELIVERY_CUES)) + r")\]\s*")


def provider_order() -> tuple[str, ...]:
    names = tuple(name.strip().lower() for name in os.getenv(PROVIDER_ORDER_ENV, "").split(",") if name.strip())
    unknown = [name for name in names if name not in DEFAULT_PROVIDER_ORDER]
    if unknown:
        raise ValueError(f"Unknown {PROVIDER_ORDER_ENV} entry")
    return names or DEFAULT_PROVIDER_ORDER


def assemblyai_voice(profile_key: str, language: str | None) -> tuple[str, str]:
    """Return (voice_id, language name) for a Mate and response language."""
    code = (language or "en").lower().replace("_", "-").split("-")[0]
    if code == "de":
        return ASSEMBLYAI_VOICES_DE[profile_key], "german"
    if code in _OTHER_VOICES:
        name, voice = _OTHER_VOICES[code]
        return voice, name
    return ASSEMBLYAI_VOICES_EN[profile_key], "english"


class _PlainTextAssemblyAI(AssemblyAIRealtimeSession):
    """AssemblyAI would read ElevenLabs delivery tags aloud, so drop them.

    Coverage and submitted counts stay in original characters.
    """

    def __init__(self, **kwargs: Any) -> None:
        super().__init__(**kwargs)
        self._removed = 0

    async def append_text(self, text: str) -> None:
        plain = _CUE_TAG.sub("", text)
        await super().append_text(plain)
        self._removed += len(text) - len(plain)
        self.submitted_characters += len(text) - len(plain)


def create_call_speech_session(*, profile: Any, language: str | None, secrets_manager: Any,
                               max_session_seconds: float, max_input_characters: int,
                               max_audio_bytes: int, call_socket: Any = None, raw_pcm: bool = False) -> FailoverSpeechSession:
    def elevenlabs() -> Any:
        from backend.shared.providers.elevenlabs.realtime import ElevenLabsRealtimeSession
        return ElevenLabsRealtimeSession(
            voice_id=str(profile.elevenlabs_request()["voice_id"]), secrets_manager=secrets_manager,
            max_session_seconds=max_session_seconds, max_input_characters=max_input_characters,
            max_audio_bytes=max_audio_bytes, call_socket=call_socket, raw_pcm=raw_pcm)

    def assemblyai() -> Any:
        voice_id, language_name = assemblyai_voice(profile.key, language)
        return _PlainTextAssemblyAI(
            voice_id=voice_id, language=language_name, secrets_manager=secrets_manager, raw_pcm=raw_pcm,
        )

    factories = {"elevenlabs": elevenlabs, "assemblyai": assemblyai}
    return FailoverSpeechSession(
        [(name, factories[name]) for name in provider_order()], audio_bytes_per_ms=48 if raw_pcm else 16,
    )
