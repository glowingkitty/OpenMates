"""Fixed worker layouts for the protected signed-in voice benchmark."""

from copy import deepcopy
from pathlib import Path

VOICE_SPEC = "real-inference-web-voice-processing.spec.ts"
CASES = {f"worker benchmark {name}": name for name in ("baseline", "lite", "standard")}
BENCHMARK_CASES = frozenset((VOICE_SPEC, title) for title in CASES)
FIXTURE_MODULE = "--include=ci_worker_speech_fixture"
FIXTURE_TARGET = "/app/ci_worker_speech_fixture.py"

CORE = "persistence,health_check,server_stats,demo,e2e_tests,push,leaderboard"
GENERAL = ("email", "user_init", "reminder", "app_social_media")
USER_WORK = ("user_tasks", "workflow")
HEAVY = ("app_images", "app_music", "app_videos", "app_pdf", "app_docs", "app_code")
AI = "app_ai,app_ai_routing"


def layout(mode: str) -> dict[str, tuple[str, int, int]]:
    """Return each worker's queues, prefork slots, and memory cap in MiB."""
    if mode == "baseline":
        return {
            "core-worker": (CORE, 1, 1536),
            "ai-worker": ("app_ai", 2, 1536),
            "routing-worker": ("app_ai_routing", 2, 1536),
            **{
                ("speech-worker" if queue == "app_music" else f"{queue.replace('_', '-')}-worker"):
                (queue, 1, 1536)
                for queue in GENERAL + USER_WORK + HEAVY
            },
        }
    if mode == "lite":
        return {
            "ai-worker": (AI + ",app_speech", 2, 1250),
            "core-worker": (",".join((CORE,) + GENERAL + USER_WORK + HEAVY), 1, 1200),
        }
    if mode == "standard":
        return {
            "ai-worker": (AI + ",app_speech", 3, 2000),
            "core-worker": (",".join((CORE,) + GENERAL), 1, 1500),
            "user-work-worker": (",".join(USER_WORK), 1, 1500),
            "heavy-worker": (",".join(HEAVY), 1, 2000),
        }
    raise ValueError("Invalid worker benchmark layout")


def speech_worker(mode: str | None) -> str:
    return "ai-worker" if mode in {"lite", "standard"} else "speech-worker"


def configure_workers(services: dict, template: dict, mode: str, mib: int) -> None:
    """Reuse the protected lane's worker image, mounts, and isolated network."""
    split = "0" if mode == "baseline" else "1"
    services["api"]["environment"]["CELERY_INTERACTIVE_SPEECH"] = split
    for name, (queues, slots, limit) in layout(mode).items():
        worker = deepcopy(template)
        worker["environment"].update(CELERY_QUEUES=queues, CELERY_INTERACTIVE_SPEECH=split)
        worker["command"] = [
            part for part in template["command"]
            if not part.startswith(("--queues=", "--concurrency="))
        ] + ["--pool=prefork", f"--queues={queues}", f"--concurrency={slots}", "--prefetch-multiplier=1"]
        worker["mem_limit"] = limit * mib
        services[name] = worker


def install_speech_fixture(profile: dict, private: Path) -> Path:
    """Mount the trusted fixture on the AI worker after protected admission."""
    source = private / "ci_worker_speech_fixture.py"
    with source.open("xb") as handle:
        handle.write(Path(__file__).with_name(source.name).read_bytes())
    source.chmod(0o644)
    worker = profile["services"]["ai-worker"]
    worker["volumes"].append({
        "type": "bind", "source": str(source), "target": FIXTURE_TARGET,
        "read_only": True, "bind": {"create_host_path": False},
    })
    worker["command"].append(FIXTURE_MODULE)
    return source
