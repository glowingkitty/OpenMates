"""Server-only rollout settings for signed-in voice calls."""

from hashlib import sha256
import os
import shutil

HAIKU_VOICE_MODEL = "anthropic/claude-haiku-5-5"
MERCURY_VOICE_MODEL = "inception/mercury-3"

# Models that passed the call questions; the first one is the default.
CALL_MODELS: tuple[str, ...] = ("openai/gpt-6-luna", "anthropic/claude-haiku-5-5")


def call_model_candidates(preference: str | None) -> list[str]:
    """Return the chosen call model first, then the others in order as fallback.

    An unknown or empty preference is ignored, which gives the default order.
    """
    if preference not in CALL_MODELS:
        return list(CALL_MODELS)
    return [preference, *(model for model in CALL_MODELS if model != preference)]


def fast_voice_model() -> str | None:
    """Return the direct opening route for new calls, or the legacy path."""
    enabled = os.environ.get("OPENMATES_FAST_VOICE_ENABLED")
    if enabled is None:
        enabled = "1" if os.environ.get("OPENMATES_DEPLOYMENT_MODE") == "official_cloud" else "0"
    if enabled != "1":
        return None
    return {
        "haiku": HAIKU_VOICE_MODEL,
        "mercury": MERCURY_VOICE_MODEL,
    }.get(os.environ.get("OPENMATES_FAST_VOICE_MODEL", "mercury"))


def early_call_opening_enabled() -> bool:
    """Return whether the short call opening may play while the turn save still runs.

    Only "1" in OPENMATES_FAST_VOICE_EARLY_OPENING turns it on. The opening still
    needs its safety decision, permission and credit first; the encrypted save of
    the turn is awaited afterwards and gates only the opening's own chat record.
    """
    return os.environ.get("OPENMATES_FAST_VOICE_EARLY_OPENING") == "1"


def call_engine_program(user_id: str) -> str | None:
    """Return the voice engine for this account's calls; off by default and without the program.

    "1" in OPENMATES_FAST_VOICE_DIRECT_ANSWER turns it on for everybody. Otherwise
    OPENMATES_FAST_VOICE_DIRECT_ACCOUNTS lists the sha256 of each permitted user id.
    """
    listed = os.environ.get("OPENMATES_FAST_VOICE_DIRECT_ACCOUNTS", "").replace(" ", "").split(",")
    if (os.environ.get("OPENMATES_FAST_VOICE_DIRECT_ANSWER") != "1"
            and sha256(user_id.encode()).hexdigest() not in listed):
        return None
    return shutil.which(os.environ.get("OPENMATES_VOICE_ENGINE_PATH", "openmates-voice-engine"))
