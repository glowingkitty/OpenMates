"""Server-only rollout settings for signed-in voice calls."""

import os

HAIKU_VOICE_MODEL = "anthropic/claude-haiku-5-5"
MERCURY_VOICE_MODEL = "inception/mercury-3"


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
