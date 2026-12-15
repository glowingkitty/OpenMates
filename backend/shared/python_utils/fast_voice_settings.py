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
