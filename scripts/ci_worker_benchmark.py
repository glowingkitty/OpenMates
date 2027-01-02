"""Fixed worker layouts for the protected signed-in voice benchmark."""

from copy import deepcopy

VOICE_SPEC = "real-inference-web-voice-processing.spec.ts"
CASES = {f"worker benchmark {name}": name for name in ("baseline", "lite", "standard")}
TEXT_CASES = {f"worker benchmark text {mode}": mode for mode in CASES.values()}
# The voice turn as production runs it: the dev-only warm chat transport off.
PRODUCTION_PATH_CASE = "voice turn on the production path without the warm chat transport"
# Ten spoken questions at laptop and phone size, without and with the voice engine.
SPOKEN_QUESTIONS_CASE = "ten spoken questions on the ordinary path"
VOICE_ENGINE_CASE = "ten spoken questions with the voice engine"
# The quality question set (scripts/fixtures/quality-questions), spoken on
# today's path, spoken with the engine, and the same questions typed.
QUALITY_ORDINARY_CASE = "quality questions on the ordinary path"
QUALITY_ENGINE_CASE = "quality questions with the voice engine"
QUALITY_TYPED_CASE = "quality questions typed"
QUALITY_CASES = frozenset({QUALITY_ORDINARY_CASE, QUALITY_ENGINE_CASE, QUALITY_TYPED_CASE})
# Whole conversations inside one call (follow-ups, talking over the answer, mute, a bad connection).
CONVERSATIONS_CASE = "conversations with the voice engine"
# The same question as the first and as the third one of a call.
PAIRS_CASE = "question pairs with the voice engine"
# Calls in a row on a phone in Safari's engine, with the loudspeaker's echo in the microphone.
SAFARI_CASE = "ten calls in the engine of Safari"
# These cases hand out the record of their turns.
CONVERSATION_CASES = frozenset({CONVERSATIONS_CASE, PAIRS_CASE, SAFARI_CASE})
VOICE_ENGINE_CASES = frozenset({VOICE_ENGINE_CASE, QUALITY_ENGINE_CASE, *CONVERSATION_CASES})
PRODUCTION_PATH_CASES = frozenset({PRODUCTION_PATH_CASE, SPOKEN_QUESTIONS_CASE, VOICE_ENGINE_CASE,
                                   QUALITY_ORDINARY_CASE, QUALITY_ENGINE_CASE, QUALITY_TYPED_CASE,
                                   *CONVERSATION_CASES})
BENCHMARK_CASES = frozenset(
    (VOICE_SPEC, title) for title in CASES.keys() | TEXT_CASES.keys() | PRODUCTION_PATH_CASES
)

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


def verify_text_measurements(values: dict, commit: str, mode: str) -> None:
    """Admit only six bounded first-token results and their matching error count."""
    if (
        values.keys() != {"sourceCommit", "workerProfile", "firstTokenMs", "requests", "errors"}
        or values["sourceCommit"] != commit
        or values["workerProfile"] != mode
        or type(values["requests"]) is not int or values["requests"] != 6
        or type(values["firstTokenMs"]) is not list or len(values["firstTokenMs"]) != 6
        or type(values["errors"]) is not int
        or values["errors"] != values["firstTokenMs"].count(None)
        or any(sample is not None and (type(sample) is not int or not 0 <= sample <= 45_000)
               for sample in values["firstTokenMs"])
    ):
        raise ValueError("Scoped text benchmark receipt has invalid measurements")
