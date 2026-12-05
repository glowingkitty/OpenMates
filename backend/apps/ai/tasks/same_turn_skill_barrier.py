"""Ordered, one-shot completion barrier for a suspended text assistant turn.

Redis holds only task identities, terminal statuses and opaque handoff references.
Provider results are sealed by the existing API-process private context handoff.
"""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
import base64
import lzma
import zlib
from typing import Any

from backend.apps.ai.tasks.result_embed_references import completed_command_embed_ids, completed_result_embed_ids
from backend.shared.python_utils.skill_use_body_refs import is_skill_use_ref

logger = logging.getLogger(__name__)

PREFIX = "same_turn_skill"
TTL_SECONDS = 90 * 60

# Hard task envelopes plus four minutes for queueing, callback and resume.
_MEDIA_CHILD_LIMITS = {
    ("images", "generate"): (600, 5),
    ("images", "generate_draft"): (600, 5),
    ("images", "vectorize"): (180, 1),
    ("images", "modify"): (720, 1),
    ("music", "generate"): (900, 5),
    ("audio", "generate"): (600, 5),
    ("audio", "speak"): (600, 3),
    ("videos", "generate"): (1800, 1),
    ("models3d", "generate"): (900, 1),
    ("design", "embroidery"): (480, 1),
}
_OTHER_HARD_LIMITS = {
    ("code", "image_to_html"): 960,
    # E2B phases total at most 600s: two installs (2*120), Python diagnostics
    # (2*15), execution (300) and artifact discovery (30). Allow 360s for
    # scanning, billing, setup/upload and encrypted persistence; the standard
    # queue/callback/resume allowance is added by deadline_seconds_for_jobs.
    ("code", "run"): 960,
    ("social_media", "search"): 360,
    ("social_media", "get-posts"): 360,
}


def deadline_seconds_for_jobs(jobs: list[dict[str, Any]]) -> int:
    seconds = 3 * 60
    for job in jobs:
        app, skill = job.get("app_id"), job.get("skill_id")
        child_limit = _MEDIA_CHILD_LIMITS.get((app, skill))
        hard_limit = _OTHER_HARD_LIMITS.get((app, skill))
        if child_limit:
            child_seconds, max_count = child_limit
            count = job.get("request_count", 1)
            if not isinstance(count, int) or not 1 <= count <= max_count:
                raise RuntimeError("Same-turn request count is outside the skill envelope")
            seconds = max(seconds, count * child_seconds + 9 * 60)
            continue
        if hard_limit is None and app in {"images", "music", "audio", "videos", "models3d", "code", "social_media"}:
            raise RuntimeError(f"Same-turn deadline has no envelope for {app}.{skill}")
        if hard_limit is not None:
            seconds = max(seconds, hard_limit + 4 * 60)
    return seconds


def _key(batch_id: str, kind: str, task_id: str = "") -> str:
    return f"{PREFIX}:{batch_id}:{kind}" + (f":{task_id}" if task_id else "")


def _latest_turn_key(user_id: str, chat_id: str) -> str:
    return f"async_skill_latest_user_turn:{user_id}:{chat_id}"


def _paused_code_index(user_id: str, chat_id: str) -> str:
    return f"{PREFIX}:code:{user_id}:{chat_id}"


def code_work_fence(metadata: dict[str, Any]) -> str:
    return f"{PREFIX}:work:{metadata['user_id']}:{metadata['chat_id']}:{metadata['logical_task_id']}"


async def resume_authority_key(cache: Any, metadata: dict[str, Any]) -> str | None:
    """Return the turn fence to compare again when reserving the foreground delivery."""
    latest = _latest_turn_key(metadata["user_id"], metadata["chat_id"])
    if await cache.get(latest) == metadata["turn_id"]:
        return latest
    if metadata.get("code_work") and await cache.get(code_work_fence(metadata)) == metadata["turn_id"]:
        return code_work_fence(metadata)
    return None


async def find_paused_code_work(cache: Any, *, user_id: str, chat_id: str) -> list[dict[str, Any]]:
    """List armed owner-scoped code batches. Keep command arguments and output private."""
    client = await cache.client
    if client is None:
        return []
    batches = await client.zrangebyscore(_paused_code_index(user_id, chat_id), time.time(), "+inf")
    work = []
    for value in batches:
        batch_id = value.decode() if isinstance(value, bytes) else value
        metadata = await cache.get(_key(batch_id, "batch"))
        if (not isinstance(metadata, dict) or not metadata.get("code_work")
                or metadata.get("user_id") != user_id or metadata.get("chat_id") != chat_id):
            continue
        sent, stopped, stale, claimed, active = await client.mget([
            _key(batch_id, marker) for marker in ("sent", "stopped", "stale", "resume_claim")
        ] + [cache._get_active_task_key(chat_id)])
        if (sent or stopped or stale or (claimed and claimed == active)
                or not await barrier_is_armed(cache, batch_id)
                or not await resume_authority_key(cache, metadata)):
            continue
        task_ids = metadata["task_ids"]
        slots = await client.mget([_key(batch_id, "slot", task_id) for task_id in task_ids])
        work.append({
            "batch_id": batch_id, "turn_id": metadata["turn_id"], "task_ids": task_ids,
            "logical_task_id": metadata["logical_task_id"],
            "source_delivery_task_id": metadata["source_delivery_task_id"],
            "task_count": len(task_ids), "completed_count": sum(slot is not None for slot in slots),
        })
    return work


async def preserve_paused_code_work(cache: Any, *, user_id: str, chat_id: str, batch_id: str, turn_id: str) -> bool:
    """Bind a confirmed independent follow-up to a still-recoverable original execution."""
    metadata = await cache.get(_key(batch_id, "batch"))
    if (not isinstance(metadata, dict) or not metadata.get("code_work")
            or metadata.get("turn_id") != turn_id or metadata.get("user_id") != user_id
            or metadata.get("chat_id") != chat_id or metadata["deadline"] <= time.time()):
        return False
    client = await cache.client
    if client is None:
        return False
    return bool(await client.eval(
        "if redis.call('EXISTS', KEYS[1]) == 0 or redis.call('EXISTS', KEYS[2], KEYS[3], KEYS[4]) > 0 "
        "then return 0 end; "
        "local resume = redis.call('GET', KEYS[5]); "
        "if resume and resume == redis.call('GET', KEYS[6]) then return 0 end; "
        "local saved = redis.call('GET', KEYS[8]); "
        "if saved and saved ~= ARGV[1] then return 0 end; "
        "if not saved and redis.call('GET', KEYS[7]) ~= ARGV[1] then return 0 end; "
        "redis.call('SET', KEYS[8], ARGV[1], 'EX', ARGV[2]); return 1",
        8, _key(batch_id, "armed"), _key(batch_id, "sent"), _key(batch_id, "stopped"),
        _key(batch_id, "stale"), _key(batch_id, "resume_claim"), cache._get_active_task_key(chat_id),
        _latest_turn_key(user_id, chat_id), code_work_fence(metadata), turn_id, TTL_SECONDS,
    ))


async def _set_once(cache: Any, key: str, value: str) -> bool:
    client = await cache.client
    if client is None:
        raise RuntimeError("Same-turn completion authority is unavailable")
    return bool(await client.set(key, value, nx=True, ex=TTL_SECONDS))


async def register_barrier(
    cache: Any, *, batch_id: str, user_id: str, chat_id: str, turn_id: str,
    task_ids: list[str], checkpoint_ref: str, deadline: float, logical_task_id: str,
    source_delivery_task_id: str, recovery_inference_task_id: str | None = None,
    handoff_ttl_seconds: int = 20 * 60, code_work: bool = False,
) -> None:
    if (not task_ids or len(task_ids) != len(set(task_ids)) or deadline <= time.time()
            or not 1200 <= handoff_ttl_seconds <= TTL_SECONDS
            or deadline >= time.time() + handoff_ttl_seconds):
        raise ValueError("Invalid same-turn completion barrier")
    metadata = {
        "version": 1, "user_id": user_id, "chat_id": chat_id,
        "turn_id": turn_id, "task_ids": task_ids, "checkpoint_ref": checkpoint_ref,
        "deadline": deadline, "logical_task_id": logical_task_id,
        "source_delivery_task_id": source_delivery_task_id,
        "recovery_inference_task_id": recovery_inference_task_id,
        "handoff_ttl_seconds": handoff_ttl_seconds,
    }
    if code_work:
        metadata["code_work"] = True
    if not await _set_once(cache, _key(batch_id, "batch"), json.dumps(metadata)):
        previous = await cache.get(_key(batch_id, "batch"))
        if previous != metadata:
            raise RuntimeError("Same-turn barrier identity changed")
    await cache.set(f"{PREFIX}:source:{source_delivery_task_id}", batch_id, ttl=TTL_SECONDS)


INLINE_IMAGE_OMITTED_TEXT = (
    "[An image was inspected earlier in this turn. Its pixels are not kept while the turn "
    "waits for a skill result; call the view skill again if the pixels are needed.]"
)


def _is_inline_image_block(value: Any) -> bool:
    # Tool schemas in the native state carry JSON-schema "type" lists (["string", "null"]).
    if not isinstance(value, dict) or not isinstance(value.get("type"), str):
        return False
    if value["type"] not in {"image_url", "input_image"}:
        return False
    image = value.get("image_url")
    url = image.get("url") if isinstance(image, dict) else image
    return isinstance(url, str) and url.startswith("data:")


def compact_inline_images(value: Any) -> Any:
    """Replace inline base64 image blocks (from view skills) with a short text block.

    A view skill hands the model the uploaded image as a data URL inside the
    tool result. Those bytes are incompressible and alone exceed the sealed
    handoff, so a paused turn keeps only the text parts of that result; the
    model has already seen the pixels and the producing skill reads its input
    image by reference. The transform is deterministic, so the transcript and
    the native snapshot taken from it stay equal after restore.
    """
    if _is_inline_image_block(value):
        return {"type": "text", "text": INLINE_IMAGE_OMITTED_TEXT}
    if isinstance(value, list):
        return [compact_inline_images(item) for item in value]
    if isinstance(value, dict):
        return {key: compact_inline_images(item) for key, item in value.items()}
    return value


def _compressed_size(value: Any) -> int:
    return len(zlib.compress(json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode("utf-8"), 6))


def _entry_label(entry: Any) -> str:
    """Role and tool name of one history entry; never its content."""
    if not isinstance(entry, dict):
        return type(entry).__name__
    role = str(entry.get("role") or entry.get("type") or "?")[:20]
    name = entry.get("name") or entry.get("tool_name")
    calls = entry.get("tool_calls")
    if not name and isinstance(calls, list) and calls and isinstance(calls[0], dict):
        name = (calls[0].get("function") or {}).get("name") if isinstance(calls[0].get("function"), dict) else None
    return f"{role}:{str(name)[:40]}" if name else role


def checkpoint_size_breakdown(request_payload: dict[str, Any], checkpoint: dict[str, Any]) -> dict[str, Any]:
    """Compressed byte sizes per checkpoint part and the largest history entries, for diagnosing
    an oversized handoff. Sizes and labels only: no message text, file content or keys."""
    parts = {f"checkpoint.{key}": _compressed_size(compact_inline_images(value))
             for key, value in checkpoint.items()}
    parts["request"] = _compressed_size(compact_inline_images(request_payload))
    history = checkpoint.get("current_message_history")
    largest: list[tuple[int, str]] = []
    if isinstance(history, list):
        largest = sorted(((len(json.dumps(compact_inline_images(entry), ensure_ascii=False)), _entry_label(entry))
                          for entry in history), reverse=True)[:6]
    top_parts = dict(sorted(parts.items(), key=lambda item: item[1], reverse=True)[:6])
    return {"parts": top_parts, "history_entries": len(history) if isinstance(history, list) else None,
            "largest_history_entries_raw": largest}


# The checkpoint holds the turn several times (message history, native provider state and its
# snapshot), each with the full system prompt and every file written so far. zlib's 32 KiB window
# cannot share those far-apart copies; LZMA's dictionary can, so an agentic Project turn that
# wrote several files still fits. zlib stays readable for checkpoints queued before the switch.
CHECKPOINT_CODEC = "json-lzma-base64-v1"
_LEGACY_CHECKPOINT_CODEC = "json-zlib-base64-v1"
_MAX_RAW_CHECKPOINT = 4_000_000
_MAX_COMPRESSED_CHECKPOINT = 140_000


def pack_private_checkpoint(request_payload: dict[str, Any], checkpoint: dict[str, Any]) -> dict[str, str]:
    """One bounded JSON copy of the private turn in the API-only sealed handoff."""
    raw = json.dumps({"request": compact_inline_images(request_payload),
                      "checkpoint": compact_inline_images(checkpoint)}, ensure_ascii=False,
                     separators=(",", ":")).encode("utf-8")
    if len(raw) > _MAX_RAW_CHECKPOINT:
        raise RuntimeError("Same-turn private checkpoint exceeds the bounded handoff")
    compressed = lzma.compress(raw, format=lzma.FORMAT_XZ, preset=2)
    if len(compressed) > _MAX_COMPRESSED_CHECKPOINT:
        logger.warning("Same-turn checkpoint over the handoff limit: compressed=%d raw=%d parts=%s",
                       len(compressed), len(raw), checkpoint_size_breakdown(request_payload, checkpoint))
        raise RuntimeError("Same-turn private checkpoint cannot fit in transient handoff")
    return {"codec": CHECKPOINT_CODEC, "data": base64.b64encode(compressed).decode("ascii")}


def preflight_private_checkpoint_capacity(
    request_payload: dict[str, Any], transcript: list[dict[str, Any]],
    native_state: Any, native_main_cursor: Any, native_main_snapshot: Any,
) -> None:
    """Reject oversized input before dispatch, reserving final-checkpoint headroom."""
    preview = pack_private_checkpoint(request_payload, {
        "current_message_history": transcript,
        "native_state": native_state,
        "native_main_cursor": native_main_cursor,
        "native_main_snapshot": native_main_snapshot,
    })
    if len(preview["data"]) > 160_000:
        # Sizes and labels only, as in pack_private_checkpoint: no message text or keys.
        logger.warning("Same-turn checkpoint headroom exhausted: encoded=%d parts=%s",
                       len(preview["data"]), checkpoint_size_breakdown(request_payload, {
                           "current_message_history": transcript, "native_state": native_state,
                           "native_main_snapshot": native_main_snapshot}))
        raise RuntimeError("Same-turn checkpoint headroom is exhausted")


def unpack_private_checkpoint(value: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    codec = value.get("codec") if isinstance(value, dict) else None
    if codec not in {CHECKPOINT_CODEC, _LEGACY_CHECKPOINT_CODEC}:
        raise RuntimeError("Same-turn checkpoint encoding is invalid")
    encoded = value.get("data")
    if not isinstance(encoded, str) or len(encoded) > 190_000:
        raise RuntimeError("Same-turn checkpoint encoding is too large")
    try:
        compressed = base64.b64decode(encoded, validate=True)
        if codec == CHECKPOINT_CODEC:
            decompressor = lzma.LZMADecompressor(format=lzma.FORMAT_XZ)
            raw = decompressor.decompress(compressed, max_length=_MAX_RAW_CHECKPOINT + 1)
            complete = decompressor.eof and not decompressor.unused_data
        else:
            inflater = zlib.decompressobj()
            raw = inflater.decompress(compressed, _MAX_RAW_CHECKPOINT + 1)
            complete = inflater.eof and not inflater.unconsumed_tail
        if len(raw) > _MAX_RAW_CHECKPOINT or not complete:
            raise ValueError("checkpoint too large or incomplete")
        data = json.loads(raw)
    except (ValueError, zlib.error, lzma.LZMAError) as exc:
        raise RuntimeError("Same-turn checkpoint cannot be restored") from exc
    if not isinstance(data, dict) or not isinstance(data.get("request"), dict) or not isinstance(data.get("checkpoint"), dict):
        raise RuntimeError("Same-turn checkpoint shape is invalid")
    return data["request"], data["checkpoint"]


def verify_resume_recovery_identity(original: dict[str, Any], resume: Any) -> None:
    """Bind queued recovery metadata to the admitted request in the sealed checkpoint."""
    from backend.shared.python_utils.chat_recovery_context import RequiredRecoveryOutputError

    original_target = original.get("chat_id")
    original_root = original.get("root_chat_id") or original_target
    resume_target = getattr(resume, "chat_id", None)
    resume_root = getattr(resume, "root_chat_id", None) or resume_target
    if not original_target or original_target != resume_target or original_root != resume_root:
        raise RequiredRecoveryOutputError("Same-turn recovery chat identity changed")
    original_task_id = original.get("recovery_task_id") or original.get("recovery_inference_task_id")
    if original_task_id != getattr(resume, "recovery_inference_task_id", None):
        raise RequiredRecoveryOutputError("Same-turn recovery inference identity changed")
    if original_task_id:
        fields = ("recovery_preflight_id", "recovery_turn_id",
                  "recovery_public_key", "chat_key_version")
        if (not all(original.get(field) for field in fields)
                or any(original.get(field) != getattr(resume, field, None) for field in fields)):
            raise RequiredRecoveryOutputError("Same-turn sealed recovery identity changed")
    elif original.get("legacy_cutover_task_id") or original.get("root_legacy_cutover_task_id"):
        fields = ("legacy_cutover_task_id", "root_legacy_cutover_task_id",
                  "root_turn_id", "root_user_message_id", "is_sub_chat", "team_id_hash")
        if any(original.get(field) != getattr(resume, field, None) for field in fields):
            raise RequiredRecoveryOutputError("Same-turn sealed legacy identity changed")


_MARKDOWN_EMBED_TARGET = re.compile(
    r"\]\(\s*<?embed:([^\s<>)]+)>?(?:\s+[\"'][^\"']*[\"'])?\s*\)"
)


def _valid_ref(value: Any) -> bool:
    return (isinstance(value, str) and 1 <= len(value) <= 128
            and not any(char.isspace() or char in ")<>" for char in value))


def _normalized_target(value: str) -> str:
    try:
        return str(uuid.UUID(value))
    except (ValueError, AttributeError):
        return value


def _generated_ref_bindings(
    value: Any, *, app_id: str | None = None, metadata: dict[str, Any] | None = None,
) -> tuple[list[str], dict[str, list[str]]]:
    """Collect only authored successful result refs and exact identity aliases.

    The skill-use parent (``generated-media-…``) is never collected: it shows
    only in the skill container, never in the answer body. ``app_id`` and
    ``metadata`` stay in the signature for existing callers; the parent
    identity stays on each result as ``parent_embed_id``, which keeps its
    children grouped.
    """
    refs: list[str] = []
    aliases: dict[str, list[str]] = {}

    def add(ref: Any, embed_id: Any) -> None:
        if not _valid_ref(ref) or is_skill_use_ref(ref):
            return
        if ref not in refs:
            refs.append(ref)
        if isinstance(embed_id, str):
            try:
                identity = str(uuid.UUID(embed_id))
            except (ValueError, AttributeError):
                return
            if identity not in aliases.setdefault(ref, []):
                aliases[ref].append(identity)

    def walk(node: Any) -> None:
        if isinstance(node, list):
            for item in node:
                walk(item)
        elif isinstance(node, dict):
            if node.get("status") not in {"error", "failed", "cancelled", "timed_out"}:
                add(node.get("embed_ref"), node.get("child_embed_id") or node.get("embed_id"))
            for key, child in node.items():
                if key not in {"embed_ref", "parent_embed_ref"}:
                    walk(child)

    walk(value)
    return refs, aliases


def ensure_generated_refs(
    answer: str, refs: list[str], aliases: dict[str, list[str]] | None = None,
) -> str:
    """Append only missing refs, comparing complete Markdown embed targets."""
    present = {_normalized_target(target) for target in _MARKDOWN_EMBED_TARGET.findall(answer)}
    missing: list[str] = []
    for ref in refs:
        # Checkpoints sealed before the result-only rule may still list a parent.
        if not _valid_ref(ref) or is_skill_use_ref(ref):
            continue
        equivalents = {_normalized_target(ref)}
        equivalents.update(_normalized_target(alias) for alias in (aliases or {}).get(ref, [])
                           if _valid_ref(alias))
        if present.isdisjoint(equivalents):
            missing.append(ref)
        present.update(equivalents)
    if not missing:
        return answer
    links = "\n".join(f"- [Generated result](embed:{ref})" for ref in missing)
    return f"{answer.rstrip()}\n\n{links}" if answer.strip() else links


def selected_resume_route(
    checkpoint: dict[str, Any], models_to_try: list[str], selected_mate_id: str | None,
) -> tuple[int, str]:
    """Use only the original provider/Mate route for a suspended tool loop."""
    try:
        index = int(checkpoint["current_model_index"])
    except (KeyError, TypeError, ValueError) as exc:
        raise RuntimeError("Same-turn selected model is unavailable") from exc
    if (models_to_try != checkpoint.get("models_to_try")
            or selected_mate_id != checkpoint.get("selected_mate_id")
            or index < 0 or index >= len(models_to_try)
            or models_to_try[index] != checkpoint.get("current_model_id")):
        raise RuntimeError("Same-turn selected model or mate changed before resume")
    return index, models_to_try[index]


async def arm_barrier(cache: Any, batch_id: str) -> None:
    """Publish readiness only after the durable recovery pause is established."""
    metadata = await cache.get(_key(batch_id, "batch"))
    if not isinstance(metadata, dict):
        raise RuntimeError("Same-turn barrier is unavailable")
    if metadata.get("code_work"):
        client = await cache.client
        index = _paused_code_index(metadata["user_id"], metadata["chat_id"])
        async with client.pipeline(transaction=True) as pipe:
            pipe.zremrangebyscore(index, "-inf", time.time())
            pipe.zadd(index, {batch_id: metadata["deadline"]})
            pipe.expire(index, TTL_SECONDS)
            pipe.set(_key(batch_id, "armed"), "armed", nx=True, ex=TTL_SECONDS)
            await pipe.execute()
    else:
        await _set_once(cache, _key(batch_id, "armed"), "armed")


async def barrier_is_armed(cache: Any, batch_id: str) -> bool:
    """Accept older numeric markers after CacheService JSON decoding."""
    marker = await cache.get(_key(batch_id, "armed"))
    return marker in ("armed", "1") or (type(marker) is int and marker == 1)


async def record_terminal(
    cache: Any, *, batch_id: str, task_id: str,
    payload_ref: str, status: str,
) -> bool:
    """Record a terminal job once; retries never replace successful output."""
    if status not in {"finished", "failed", "cancelled", "timed_out"}:
        raise ValueError("Completion must be terminal")
    return await _set_once(cache, _key(batch_id, "slot", task_id), json.dumps({
        "task_id": task_id, "status": status, "payload_ref": payload_ref,
    }))


async def claim_ready(cache: Any, *, batch_id: str, expire_missing: bool = False) -> dict[str, Any] | None:
    """Claim exactly one resume delivery after all ordered slots are terminal."""
    metadata = await cache.get(_key(batch_id, "batch"))
    if not isinstance(metadata, dict) or metadata.get("version") != 1:
        return None
    if not await barrier_is_armed(cache, batch_id):
        return None
    if not await resume_authority_key(cache, metadata):
        await _set_once(cache, _key(batch_id, "stale"), "1")
        return None
    expire_missing = bool(expire_missing and time.time() >= metadata["deadline"])
    slots = []
    for task_id in metadata["task_ids"]:
        slot = await cache.get(_key(batch_id, "slot", task_id))
        if not isinstance(slot, dict):
            if not expire_missing:
                return None
            await record_terminal(cache, batch_id=batch_id, task_id=task_id,
                                  payload_ref="", status="timed_out")
            slot = await cache.get(_key(batch_id, "slot", task_id))
        if not isinstance(slot, dict) or slot.get("task_id") != task_id:
            raise RuntimeError("Same-turn completion slot is unavailable")
        slots.append(slot)
    logical_task_id = metadata["logical_task_id"]
    if isinstance(logical_task_id, str) and re.fullmatch(r"[0-9a-f]{64}", logical_task_id):
        task_namespace = uuid.uuid5(uuid.NAMESPACE_URL, f"openmates:logical-task:{logical_task_id}")
    else:
        # Preserve already-issued resume identities for UUID-based tasks.
        task_namespace = uuid.UUID(logical_task_id)
    delivery_id = str(uuid.uuid5(task_namespace, f"resume:{batch_id}"))
    await _set_once(cache, _key(batch_id, "resume_claim"), delivery_id)
    if await cache.get(_key(batch_id, "resume_claim")) != delivery_id:
        return None
    return {**metadata, "batch_id": batch_id, "slots": slots,
            "resume_task_id": delivery_id}


async def restore_ordered_tool_results(request: Any, checkpoint: dict[str, Any]) -> list[dict[str, Any]]:
    """Replace only the saved pending tool messages with their terminal outputs."""
    from backend.shared.python_utils.recent_work_summary_client import restore_private_context_payload
    from backend.core.api.app.utils.text_sanitization import sanitize_text_payload_for_ascii_smuggling

    slots = request.same_turn_slots
    jobs = checkpoint.get("jobs")
    if not isinstance(jobs, list) or not isinstance(slots, list) or len(jobs) != len(slots):
        raise RuntimeError("Same-turn completion slots do not match the provider checkpoint")
    by_call: dict[str, list[dict[str, Any]]] = {}
    generated_refs = list(checkpoint.get("generated_embed_refs") or [])
    generated_aliases = dict(checkpoint.get("generated_embed_aliases") or {})
    authored_inline_outputs = list(checkpoint.get("authored_inline_outputs") or [])
    result_embed_ids: list[str] = list(getattr(request, "completed_result_embed_ids", None) or [])
    command_embed_ids: list[str] = list(getattr(request, "completed_command_embed_ids", None) or [])
    sandbox_command_results: list[dict[str, Any]] = []
    for job, slot in zip(jobs, slots):
        if not isinstance(job, dict) or not isinstance(slot, dict) or job.get("task_id") != slot.get("task_id"):
            raise RuntimeError("Same-turn completion order changed")
        status = slot.get("status")
        payload: dict[str, Any] = {"status": status, "results": [],
                                   "message": "The requested job did not finish."}
        if slot.get("payload_ref"):
            restored = await restore_private_context_payload({
                "user_id": request.user_id, "chat_id": request.chat_id,
                "message_id": request.message_id,
                "agentic_context_turn_id": request.message_id,
                "agentic_context_request_id": job["task_id"],
                "agentic_context_ref": slot["payload_ref"],
            })
            completion = restored.get("async_tool_completion")
            if isinstance(completion, dict):
                payload = completion
            elif status == "finished":
                payload = {"status": "content_unavailable", "results": [],
                           "message": "The completed result expired before it could be restored."}
        payload, _ = sanitize_text_payload_for_ascii_smuggling(payload)
        # Test runs that finished in this batch show their result embed in the
        # resumed reply, like a single async continuation does.
        for embed_id in completed_result_embed_ids(payload.get("results")):
            if embed_id not in result_embed_ids:
                result_embed_ids.append(embed_id)
        for embed_id in completed_command_embed_ids(payload.get("results")):
            if embed_id not in command_embed_ids:
                command_embed_ids.append(embed_id)
        if (job.get("app_id"), job.get("skill_id")) == ("code", "run"):
            sandbox_command_results.extend(row for row in payload.get("results") or []
                                           if isinstance(row, dict) and isinstance(row.get("write_back"), dict))
        if job.get("app_id") in {"images", "audio", "music", "videos", "models3d"} or (
            job.get("app_id") == "code" and job.get("skill_id") == "image_to_html"
        ) or (job.get("app_id") == "design" and job.get("skill_id") == "embroidery"):
            refs, aliases = _generated_ref_bindings(
                payload.get("results") or [], app_id=job.get("app_id"),
                metadata=payload.get("request_metadata"),
            )
            for ref in refs:
                if ref not in generated_refs:
                    generated_refs.append(ref)
                known = generated_aliases.setdefault(ref, [])
                for alias in aliases.get(ref, []):
                    if alias not in known:
                        known.append(alias)
                if aliases.get(ref):
                    result = next((row for row in payload.get("results", [])
                                   if isinstance(row, dict) and row.get("status") == "finished"
                                   and row.get("embed_ref") == ref
                                   and (row.get("child_embed_id") or row.get("embed_id")) == aliases[ref][0]), {})
                    authored_inline_outputs.append({
                        "app_id": job["app_id"], "skill_id": job["skill_id"],
                        "embed_ref": ref, "embed_id": aliases[ref][0], "status": "finished",
                        **({"filename": result["filename"]} if isinstance(result.get("filename"), str) else {}),
                    })
        by_call.setdefault(str(job["tool_call_id"]), []).append(payload)
    if result_embed_ids:
        request.completed_result_embed_ids = result_embed_ids
    if command_embed_ids:
        request.completed_command_embed_ids = command_embed_ids
    if sandbox_command_results:
        _attach_project_command_outcomes(request, sandbox_command_results)
    checkpoint["generated_embed_refs"] = generated_refs
    checkpoint["generated_embed_aliases"] = generated_aliases
    checkpoint["authored_inline_outputs"] = authored_inline_outputs
    history = checkpoint.get("current_message_history")
    if not isinstance(history, list):
        raise RuntimeError("Same-turn provider transcript is unavailable")
    matched: set[str] = set()
    restored_history: list[dict[str, Any]] = []
    for message in history:
        if not isinstance(message, dict):
            raise RuntimeError("Same-turn provider transcript is invalid")
        row = dict(message)
        call_id = str(row.get("tool_call_id") or "")
        if row.get("role") == "tool" and call_id in by_call:
            results = by_call[call_id]
            row["content"] = json.dumps(results[0] if len(results) == 1 else {
                "status": "finished" if all(result.get("status") == "finished" for result in results) else "partial",
                "results": results,
            }, ensure_ascii=False)
            matched.add(call_id)
        restored_history.append(row)
    if matched != set(by_call):
        raise RuntimeError("Same-turn provider transcript lost a tool-call identity")
    return restored_history


async def verify_resume_delivery(cache: Any, request: Any, delivery_task_id: str) -> bool:
    """Bind a resumed delivery to the sealed checkpoint and original owner/turn."""
    batch_id = request.same_turn_batch_id
    metadata = await cache.get(_key(batch_id, "batch")) if batch_id else None
    if not isinstance(metadata, dict):
        return False
    if any((metadata.get("user_id") != request.user_id,
            metadata.get("chat_id") != request.chat_id,
            metadata.get("turn_id") != request.message_id,
            metadata.get("checkpoint_ref") != request.agentic_context_ref,
            metadata.get("resume_task_id") not in (None, delivery_task_id))):
        return False
    if await cache.get(_key(batch_id, "resume_claim")) != delivery_task_id:
        return False
    if not await resume_authority_key(cache, metadata):
        return False
    if [slot.get("task_id") for slot in request.same_turn_slots] != metadata.get("task_ids"):
        return False
    if not isinstance(request.same_turn_checkpoint, dict):
        return False
    return True


def _attach_project_command_outcomes(request: Any, results: list[dict[str, Any]]) -> None:
    """Passing builds of the batch get app cards (the files themselves show as code embeds)."""
    from backend.apps.ai.processing.project_app_preview_card import built_app_folders

    focus = getattr(request, "active_project_focus", None) or {}
    project_id = focus.get("project_id")
    if not isinstance(project_id, str) or not project_id:
        return
    request.project_app_folders = built_app_folders(results) or None
