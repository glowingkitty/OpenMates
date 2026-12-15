"""AssemblyAI provider: streaming text-to-speech for live voice calls."""

from .realtime import ASSEMBLYAI_TTS_MODEL, AssemblyAIRealtimeError, AssemblyAIRealtimeSession

__all__ = ["ASSEMBLYAI_TTS_MODEL", "AssemblyAIRealtimeError", "AssemblyAIRealtimeSession"]
