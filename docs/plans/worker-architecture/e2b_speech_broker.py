"""E2B-only broker probe for speech dispatch while the media worker is occupied."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from e2b_workers import BACKEND_PATCH, CELERY

IMAGE = "ghcr.io/glowingkitty/openmates-api:v0.36.0-alpha.2"
NETWORK = "worker-study-broker"

# Load the hold task only in the disposable music consumer; the speech worker
# registers the shipped synthesis task from its actual queue configuration.
MEDIA_FIXTURE = """
import time
from backend.core.api.app.tasks.celery_config import app

@app.task(name="worker_study.hold_media_slot")
def hold_media_slot():
    time.sleep(20)
"""

PROBE = """
import json
import logging
import time

logging.disable(logging.CRITICAL)
from backend.core.api.app.tasks.celery_config import app

deadline = time.monotonic() + 50
while time.monotonic() < deadline:
    inspector = app.control.inspect(timeout=1)
    queues = inspector.active_queues() or {}
    music = next((name for name in queues if name.startswith("music@")), None)
    speech = next((name for name in queues if name.startswith("speech@")), None)
    if music and speech:
        break
    time.sleep(0.5)
else:
    raise TimeoutError("The test workers did not subscribe")

assert [item["name"] for item in queues[music]] == ["app_music"]
assert [item["name"] for item in queues[speech]] == ["app_speech"]
registered = app.control.inspect(timeout=1, destination=[speech]).registered() or {}
segment_name = "apps.audio.tasks.assistant_speech_segment"
assert segment_name in registered[speech]
assert not any(name.startswith("apps.music.") for name in registered[speech])
assert "apps.audio.tasks.assistant_speech_billing" not in registered[speech]

hold = app.send_task("worker_study.hold_media_slot", queue="app_music")
deadline = time.monotonic() + 10
while time.monotonic() < deadline:
    active = app.control.inspect(timeout=1, destination=[music]).active() or {}
    if any(item["id"] == hold.id for item in active.get(music, [])):
        break
    time.sleep(0.25)
else:
    raise TimeoutError("The media worker did not take the hold job")

started = time.monotonic()
segment = app.send_task(segment_name, kwargs={"arguments": {}})
result = segment.get(timeout=5, propagate=False)
assert isinstance(result, ValueError) and str(result) == "Missing assistant speech task context"
assert not hold.ready()
print(json.dumps({"speech_dispatch_seconds": round(time.monotonic() - started, 3),
                  "speech_queue": "app_speech", "media_slot_occupied": True}))
"""


def docker(*args: str, timeout: int = 60) -> str:
    """Run a bounded command against the sandbox Docker daemon."""
    return subprocess.check_output(["docker", *args], text=True, timeout=timeout).strip()


def main() -> None:
    """Start two prefork consumers against a disposable broker and verify routing."""
    source = Path(__file__).resolve().parents[3]
    fixture = source / ".worker_study_media.py"
    fixture.write_text(MEDIA_FIXTURE)
    docker("network", "create", NETWORK)
    docker(
        "run", "-d", "--network", NETWORK, "--name", "cache",
        "docker.dragonflydb.io/dragonflydb/dragonfly", "--proactor_threads=1",
        timeout=180,
    )
    common = [
        "--network", NETWORK, "--user", "celeryuser",
        "-e", "CELERY_BROKER_URL=redis://cache:6379/0",
        "-e", "CELERY_RESULT_BACKEND=redis://cache:6379/1",
        "-e", "CELERY_INTERACTIVE_SPEECH=1",
        "-e", "BACKEND_CONFIG_FILE=/app_config/backend_config.yml",
        "-e", "PROVIDER_CONFIG_DIR=/app_config/providers",
        "-v", f"{source / 'config'}:/app_config:ro",
    ]
    for file in BACKEND_PATCH:
        common.extend(["-v", f"{source / 'backend' / file}:/app/backend/{file}:ro"])
    for name in ("music", "speech"):
        queue = f"app_{name}"
        mounts = ["-v", f"{fixture}:/app/worker_study_media.py:ro"] if name == "music" else []
        plugins = ["--include=worker_study_media"] if name == "music" else []
        docker(
            "run", "-d", "--name", name, *common, *mounts, "-e", f"CELERY_QUEUES={queue}",
            IMAGE, *CELERY, "worker", "--pool=prefork", "--concurrency=1",
            f"--queues={queue}", f"--hostname={name}@%h", "--prefetch-multiplier=1",
            *plugins, timeout=360,
        )
    evidence = docker("exec", "speech", "python3", "-c", PROBE, timeout=90)
    print(json.dumps(json.loads(evidence.splitlines()[-1]), sort_keys=True))


if __name__ == "__main__":
    main()
