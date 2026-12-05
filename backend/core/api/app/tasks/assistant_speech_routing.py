"""Queue selection for foreground assistant speech synthesis."""

import os

# Enable publishing after the interactive consumer has been started. The music
# worker retains the task registration so it can finish previously queued work.
SPEECH_SEGMENT_QUEUE = (
    "app_speech" if os.environ.get("CELERY_INTERACTIVE_SPEECH") == "1" else "app_music"
)
