# backend/apps/ai/testing/mock_replay.py
# Marker detection, fixture loading, and Redis stream replay for E2E test mocking.
#
# When a user message contains <<<TEST_MOCK:fixture_id>>> or <<<TEST_MOCK:fixture_id:speed>>>,
# the Celery task skips real LLM inference and skill API calls, replaying pre-recorded
# fixture data through the same Redis pub/sub channels. Everything else (WebSocket,
# encryption, billing preflight, persistence) remains real. Explicit committed
# postprocessing metadata replaces that inference stage when provided.
#
# Security: All functions return None / no-op when SERVER_ENVIRONMENT == "production".
#
# Architecture context: See docs/contributing/guides/testing.md ("E2E Mock/Replay System")

import asyncio
import contextvars
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import TYPE_CHECKING, Any, Dict, List, Optional, Tuple

from backend.apps.ai.processing.preprocessor import PreprocessingResult
from backend.apps.ai.skills.ask_skill import AskSkillRequest
from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.chat_recovery_service import ChatRecoveryService
from backend.core.api.app.services.chat_unread_counter import increment_and_publish_unread
from backend.shared.python_utils.chat_completion_recovery_job import build_sealed_recovery_job_data

if TYPE_CHECKING:
    from backend.apps.ai.processing.postprocessor import PostProcessingResult

from backend.shared.python_utils.voice_call_admission import paused_voice_delivery

logger = logging.getLogger(__name__)


def _assistant_message_id(task_id: str, request_data: AskSkillRequest) -> str:
    return getattr(request_data, "continuation_message_id", None) or task_id


# Directory where fixture JSON files are stored
FIXTURES_DIR = Path(__file__).parent / "fixtures"

# ContextVar that holds the active FixtureRecorder while a TEST_RECORD task runs.
#
# Why a ContextVar:
#   `ask_skill_task._async_process_ai_skill_ask_task` owns the per-task recorder
#   instance as a local variable, but `main_processor._publish_skill_status` (in
#   a different module) is the single choke point for every skill_execution_status
#   event we need to capture. Threading the recorder through ~9 deep call sites
#   would be invasive; a ContextVar scopes the recorder to the current async task
#   without any plumbing and is safe under Celery prefork (each task runs in its
#   own process-local context copy).
#
# Use `set_active_fixture_recorder(recorder)` in ask_skill_task after constructing
# the recorder, and `get_active_fixture_recorder()` inside main_processor to
# append skill events to the fixture as they are published.
_active_fixture_recorder: contextvars.ContextVar[Optional[Any]] = contextvars.ContextVar(
    "_active_fixture_recorder", default=None
)


def set_active_fixture_recorder(recorder: Optional[Any]) -> None:
    """Bind the given FixtureRecorder to the current async context for skill capture."""
    _active_fixture_recorder.set(recorder)


def get_active_fixture_recorder() -> Optional[Any]:
    """Return the FixtureRecorder bound to the current async context (or None)."""
    return _active_fixture_recorder.get()

# Regex to detect mock/record markers in message text.
# Formats:
#   <<<TEST_MOCK:fixture_id>>>                 — replay fixture with its default speed
#   <<<TEST_MOCK:fixture_id:speed_profile>>>   — replay with speed override
#   <<<TEST_RECORD:fixture_id>>>               — record real response to fixture file
_MARKER_PATTERN = re.compile(
    r"<<<TEST_(MOCK|RECORD):([a-zA-Z0-9_-]+)(?::([a-zA-Z0-9_]+))?\s*>>>"
)

# Speed profiles: maps profile name to inter-chunk delay in milliseconds
SPEED_PROFILES = {
    "slow": 50,      # ~60 tokens/s (e.g., Claude Opus thinking)
    "medium": 20,    # ~150 tokens/s (e.g., GPT-4o, Claude Sonnet)
    "fast": 5,       # ~500 tokens/s (e.g., Cerebras, Groq)
    "instant": 0,    # No delay — fastest test execution
}

DEFAULT_SPEED_PROFILE = "instant"
# Give the web client enough time to mount the active chat stream consumer after
# ai_typing_started before mock chunks arrive. Instant mock fixtures otherwise
# finish before CI browsers observe the transient stream.
DEFAULT_INITIAL_CHUNK_DELAY_MS = 1000


def _contains_focus_mode_activation_embed(content: str) -> bool:
    return '"type":"focus_mode_activation"' in content or '"type": "focus_mode_activation"' in content


def detect_marker(content: str) -> Optional[Tuple[str, str, Optional[str]]]:
    """
    Detect a TEST_MOCK or TEST_RECORD marker in message content.

    Returns:
        Tuple of (mode, fixture_id, speed_override) where:
            mode: "mock" or "record"
            fixture_id: identifier for the fixture file
            speed_override: optional speed profile override (only for mock mode)
        Returns None if no marker found or if running in production.
    """
    # SECURITY: Never honor markers in production
    if os.getenv("SERVER_ENVIRONMENT", "production") == "production":
        return None

    match = _MARKER_PATTERN.search(content)
    if not match:
        return None

    mode = match.group(1).lower()  # "mock" or "record"
    fixture_id = match.group(2)
    speed_override = match.group(3)  # None if not provided

    return (mode, fixture_id, speed_override)


def strip_marker(content: str) -> str:
    """Remove the TEST_MOCK/TEST_RECORD marker from message content."""
    return _MARKER_PATTERN.sub("", content).rstrip()


def get_chunk_delay_seconds(speed_profile: Optional[str]) -> float:
    """
    Convert a speed profile name to inter-chunk delay in seconds.

    Args:
        speed_profile: One of "slow", "medium", "fast", "instant", or None.
                       Falls back to DEFAULT_SPEED_PROFILE if None or unknown.

    Returns:
        Delay in seconds between streaming chunks.
    """
    if speed_profile and speed_profile in SPEED_PROFILES:
        return SPEED_PROFILES[speed_profile] / 1000.0
    return SPEED_PROFILES[DEFAULT_SPEED_PROFILE] / 1000.0


def get_fixture_chunk_delay_seconds(fixture_data: Dict[str, Any], speed_profile: Optional[str]) -> float:
    """Return fixture-specific inter-chunk delay, falling back to speed profile."""
    chunk_delay_ms = fixture_data.get("chunk_delay_ms")
    if isinstance(chunk_delay_ms, int) and chunk_delay_ms >= 0:
        return chunk_delay_ms / 1000.0
    return get_chunk_delay_seconds(speed_profile)


def get_fixture_initial_delay_seconds(fixture_data: Dict[str, Any]) -> float:
    """Return the delay between typing-start and the first mocked stream chunk."""
    initial_delay_ms = fixture_data.get("initial_delay_ms")
    if isinstance(initial_delay_ms, int) and initial_delay_ms >= 0:
        return initial_delay_ms / 1000.0
    return DEFAULT_INITIAL_CHUNK_DELAY_MS / 1000.0


def load_fixture(fixture_id: str) -> Dict[str, Any]:
    """
    Load a fixture JSON file by its ID.

    Args:
        fixture_id: The fixture identifier (maps to fixtures/{fixture_id}.json)

    Returns:
        Parsed fixture data.

    Raises:
        FileNotFoundError: If the fixture file does not exist.
        json.JSONDecodeError: If the fixture file is not valid JSON.
    """
    fixture_path = FIXTURES_DIR / f"{fixture_id}.json"
    if not fixture_path.exists():
        raise FileNotFoundError(
            f"Test fixture not found: {fixture_path}. "
            f"Record it first with <<<TEST_RECORD:{fixture_id}>>> or create it manually."
        )

    with open(fixture_path, "r", encoding="utf-8") as f:
        data = json.load(f)

    response = data.get("response") or data.get("final_response", "")
    logger.info(
        f"[MOCK] Loaded fixture '{fixture_id}' "
        f"(response={len(response)} chars, "
        f"{len(data.get('skill_executions', []))} skill executions)"
    )
    return data


def build_preprocessing_result(fixture_data: Dict[str, Any]) -> PreprocessingResult:
    """
    Build a synthetic PreprocessingResult from fixture data.

    The PreprocessingResult is needed by billing preflight validation and postprocessing.
    It contains the model selection, category, title, etc. from the original recorded response.
    """
    preprocessing = fixture_data.get("preprocessing", {})

    return PreprocessingResult(
        can_proceed=preprocessing.get("can_proceed", True),
        category=preprocessing.get("category", "general_knowledge"),
        title=preprocessing.get("title"),
        icon_names=preprocessing.get("icon_names"),
        selected_mate_id=preprocessing.get("mate_id", "default"),
        selected_main_llm_model_id=preprocessing.get("selected_model_id"),
        selected_main_llm_model_name=preprocessing.get("selected_model_name"),
        chat_summary=preprocessing.get("chat_summary"),
        chat_tags=preprocessing.get("chat_tags", []),
        relevant_app_skills=preprocessing.get("relevant_app_skills", []),
        llm_response_temp=preprocessing.get("llm_response_temp"),
        complexity=preprocessing.get("complexity"),
    )


def fixture_answering_mate_id(preprocessing_result: PreprocessingResult, mates: List[Any]) -> Optional[str]:
    """The Mate that answers a replayed turn.

    Many fixtures record the placeholder mate "default". A real turn is always
    answered by a real Mate (the one of its category), so a replayed call turn
    speaks in that Mate's voice instead of staying silent.
    """
    known = {getattr(mate, "id", None) for mate in mates}
    if preprocessing_result.selected_mate_id in known:
        return preprocessing_result.selected_mate_id
    return next(
        (mate.id for mate in mates if getattr(mate, "category", None) == preprocessing_result.category),
        None,
    )


def build_fixture_postprocessing_result(fixture_data: Dict[str, Any]) -> Optional["PostProcessingResult"]:
    """Validate explicitly committed metadata without invoking a decision model.

    Fixtures without this section retain their existing postprocessing behavior.
    Reject unknown keys instead of silently accepting misspelled fixture fields.
    """
    if "postprocessing" not in fixture_data:
        return None
    from backend.apps.ai.processing.postprocessor import PostProcessingResult

    metadata = fixture_data["postprocessing"]
    if not isinstance(metadata, dict) or set(metadata) - set(PostProcessingResult.model_fields):
        raise ValueError("Invalid fixture postprocessing metadata fields")
    return PostProcessingResult.model_validate(metadata, strict=True)


def _split_response_into_chunks(response: str) -> List[str]:
    """
    Split a full response into progressive cumulative chunk strings.

    Returns a list where each entry is the response content up to that point
    (i.e., response[:boundary]). The last entry is always the full response.

    Splits at paragraph breaks (\\n\\n), then sentence ends (. ),
    falling back to ~80-char word boundaries for long runs without punctuation.
    """
    if not response:
        return [response] if response == "" else []

    boundaries: List[int] = []
    pos = 0

    while pos < len(response):
        # Look for next paragraph break
        para_idx = response.find("\n\n", pos)
        if para_idx != -1 and para_idx < pos + 200:
            boundaries.append(para_idx + 2)
            pos = para_idx + 2
            continue

        # Look for next sentence end
        sent_idx = response.find(". ", pos)
        if sent_idx != -1 and sent_idx < pos + 200:
            boundaries.append(sent_idx + 2)
            pos = sent_idx + 2
            continue

        # Fallback: word boundary around ~80 chars
        target = pos + 80
        if target >= len(response):
            break
        space_idx = response.find(" ", target)
        if space_idx != -1:
            boundaries.append(space_idx + 1)
            pos = space_idx + 1
        else:
            break

    # Build cumulative chunks from boundaries
    chunks = [response[:b] for b in boundaries]

    # Always end with the full response
    if not chunks or chunks[-1] != response:
        chunks.append(response)

    return chunks


async def _dispatch_fixture_memory_writes(
    fixture_data: Dict[str, Any],
    request_data: AskSkillRequest,
    cache_service: CacheService,
) -> None:
    """Run the fixture's `memory_writes` (save_memory arguments) through the real job protocol.

    Mock replay skips the main processor, so without this no client could ever
    receive a memory_write_job. Each entry is dispatched exactly like a model
    tool call; only capable, eligible requests (save_memory_enabled) get them.
    """
    writes = fixture_data.get("memory_writes") or []
    if not writes:
        return
    from backend.apps.ai.processing.memory_write_tool import dispatch_save_memory, save_memory_enabled
    if not save_memory_enabled(request_data):
        logger.info("[MOCK] Fixture declares memory_writes but the client lacks memory_write_jobs")
        return
    for arguments in writes:
        result = await dispatch_save_memory(
            arguments=arguments, request=request_data, approved_memories=[],
            cache_service=cache_service, log_prefix="[MOCK]",
        )
        logger.info("[MOCK] Fixture memory write status=%s", result.get("status"))


async def _dispatch_fixture_task_creates(
    fixture_data: Dict[str, Any], request_data: AskSkillRequest, **services: Any,
) -> None:
    """Hand the fixture's `task_creates` (openmates_task blocks) to the real Task job protocol.

    Mock replay streams finished text and never closes a task block, so without this no
    client could receive a task_update_job. A refused block fails the test turn visibly.
    """
    from backend.apps.ai.processing.task_runtime_tools import TASK_TOOL_CREATE
    from backend.apps.ai.tasks import task_fence_runtime as fences
    for block in fixture_data.get("task_creates") or []:
        checked = fences._checked(json.dumps(block), request_data, allow_done=False)
        if checked.status != "valid" or not checked.model:
            raise RuntimeError(f"[MOCK] Fixture task block is invalid: {checked.errors}")
        staged, refused = await fences._stage(
            TASK_TOOL_CREATE, {**fences._task_args(checked.model), "link_to_chat": True},
            fences._task_context(request_data), request_data=request_data, **services,
        )
        if refused:
            raise RuntimeError(f"[MOCK] Fixture task block was refused: {refused}")
        await fences._publish_job(staged, cache_service=services["cache_service"], request_data=request_data)
        logger.info("[MOCK] Fixture task create status=%s", staged.get("status"))


def _fixture_memory_request_key(
    fixture_data: Dict[str, Any], request_data: AskSkillRequest,
) -> Optional[str]:
    """Return the `memory:<id>` key a fixture's `memory_request` asks to load.

    None when the fixture declares none or this turn is the continuation after
    the user answered the request (it then replays the reply). Raises when the
    named personal Memory is absent from the client's catalog: a test that
    expects a permission request must never silently get the reply instead.
    """
    declared = fixture_data.get("memory_request")
    if not declared or getattr(request_data, "is_app_settings_memories_continuation", False):
        return None
    from backend.apps.ai.processing.rule_context import personal_catalog, request_memory_catalog
    title = declared.get("title")
    for entry in personal_catalog(request_memory_catalog(request_data)):
        if entry.title == title:
            return f"memory:{entry.id}"
    if "fallback_response" in declared:
        return None
    raise RuntimeError(
        f"[MOCK] Fixture memory_request title {title!r} is not a personal Memory in the "
        "request's memory_catalog; the client must send the catalog with this Memory."
    )



def _fixture_memory_reply(
    fixture_data: Dict[str, Any], request_data: AskSkillRequest, request_key: Optional[str],
) -> str:
    """A visibility probe answers only if the catalog or explicit mention made the Memory available."""
    reply = fixture_data.get("response") or fixture_data.get("final_response", "")
    declared = fixture_data.get("memory_request") or {}
    fallback = declared.get("fallback_response")
    if fallback is None or request_key or getattr(request_data, "is_app_settings_memories_continuation", False):
        return reply
    mentioned = getattr(request_data, "mentioned_settings_memories_cleartext", None) or {}
    expected_text = declared["expected_mention_text"]
    return reply if expected_text in json.dumps(mentioned) else fallback


async def replay_fixture(
    fixture_id: str,
    task_id: str,
    request_data: AskSkillRequest,
    cache_service: CacheService,
    speed_override: Optional[str] = None,
    directus_service: Optional[Any] = None,
    encryption_service: Optional[Any] = None,
    user_vault_key_id: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Replay a recorded fixture through Redis pub/sub channels.

    Publishes the same events that real LLM processing would produce:
    1. Preprocessing step events
    2. ai_typing_started event
    3. ai_message_chunk events (with configurable streaming speed)
    4. Skill execution status events (if any)

    When the fixture response contains embed references (```json blocks with embed_id),
    those embeds are recreated in the database with fresh IDs so the frontend can
    resolve and render them. The response text is updated with the new IDs.

    Downstream billing and persistence still run with the synthetic preprocessing
    and response. Explicit postprocessing metadata is validated for the caller to
    use instead of provider inference; fixtures without it keep the normal stage.
    """
    # The focus continuation carries the same marker as the turn that activated
    # the focus. A fixture may record that continuation's answer separately as
    # `<fixture>_continuation`; without one, replay stays as before.
    if (getattr(request_data, "is_focus_mode_continuation", False)
            and (FIXTURES_DIR / f"{fixture_id}_continuation.json").is_file()):
        fixture_id = f"{fixture_id}_continuation"
    fixture_data = load_fixture(fixture_id)
    if fixture_data.get("memory_request") and getattr(request_data, "client_context_pending", False):
        # Web clients deliver the Memory catalog in the second ("details")
        # context phase after admission; the real pipeline waits for it before
        # preprocessing, so the mock must not read the catalog earlier.
        from backend.core.api.app.services.client_context_continuation import await_client_context_phase
        for phase in ("routing", "details"):
            await await_client_context_phase(
                cache_service=cache_service, request=request_data, phase=phase,
                encryption_service=encryption_service,
            )
    memory_request_key = _fixture_memory_request_key(fixture_data, request_data)
    preprocessing_result = build_preprocessing_result(fixture_data)
    postprocessing_result = build_fixture_postprocessing_result(fixture_data)

    # --- 0. Recreate embeds from fixture data ---
    # Fixtures recorded after stream_consumer processing contain embed references
    # (```json {"type": "...", "embed_id": "..."} ```) pointing to embeds that no
    # longer exist. Recreate them so the frontend can resolve and render them.
    full_response = _fixture_memory_reply(fixture_data, request_data, memory_request_key)
    full_response = await _recreate_fixture_embeds(
        full_response,
        fixture_data,
        task_id,
        request_data,
        cache_service,
        directus_service,
        encryption_service,
        user_vault_key_id,
    )
    # Update fixture data so downstream code uses the rewritten response
    fixture_data["response"] = full_response

    if fixture_data.get("normalize_embed_links"):
        from backend.apps.ai.tasks.stream_consumer import _fix_bad_embed_display_text

        normalized_response = await _fix_bad_embed_display_text(
            aggregated_response=full_response,
            tool_calls_info=fixture_data.get("tool_calls_info", []),
            cache_service=cache_service,
            directus_service=directus_service,
            encryption_service=encryption_service,
            user_vault_key_id=user_vault_key_id,
            log_prefix=f"[MOCK fixture={fixture_id}]",
        )
        if normalized_response != full_response:
            logger.info(
                f"[MOCK] Embed link normalization updated fixture response "
                f"({len(full_response)} → {len(normalized_response)} chars)"
            )
            full_response = normalized_response
            fixture_data["response"] = full_response

    if fixture_data.get("verify_source_quotes"):
        from backend.apps.ai.tasks.stream_consumer import _verify_and_strip_bad_quotes

        verified_response = await _verify_and_strip_bad_quotes(
            aggregated_response=full_response,
            tool_calls_info=fixture_data.get("tool_calls_info", []),
            cache_service=cache_service,
            directus_service=directus_service,
            encryption_service=encryption_service,
            user_vault_key_id=user_vault_key_id,
            known_valid_refs=set(),
            log_prefix=f"[MOCK fixture={fixture_id}]",
        )
        if verified_response != full_response:
            logger.info(
                f"[MOCK] Source quote verification stripped fixture response "
                f"({len(full_response)} → {len(verified_response)} chars)"
            )
            full_response = verified_response
            fixture_data["response"] = full_response

    # --- 0b. Ensure frontend processes send_embed_data before chunks ---
    # The fixture may have recreated embeds above. The send_embed_data WebSocket
    # event for finished embeds must arrive + be stored by the frontend before the
    # first ai_message_chunk arrives; otherwise the embed node mounts before the
    # embed data is available in IndexedDB, and the stale memory cache entry (set
    # by setInMemoryOnly during streaming row events) shadows the finished entry.
    # A 30-second window is more than sufficient for the frontend to process the
    # embed, encrypt it, store it in IndexedDB, and dispatch embedUpdated.
    is_application_preview = "application_preview" in fixture_id
    if is_application_preview:
        logger.info(
            "[MOCK] Application preview fixture detected — waiting 30s for "
            "frontend to process send_embed_data before streaming begins"
        )
        await asyncio.sleep(30)

    # Determine streaming speed
    speed_profile = speed_override or fixture_data.get("speed_profile", DEFAULT_SPEED_PROFILE)
    chunk_delay = get_fixture_chunk_delay_seconds(fixture_data, speed_profile)

    logger.info(
        f"[MOCK] Replaying fixture '{fixture_id}' for task {task_id}, "
        f"speed_profile={speed_profile}, chunk_delay={chunk_delay}s, "
        f"response_len={len(full_response)}"
    )

    # --- 1. Publish preprocessing step events ---
    await _publish_preprocessing_steps(
        fixture_data, task_id, request_data, cache_service
    )

    # --- 2. Publish ai_typing_started event ---
    await _publish_typing_started(
        fixture_data, task_id, request_data, cache_service, preprocessing_result
    )

    initial_delay = get_fixture_initial_delay_seconds(fixture_data)
    if initial_delay > 0:
        await asyncio.sleep(initial_delay)

    if memory_request_key:
        from backend.apps.ai.processing.memory_permission_request import issue_memory_permission_request
        from backend.apps.ai.utils.mate_utils import load_mates_config
        mates = load_mates_config()
        request_id = await issue_memory_permission_request(
            request_data=request_data, missing_keys=[memory_request_key], task_id=task_id,
            cache_service=cache_service, encryption_service=encryption_service,
            user_vault_key_id=user_vault_key_id, log_prefix=f"[MOCK fixture={fixture_id}]",
            mates=mates,
            answering_mate_id=fixture_answering_mate_id(preprocessing_result, mates),
            output_language=getattr(preprocessing_result, "output_language", None),
        )
        if not request_id:
            raise RuntimeError("[MOCK] The Memory permission request message could not be created")
        logger.info("[MOCK] Fixture '%s' awaits Memory permission (request %s); no reply", fixture_id, request_id)
        # Same outcome as the stream consumer for the awaiting-permission marker:
        # empty response, blocked task, nothing saved.
        return {
            "preprocessing_result": preprocessing_result,
            "aggregated_final_response": "",
            "thinking_content": [],
            "main_processor_debug_metadata": {
                "mocked": True, "fixture_id": fixture_id,
                "user_task_blocked_reason_code": "permission_required",
            },
            "revoked_in_consumer": False,
            "soft_limited_in_consumer": False,
        }

    # --- 2b. Assistant Memory writes (save_memory) the fixture declares ---
    await _dispatch_fixture_memory_writes(fixture_data, request_data, cache_service)
    # --- 2c. Tasks the fixture declares, through the same steps as a live task block ---
    await _dispatch_fixture_task_creates(
        fixture_data, request_data, cache_service=cache_service, directus_service=directus_service,
        encryption_service=encryption_service, user_vault_key_id=user_vault_key_id,
    )

    # --- 3. Build skill event schedule ---
    skill_events_by_fraction = _build_skill_event_schedule(fixture_data)

    # --- 4. Generate chunks and publish ai_message_chunk events ---
    # Support legacy fixtures that still have stream_chunks
    legacy_chunks = fixture_data.get("stream_chunks", [])
    if legacy_chunks:
        cumulative_chunks = [c.get("full_content_so_far", "") for c in legacy_chunks]
    else:
        cumulative_chunks = _split_response_into_chunks(full_response)

    usage = fixture_data.get("usage", {})
    total_chunks = len(cumulative_chunks)
    model_name = usage.get("model_name") or preprocessing_result.selected_main_llm_model_name
    category = preprocessing_result.category
    from backend.apps.ai.tasks.stream_consumer import _assistant_response_created_at
    assistant_created_at = _assistant_response_created_at(request_data, int(time.time()))
    from backend.apps.ai.tasks.stream_consumer import (
        _remember_focus_activation_prefix, _sealed_reply_content,
    )
    recovery_job = None
    if _contains_focus_mode_activation_embed(full_response):
        # As in production: the activation is sealed with its continuation's row.
        await _remember_focus_activation_prefix(cache_service, request_data, full_response)
    elif not fixture_data.get("defer_recovery_until_final"):
        recovery_job = await _persist_mock_replay_recovery_job(
            directus_service=directus_service,
            request_data=request_data,
            task_id=task_id,
            content=await _sealed_reply_content(cache_service, request_data, full_response),
            category=category or "general_knowledge",
            model_name=model_name,
        )

    for i, content_so_far in enumerate(cumulative_chunks):
        sequence = i + 1
        is_final = (i == total_chunks - 1)
        fraction = (i + 1) / total_chunks if total_chunks > 0 else 1.0

        # Publish any skill events scheduled at or before this fraction
        for frac_threshold in sorted(list(skill_events_by_fraction.keys())):
            if frac_threshold <= fraction:
                for skill_event in skill_events_by_fraction.pop(frac_threshold):
                    await _publish_skill_status(
                        skill_event, task_id, request_data, cache_service
                    )

        assistant_message_id = _assistant_message_id(task_id, request_data)
        payload: Dict[str, Any] = {
            "type": "ai_message_chunk",
            "task_id": task_id,
            "chat_id": request_data.chat_id,
            "user_id_uuid": request_data.user_id,
            "user_id_hash": request_data.user_id_hash,
            "message_id": assistant_message_id,
            "user_message_id": request_data.message_id,
            "created_at": assistant_created_at,
            "full_content_so_far": content_so_far if not is_final else full_response,
            "sequence": sequence,
            "is_final_chunk": is_final,
            "external_request": request_data.is_external,
        }
        if getattr(request_data, "is_incognito", False) is True:
            payload["is_incognito"] = True

        # Add model info
        if model_name:
            payload["model_name"] = model_name

        if category:
            payload["category"] = category

        if request_data.resolved_recovery_inference_task_id():
            payload["recovery_provisional"] = not is_final
            payload["recovery_turn_id"] = request_data.recovery_turn_id
            payload["chat_key_version"] = request_data.chat_key_version

        # Cancellation fixtures must exercise the production ordering: no
        # authoritative full answer exists until the final chunk is ready.
        if is_final and fixture_data.get("defer_recovery_until_final"):
            recovery_job = await _persist_mock_replay_recovery_job(
                directus_service=directus_service, request_data=request_data,
                task_id=task_id, content=full_response, category=category or "general_knowledge",
                model_name=model_name,
            )
        from backend.apps.ai.tasks.stream_consumer import remember_recovery_stream_payload
        remember_recovery_stream_payload(request_data, payload)

        # Add usage data on final chunk
        if is_final:
            payload["interrupted_by_soft_limit"] = False
            payload["interrupted_by_revocation"] = False
            if recovery_job:
                payload["recovery_job_id"] = recovery_job["job_id"]
                payload["recovery_protocol_version"] = 1
            if usage.get("prompt_tokens") is not None:
                payload["prompt_tokens"] = usage["prompt_tokens"]
            if usage.get("completion_tokens") is not None:
                payload["completion_tokens"] = usage["completion_tokens"]
            if usage.get("total_credits") is not None:
                payload["total_credits"] = usage["total_credits"]

        # Same unread step as the stream consumer's _update_chat_metadata, which
        # fixture replay skips. Production persists the reply and pushes its
        # unread count before the final marker, so the visible client receives
        # the counter while the reply is still streaming; replay keeps that order.
        if (is_final and directus_service is not None
                and not request_data.is_external and not request_data.parent_id):
            await increment_and_publish_unread(
                cache_service, directus_service,
                user_id=request_data.user_id, user_id_hash=request_data.user_id_hash,
                chat_id=request_data.chat_id,
                message_id=_assistant_message_id(task_id, request_data),
            )

        # Publish chunk to Redis
        channel = f"chat_stream::{request_data.chat_id}"
        if is_final and os.getenv("OPENMATES_CI_ISOLATED") == "1":
            logger.info("Fixture final publication stage=begin success=none")
        published = await cache_service.publish_event(channel, payload)
        if is_final and os.getenv("OPENMATES_CI_ISOLATED") == "1":
            logger.info(
                "Fixture final publication stage=complete success=true"
                if published is True else "Fixture final publication stage=complete success=false"
            )

        # Simulate streaming delay between chunks (not after the last one)
        if not is_final and chunk_delay > 0:
            await asyncio.sleep(chunk_delay)

    # Publish any remaining skill events
    for frac in sorted(skill_events_by_fraction.keys()):
        for skill_event in skill_events_by_fraction[frac]:
            await _publish_skill_status(
                skill_event, task_id, request_data, cache_service
            )

    # --- 5. Publish thinking content (if any) ---
    thinking_content_text = fixture_data.get("thinking_content")
    thinking_content_list: List[str] = []
    if thinking_content_text:
        thinking_content_list = [thinking_content_text]
        thinking_payload = {
            "type": "thinking_content",
            "task_id": task_id,
            "chat_id": request_data.chat_id,
            "user_id_uuid": request_data.user_id,
            "user_id_hash": request_data.user_id_hash,
            "thinking_content": thinking_content_text,
            "is_complete": True,
        }
        thinking_channel = f"chat_stream_thinking::{request_data.chat_id}"
        await cache_service.publish_event(thinking_channel, thinking_payload)

    await _publish_fixture_postprocessing_metadata(
        fixture_data=fixture_data,
        task_id=task_id,
        request_data=request_data,
        cache_service=cache_service,
        preprocessing_result=preprocessing_result,
    )

    logger.info(
        f"[MOCK] Fixture '{fixture_id}' replay complete. "
        f"Response length: {len(full_response)} chars, "
        f"{total_chunks} chunks published."
    )

    result = {
        "preprocessing_result": preprocessing_result,
        "aggregated_final_response": full_response,
        "thinking_content": thinking_content_list,
        "main_processor_debug_metadata": {
            "mocked": True, "fixture_id": fixture_id,
            # As main_processor reports it: the turn paused for its focus
            # activation, so the worker keeps the chat's admitted authority for
            # the continuation instead of releasing it (TASK-5052).
            **({"awaiting_focus_mode_continuation": True}
               if _contains_focus_mode_activation_embed(full_response)
               and not getattr(request_data, "is_focus_mode_continuation", False) else {}),
        },
        "revoked_in_consumer": False,
        "soft_limited_in_consumer": False,
    }
    if postprocessing_result is not None:
        result["postprocessing_result"] = postprocessing_result
    return result


async def _persist_mock_replay_recovery_job(
    *,
    directus_service: Optional[Any],
    request_data: AskSkillRequest,
    task_id: str,
    content: str,
    category: Optional[str],
    model_name: Optional[str],
) -> Optional[Dict[str, Any]]:
    inference_task_id = request_data.resolved_recovery_inference_task_id()
    if not inference_task_id:
        return None
    if directus_service is None:
        raise RuntimeError("Epoch-1 mock replay requires Directus service")
    required = {
        "recovery_preflight_id": request_data.recovery_preflight_id,
        "recovery_turn_id": request_data.recovery_turn_id,
        "recovery_public_key": request_data.recovery_public_key,
        "chat_key_version": request_data.chat_key_version,
    }
    if any(value is None for value in required.values()):
        raise RuntimeError("Epoch-1 task is missing sealed recovery context")
    data = build_sealed_recovery_job_data(
        owner_id=request_data.user_id,
        owner_hash=request_data.user_id_hash,
        chat_id=request_data.chat_id,
        turn_id=request_data.recovery_turn_id,
        preflight_id=request_data.recovery_preflight_id,
        task_id=task_id,
        inference_task_id=inference_task_id,
        assistant_message_id=_assistant_message_id(task_id, request_data),
        recovery_public_key=request_data.recovery_public_key,
        chat_key_version=request_data.chat_key_version,
        content=content,
        category=category,
        model_name=model_name,
    )
    return await ChatRecoveryService(directus_service).execute("create_sealed_job", data)


async def _publish_fixture_postprocessing_metadata(
    *,
    fixture_data: Dict[str, Any],
    task_id: str,
    request_data: AskSkillRequest,
    cache_service: CacheService,
    preprocessing_result: PreprocessingResult,
) -> None:
    """Publish deterministic post-processing metadata for TEST_MOCK fixtures."""
    if request_data.is_external:
        return

    preprocessing = fixture_data.get("preprocessing", {})
    postprocessing = fixture_data.get("postprocessing", {})
    chat_summary = (
        postprocessing.get("chat_summary")
        or preprocessing.get("chat_summary")
        or preprocessing_result.chat_summary
    )
    if not chat_summary:
        return

    # Fixtures obey the live Recommendations gate (setting off, sub-chat, incognito).
    recommendations_allowed = (
        (request_data.user_preferences or {}).get("recommendations_enabled", True) is not False
        and not getattr(request_data, "is_sub_chat", False)
        and not getattr(request_data, "is_incognito", False)
    )

    payload = {
        "type": "post_processing_completed",
        "event_for_client": "post_processing_completed",
        "task_id": task_id,
        "chat_id": request_data.chat_id,
        "user_id_uuid": request_data.user_id,
        "user_id_hash": request_data.user_id_hash,
        "follow_up_request_suggestions": postprocessing.get(
            "follow_up_request_suggestions", []
        ),
        "new_chat_request_suggestions": postprocessing.get(
            "new_chat_request_suggestions", []
        ),
        "chat_summary": chat_summary,
        "share_cta_text": postprocessing.get("share_cta_text") or chat_summary,
        "chat_tags": preprocessing.get("chat_tags", []),
        "harmful_response": postprocessing.get("harmful_response", 1),
        "top_recommended_apps_for_user": postprocessing.get(
            "top_recommended_apps_for_user", []
        ),
        "recommendations": postprocessing.get("recommendations", []) if recommendations_allowed else [],
        "task_proposals": postprocessing.get("task_proposals", []),
        "task_update_proposals": postprocessing.get("task_update_proposals", []),
    }
    channel = f"ai_typing_indicator_events::{request_data.user_id_hash}"
    await cache_service.publish_event(channel, payload)
    logger.debug(f"[MOCK] Published fixture post-processing metadata for task {task_id}")


# --- Embed recreation for fixtures ---

# Regex to find embed reference JSON blocks in fixture responses.
# Matches: ```json\n{"type": "...", "embed_id": "uuid", ...}\n```
# Captures the full JSON object so we can read the original fields (type,
# focus_id, app_id, etc.) without needing a separate embed-content map in the
# fixture for every embed type.
_EMBED_REF_PATTERN = re.compile(
    r'```json\s*\n\s*(\{[^}]*"embed_id"\s*:\s*"[a-f0-9-]+"[^}]*\})\s*\n\s*```',
    re.DOTALL,
)


async def _publish_mock_focus_pending(
    cache_service: CacheService,
    request_data: AskSkillRequest,
    *,
    focus_id: str,
    embed_id: str,
    countdown: int,
) -> None:
    """Tell the client that the focus is about to start, as main_processor does.

    Without this event the card shows no countdown, so nobody could reject it.
    """
    redis_client = await cache_service.client
    if not redis_client:
        return
    await redis_client.publish(
        f"user_cache_events:{request_data.user_id}",
        json.dumps({"event_type": "focus_mode_pending", "payload": {
            "chat_id": request_data.chat_id,
            "focus_id": focus_id,
            "embed_id": embed_id,
            "expires_at": time.time() + countdown - 1,
        }}),
    )


def _build_mock_pending_focus_activation_context(
    request_data: "AskSkillRequest",
    *,
    focus_id: str,
    embed_id: str,
    task_id: str,
) -> Dict[str, Any]:
    # Lazy: focus_continuation_history imports the AI tasks package.
    from backend.shared.python_utils.focus_continuation_history import focus_authority_root

    return {
        "focus_id": focus_id,
        "focus_prompt": "",
        "embed_id": embed_id,
        "chat_id": request_data.chat_id,
        "message_id": request_data.message_id,
        "user_id": request_data.user_id,
        "user_id_hash": request_data.user_id_hash,
        "mate_id": request_data.mate_id,
        "chat_has_title": request_data.chat_has_title,
        "is_incognito": getattr(request_data, "is_incognito", False),
        "task_id": task_id,
        "focus_authority_task_id": focus_authority_root(request_data, task_id),
        "legacy_cutover_task_id": request_data.legacy_cutover_task_id,
        "root_legacy_cutover_task_id": request_data.root_legacy_cutover_task_id,
        "root_user_message_id": request_data.root_user_message_id,
        "recovery_inference_task_id": request_data.resolved_recovery_inference_task_id(),
        "recovery_preflight_id": request_data.recovery_preflight_id,
        "recovery_turn_id": request_data.recovery_turn_id,
        "recovery_public_key": request_data.recovery_public_key,
        "chat_key_version": request_data.chat_key_version,
        **paused_voice_delivery(request_data),
    }


async def _recreate_fixture_embeds(
    response: str,
    fixture_data: Dict[str, Any],
    task_id: str,
    request_data: "AskSkillRequest",
    cache_service: "CacheService",
    directus_service: Optional[Any],
    encryption_service: Optional[Any],
    user_vault_key_id: Optional[str],
) -> str:
    """
    Scan the fixture response for embed reference JSON blocks and recreate
    the corresponding embeds in the database with fresh IDs.

    The fixture's optional ``embeds`` dict maps old embed IDs to their content
    metadata (type, language, code_content, etc.).  When present, embeds are
    created with that content.  When absent, a minimal placeholder is created.

    Returns the response text with old embed IDs replaced by fresh ones.
    """
    if not directus_service or not encryption_service or not user_vault_key_id:
        logger.warning("[MOCK] Cannot recreate embeds — missing services")
        return response

    matches = list(_EMBED_REF_PATTERN.finditer(response))
    if not matches:
        return response

    embed_content_map: Dict[str, Dict[str, Any]] = fixture_data.get("embeds", {})

    try:
        from backend.core.api.app.services.embed_service import EmbedService
        embed_service = EmbedService(cache_service, directus_service, encryption_service)
        embed_service.authoring_reference_index = getattr(request_data, "embed_file_path_index", None) or {}
    except Exception as e:
        logger.error(f"[MOCK] Failed to init EmbedService for embed recreation: {e}")
        return response

    log_prefix = f"[Task ID: {task_id}, ChatID: {request_data.chat_id}] _consume_main_processing_stream:"

    # Process matches in reverse so string indices stay valid after replacement
    for match in reversed(matches):
        raw_block = match.group(1)
        try:
            ref_fields: Dict[str, Any] = json.loads(raw_block)
        except Exception as e:
            logger.warning(f"[MOCK] Could not parse embed ref JSON '{raw_block}': {e}")
            continue

        old_embed_id = ref_fields.get("embed_id", "")
        # Prefer fixture's explicit per-embed metadata when present; otherwise
        # fall back to the fields inlined in the JSON block (this is how
        # focus_mode_activation refs are stored — they carry focus_id/app_id
        # directly in the block).
        embed_meta = embed_content_map.get(old_embed_id, {})
        embed_type = embed_meta.get("type") or ref_fields.get("type", "code")

        try:
            if embed_type == "code":
                embed_data = await embed_service.create_code_embed_placeholder(
                    language=embed_meta.get("language", "python"),
                    chat_id=request_data.chat_id,
                    message_id=request_data.message_id,
                    user_id=request_data.user_id,
                    user_id_hash=request_data.user_id_hash,
                    user_vault_key_id=user_vault_key_id,
                    task_id=task_id,
                    filename=embed_meta.get("filename"),
                    log_prefix=log_prefix,
                )
                if embed_data:
                    code_content = embed_meta.get("code_content", "# Fixture placeholder")
                    await embed_service.update_code_embed_content(
                        embed_id=embed_data["embed_id"],
                        code_content=code_content,
                        chat_id=request_data.chat_id,
                        user_id=request_data.user_id,
                        user_id_hash=request_data.user_id_hash,
                        user_vault_key_id=user_vault_key_id,
                        status="finished",
                        log_prefix=log_prefix,
                    )
                    new_ref = embed_data["embed_reference"]
                    new_block = f"```json\n{new_ref}\n```"
                    response = response[:match.start()] + new_block + response[match.end():]
                    logger.info(
                        f"[MOCK] Recreated {embed_type} embed: {old_embed_id} → {embed_data['embed_id']}"
                    )
            elif embed_type in {"calendar_event", "authored_results"}:
                # Exercise the production encrypted JSON-content lifecycle.
                # Authored children must be materialized by the real finalizer;
                # fixtures contain source documents, never prebuilt child cards.
                source_language = (
                    "openmates_embeds" if embed_type == "authored_results"
                    else "openmates_calendar_event"
                )
                embed_data = await embed_service.create_json_content_embed_placeholder(
                    source_language=source_language,
                    chat_id=request_data.chat_id,
                    message_id=request_data.message_id,
                    user_id=request_data.user_id,
                    user_id_hash=request_data.user_id_hash,
                    user_vault_key_id=user_vault_key_id,
                    task_id=task_id,
                    log_prefix=log_prefix,
                )
                if embed_data:
                    updated = await embed_service.update_json_content_embed_content(
                        source_language=source_language,
                        embed_id=embed_data["embed_id"],
                        source_json=json.dumps(embed_meta["document"]),
                        chat_id=request_data.chat_id,
                        user_id=request_data.user_id,
                        user_id_hash=request_data.user_id_hash,
                        user_vault_key_id=user_vault_key_id,
                        status="finished",
                        log_prefix=log_prefix,
                    )
                    if not updated:
                        raise RuntimeError(f"{embed_type} fixture could not be finalized")
                    new_block = f"```json\n{embed_data['embed_reference']}\n```"
                    response = response[:match.start()] + new_block + response[match.end():]
            elif embed_type == "mail":
                # Email fences create direct mail drafts, not a mail.email skill.
                # Replay the same placeholder/finalization path as stream_consumer.
                embed_data = await embed_service.create_mail_embed_placeholder(
                    chat_id=request_data.chat_id,
                    message_id=request_data.message_id,
                    user_id=request_data.user_id,
                    user_id_hash=request_data.user_id_hash,
                    user_vault_key_id=user_vault_key_id,
                    task_id=task_id,
                    receiver=embed_meta.get("receiver", ""),
                    subject=embed_meta.get("subject", ""),
                    log_prefix=log_prefix,
                )
                if not embed_data:
                    raise RuntimeError(f"Mock mail embed {old_embed_id} could not be created")

                finished = await embed_service.update_mail_embed_content(
                    embed_id=embed_data["embed_id"],
                    receiver=embed_meta.get("receiver", ""),
                    subject=embed_meta.get("subject", ""),
                    content=embed_meta.get("content", ""),
                    footer=embed_meta.get("footer", ""),
                    chat_id=request_data.chat_id,
                    user_id=request_data.user_id,
                    user_id_hash=request_data.user_id_hash,
                    user_vault_key_id=user_vault_key_id,
                    status="finished",
                    log_prefix=log_prefix,
                )
                if not finished:
                    raise RuntimeError(f"Mock mail embed {old_embed_id} did not finish")

                new_ref = embed_data["embed_reference"]
                new_block = f"```json\n{new_ref}\n```"
                response = response[:match.start()] + new_block + response[match.end():]
                logger.info(
                    f"[MOCK] Recreated mail embed: {old_embed_id} → {embed_data['embed_id']}"
                )
            elif embed_type == "focus_mode_activation":
                # Focus mode activation embeds are recreated from the fields
                # inlined in the fixture JSON block (focus_id, app_id,
                # focus_mode_name). Replay follows the production pending and
                # auto-confirm path so rejection remains possible during the
                # client countdown.
                focus_id = embed_meta.get("focus_id") or ref_fields.get("focus_id")
                app_id = embed_meta.get("app_id") or ref_fields.get("app_id")
                focus_mode_name = (
                    embed_meta.get("focus_mode_name")
                    or ref_fields.get("focus_mode_name")
                    or focus_id
                    or "focus mode"
                )
                if not (focus_id and app_id):
                    logger.warning(
                        f"[MOCK] focus_mode_activation embed {old_embed_id} is missing "
                        f"focus_id/app_id in fixture — skipping."
                    )
                    continue
                fm_embed_data = await embed_service.create_focus_mode_activation_embed(
                    focus_id=focus_id,
                    app_id=app_id,
                    focus_mode_name=focus_mode_name,
                    chat_id=request_data.chat_id,
                    message_id=request_data.message_id,
                    user_id=request_data.user_id,
                    user_id_hash=request_data.user_id_hash,
                    user_vault_key_id=user_vault_key_id,
                    task_id=task_id,
                    log_prefix=log_prefix,
                )
                if fm_embed_data:
                    new_ref = fm_embed_data["embed_reference"]
                    new_block = f"```json\n{new_ref}\n```"
                    response = response[:match.start()] + new_block + response[match.end():]
                    await cache_service.store_pending_focus_activation(
                        chat_id=request_data.chat_id,
                        context=_build_mock_pending_focus_activation_context(
                            request_data,
                            focus_id=focus_id,
                            embed_id=fm_embed_data["embed_id"],
                            task_id=task_id,
                        ),
                    )
                    from backend.apps.ai.tasks.focus_mode_auto_confirm_task import (
                        FOCUS_MODE_AUTO_CONFIRM_COUNTDOWN,
                    )
                    from backend.core.api.app.tasks.celery_config import app as celery_app_instance

                    celery_app_instance.send_task(
                        "apps.ai.tasks.focus_mode_auto_confirm",
                        kwargs={"chat_id": request_data.chat_id},
                        queue="app_ai_routing",  # focus timers use the short stage-one lane
                        countdown=FOCUS_MODE_AUTO_CONFIRM_COUNTDOWN,
                    )
                    await _publish_mock_focus_pending(
                        cache_service,
                        request_data,
                        focus_id=focus_id,
                        embed_id=fm_embed_data["embed_id"],
                        countdown=FOCUS_MODE_AUTO_CONFIRM_COUNTDOWN,
                    )
                    logger.info(
                        f"[MOCK] Recreated pending focus_mode_activation embed: "
                        f"{old_embed_id} → {fm_embed_data['embed_id']}"
                    )
            elif embed_type == "app_skill_use":
                app_id = embed_meta.get("app_id") or ref_fields.get("app_id")
                skill_id = embed_meta.get("skill_id") or ref_fields.get("skill_id")
                results = embed_meta.get("results", [])
                if not app_id or not skill_id or not isinstance(results, list):
                    logger.warning(
                        f"[MOCK] app_skill_use embed {old_embed_id} missing app_id, skill_id, or results — skipping."
                    )
                    continue

                placeholder = await embed_service.create_processing_embed_placeholder(
                    app_id=app_id,
                    skill_id=skill_id,
                    chat_id=request_data.chat_id,
                    message_id=request_data.message_id,
                    user_id=request_data.user_id,
                    user_id_hash=request_data.user_id_hash,
                    user_vault_key_id=user_vault_key_id,
                    task_id=task_id,
                    metadata=embed_meta.get("metadata", {}),
                    log_prefix=log_prefix,
                )
                if not placeholder:
                    continue

                await embed_service.update_embed_with_results(
                    embed_id=placeholder["embed_id"],
                    app_id=app_id,
                    skill_id=skill_id,
                    results=results,
                    chat_id=request_data.chat_id,
                    message_id=request_data.message_id,
                    user_id=request_data.user_id,
                    user_id_hash=request_data.user_id_hash,
                    user_vault_key_id=user_vault_key_id,
                    task_id=task_id,
                    request_metadata=embed_meta.get("metadata", {}),
                    log_prefix=log_prefix,
                )

                new_ref = placeholder["embed_reference"]
                new_block = f"```json\n{new_ref}\n```"
                response = response[:match.start()] + new_block + response[match.end():]
                logger.info(
                    f"[MOCK] Recreated app_skill_use embed: {old_embed_id} → {placeholder['embed_id']}"
                )
            elif embed_type == "application":
                files = embed_meta.get("files")
                entrypoints = embed_meta.get("entrypoints")
                if not isinstance(files, list) or not files:
                    logger.warning(f"[MOCK] application embed {old_embed_id} has no fixture files — skipping.")
                    continue

                application_data = await embed_service.create_application_artifact_embed(
                    name=embed_meta.get("name") or "Generated application",
                    framework=embed_meta.get("framework") or "web",
                    runtime=embed_meta.get("runtime") or "node",
                    files=files,
                    entrypoints=entrypoints if isinstance(entrypoints, list) else [
                        {"name": "frontend", "command": "npm run dev", "port": 5173}
                    ],
                    chat_id=request_data.chat_id,
                    message_id=request_data.message_id,
                    user_id=request_data.user_id,
                    user_id_hash=request_data.user_id_hash,
                    user_vault_key_id=user_vault_key_id,
                    task_id=task_id,
                    log_prefix=log_prefix,
                )
                if application_data:
                    new_ref = application_data["embed_reference"]
                    new_block = f"```json\n{new_ref}\n```"
                    response = response[:match.start()] + new_block + response[match.end():]
                    logger.info(
                        f"[MOCK] Recreated application embed: {old_embed_id} → {application_data['embed_id']}"
                    )
            else:
                logger.info(f"[MOCK] Skipping embed recreation for type '{embed_type}' (not yet supported)")
        except Exception as e:
            logger.error(f"[MOCK] Failed to recreate embed {old_embed_id}: {e}", exc_info=True)

    return response


# --- Internal helpers ---


async def _publish_preprocessing_steps(
    fixture_data: Dict[str, Any],
    task_id: str,
    request_data: AskSkillRequest,
    cache_service: CacheService,
) -> None:
    """Publish preprocessing step events to the preprocessing stream channel."""
    if request_data.is_external:
        return  # No preprocessing events for REST API requests

    preprocessing = fixture_data.get("preprocessing", {})
    steps = preprocessing.get("steps", [])
    channel = f"preprocessing_stream::{request_data.user_id_hash}"

    for step in steps:
        step_payload = {
            "type": "preprocessing_step_result",
            "event_for_client": "preprocessing_step_result",
            "task_id": task_id,
            "chat_id": request_data.chat_id,
            "user_id_uuid": request_data.user_id,
            "user_id_hash": request_data.user_id_hash,
            "step": step.get("step"),
            "data": step.get("data", {}),
            "skipped": step.get("skipped", False),
        }
        await cache_service.publish_event(channel, step_payload)

    if steps:
        logger.debug(
            f"[MOCK] Published {len(steps)} preprocessing steps for task {task_id}"
        )


async def _publish_typing_started(
    fixture_data: Dict[str, Any],
    task_id: str,
    request_data: AskSkillRequest,
    cache_service: CacheService,
    preprocessing_result: PreprocessingResult,
) -> None:
    """Publish the ai_typing_started event."""
    if request_data.is_external:
        return  # No typing indicator for REST API requests

    typing_data = fixture_data.get("typing_started", {})
    preprocessing = fixture_data.get("preprocessing", {})

    typing_payload = {
        "type": "ai_processing_started_event",
        "event_for_client": "ai_typing_started",
        "task_id": task_id,
        "chat_id": request_data.chat_id,
        "user_id_uuid": request_data.user_id,
        "user_id_hash": request_data.user_id_hash,
        "user_message_id": request_data.message_id,
        "category": typing_data.get("category") or preprocessing_result.category or "general_knowledge",
        "model_name": typing_data.get("model_name") or preprocessing_result.selected_main_llm_model_name,
        "provider_name": typing_data.get("provider_name", "Mock"),
        "server_region": typing_data.get("server_region"),
        "is_continuation": request_data.is_app_settings_memories_continuation or request_data.is_focus_mode_continuation,
    }

    # Include title and icon_names for new chats (only when both are present)
    title = preprocessing.get("title") or preprocessing_result.title
    icon_names = preprocessing.get("icon_names") or preprocessing_result.icon_names
    if title and icon_names:
        typing_payload["title"] = title
        typing_payload["icon_names"] = icon_names

    channel = f"ai_typing_indicator_events::{request_data.user_id_hash}"
    await cache_service.publish_event(channel, typing_payload)
    logger.debug(f"[MOCK] Published ai_typing_started for task {task_id}")


def _build_skill_event_schedule(
    fixture_data: Dict[str, Any],
) -> Dict[float, List[Dict[str, Any]]]:
    """
    Build a mapping of chunk fraction → skill events to publish.

    Skill executions in the fixture have an optional 'at_fraction' field (0.0-1.0)
    indicating when during streaming they should be published. Events without a
    fraction are published before streaming starts (fraction 0.0).

    Also supports legacy 'at_sequence' (converted to fraction 0.0 for simplicity).
    """
    schedule: Dict[float, List[Dict[str, Any]]] = {}
    skill_executions = fixture_data.get("skill_executions", [])

    for skill_exec in skill_executions:
        status_updates = skill_exec.get("status_updates", [])
        app_id = skill_exec.get("app_id", "")
        skill_id = skill_exec.get("skill_id", "")

        for update in status_updates:
            # Support new at_fraction and legacy at_sequence
            fraction = update.get("at_fraction", 0.0)
            if "at_sequence" in update and "at_fraction" not in update:
                fraction = 0.0  # Legacy: publish at start
            event = {
                "app_id": app_id,
                "skill_id": skill_id,
                "status": update.get("status", "finished"),
                "preview_data": update.get("preview_data", {}),
                "error": update.get("error"),
            }
            schedule.setdefault(fraction, []).append(event)

    return schedule


async def _publish_skill_status(
    skill_event: Dict[str, Any],
    task_id: str,
    request_data: AskSkillRequest,
    cache_service: CacheService,
) -> None:
    """Publish a single skill execution status event."""
    if request_data.is_external:
        return  # No skill status events for REST API requests

    payload = {
        "type": "skill_execution_status",
        "event_for_client": "skill_execution_status",
        "task_id": task_id,
        "chat_id": request_data.chat_id,
        "message_id": request_data.message_id,
        "user_id_uuid": request_data.user_id,
        "user_id_hash": request_data.user_id_hash,
        "app_id": skill_event["app_id"],
        "skill_id": skill_event["skill_id"],
        "status": skill_event["status"],
        "preview_data": skill_event.get("preview_data", {}),
    }

    if skill_event.get("error"):
        payload["error"] = skill_event["error"]

    channel = f"ai_typing_indicator_events::{request_data.user_id_hash}"
    await cache_service.publish_event(channel, payload)
    logger.debug(
        f"[MOCK] Published skill status '{skill_event['status']}' "
        f"for {skill_event['app_id']}.{skill_event['skill_id']}"
    )
