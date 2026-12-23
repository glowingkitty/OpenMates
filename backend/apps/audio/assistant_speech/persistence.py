# backend/apps/audio/assistant_speech/persistence.py
#
# Durable metadata for assistant-response speech assets. Records contain only
# owner and source identities plus operational state: speakable plaintext stays
# in the transient worker argument and generated audio lives in chatfiles.
# This module deliberately has no provider dependency.

from __future__ import annotations

import hashlib
from collections.abc import Awaitable, Callable, Mapping, Sequence
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import NAMESPACE_URL, uuid5

from backend.apps.audio.pricing import ASSISTANT_RESPONSE_SPEECH_MODEL
from backend.shared.python_utils import turn_timeline
from backend.shared.python_utils.fast_voice_settings import fast_voice_model

MANIFEST_COLLECTION = "assistant_speech_manifests"
SEGMENT_COLLECTION = "assistant_speech_segments"
LEASE_TTL_SECONDS = 210
MANIFEST_UPDATE_RETRIES = 5
SAFE_STATUS_FIELDS = ("segment_id", "status", "generated_asset_id", "duration_seconds", "error", "retryable", "kind")
PERSISTED_STATUS_FIELDS = SAFE_STATUS_FIELDS + ("billable_character_count",)
# The last voice-call manifest row this worker wrote, by manifest id. It only
# seeds the versioned membership update: a stale copy fails the version check
# and the retry reads the row, and "nothing to add" is never decided from it.
_WRITTEN_VOICE_MANIFESTS: dict[str, dict[str, object]] = {}
_WRITTEN_VOICE_MANIFEST_LIMIT = 256


def forget_written_voice_manifests() -> None:
    """Drop every remembered manifest row (tests start from a fresh worker)."""
    _WRITTEN_VOICE_MANIFESTS.clear()


def _remember_voice_manifest(manifest_id: str, row: Mapping[str, object]) -> None:
    _WRITTEN_VOICE_MANIFESTS.pop(manifest_id, None)
    _WRITTEN_VOICE_MANIFESTS[manifest_id] = dict(row)
    while len(_WRITTEN_VOICE_MANIFESTS) > _WRITTEN_VOICE_MANIFEST_LIMIT:
        _WRITTEN_VOICE_MANIFESTS.pop(next(iter(_WRITTEN_VOICE_MANIFESTS)))


def manifest_id_for(*, chat_id: str, assistant_message_id: str, source_version: int, voice_key: str, voice_version: int,
                    voice_call_id: str | None = None) -> str:
    # Billing is message-scoped; source and voice revisions replace segment
    # membership inside this manifest instead of creating another usage row.
    identity = f"{chat_id}:{assistant_message_id}"
    # Live delivery has no replay asset. A later explicit Speak request must
    # create its own cache and generation ledger rather than reuse call state.
    if voice_call_id:
        identity += f":voice-call:{voice_call_id}"
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()


async def _items(directus: Any, collection: str, params: dict[str, object]) -> list[dict[str, object]]:
    get_items = getattr(directus, "get_items", None)
    if not callable(get_items):
        return []
    rows = await get_items(collection, params=params, no_cache=True)
    return rows if isinstance(rows, list) else []


async def create_manifest_and_segments(
    directus: Any,
    *,
    user_id: str,
    chat_id: str,
    assistant_message_id: str,
    source_version: int,
    voice_profile: Mapping[str, object],
    segments: Sequence[Mapping[str, object]],
    voice_call_id: str | None = None,
    live_track_lease_id: str | None = None,
) -> dict[str, object]:
    """Create idempotent owner-scoped metadata without storing segment plaintext."""
    if live_track_lease_id and (not voice_call_id or len(segments) != 1
                               or segments[0].get("kind") != "voice_prose_turn"):
        raise ValueError("An initial speech lease requires one live call track")
    voice_key = str(voice_profile["key"])
    voice_version = int(voice_profile["version"])
    speech_model = ASSISTANT_RESPONSE_SPEECH_MODEL
    if voice_version == 3:
        from backend.apps.audio.assistant_speech.voice_profiles import resolve_assistant_voice_profile
        speech_model = resolve_assistant_voice_profile(voice_key, version=voice_version).model
    manifest_id = manifest_id_for(
        chat_id=chat_id,
        assistant_message_id=assistant_message_id,
        source_version=source_version,
        voice_key=voice_key,
        voice_version=voice_version,
        voice_call_id=voice_call_id,
    )
    ordered_segment_ids = [str(segment["segment_id"]) for segment in segments]
    manifest = {
        "manifest_id": manifest_id,
        "user_id": user_id,
        "chat_id": chat_id,
        "assistant_message_id": assistant_message_id,
        "source_version": source_version,
        "voice_profile_key": voice_key,
        "voice_profile_version": voice_version,
        "ordered_segment_ids": ordered_segment_ids,
        "status": "queued",
        "model": speech_model,
        "sealed": False,
        "billing_status": "pending",
        "billing_settled_segment_ids": [],
        "billing_settled_characters": 0,
        "execution_version": 0,
    }
    use_voice_primary_key = bool(voice_call_id and fast_voice_model())
    if use_voice_primary_key:
        # Concurrent clause and track registration must share one manifest,
        # including instances whose older schema has only the primary index.
        manifest["id"] = str(uuid5(NAMESPACE_URL, f"openmates:voice-manifest:{manifest_id}"))
    manifest_query = {"filter[manifest_id][_eq]": manifest_id, "limit": 1}
    # Only a versioned update may start from a remembered row.
    versioned = callable(getattr(directus, "update_item_if_version", None))
    written = _WRITTEN_VOICE_MANIFESTS.get(manifest_id) if use_voice_primary_key and versioned else None
    # Dev/CI turn timeline: which store calls a call's claim and first clause made.
    step = "voice_claim" if live_track_lease_id else "voice_clause"

    def mark(event: str) -> None:
        if voice_call_id:
            turn_timeline.mark(f"{step}_{event}")

    if not use_voice_primary_key:
        mark("manifest_unkeyed")
    if written is not None:
        mark("manifest_copy")
        current_rows = [dict(written)]
    else:
        current_rows = await _items(directus, MANIFEST_COLLECTION, manifest_query)
        mark("manifest_read")
        if use_voice_primary_key and versioned and current_rows:
            _remember_voice_manifest(manifest_id, current_rows[0])
    if not current_rows:
        created, stored = await directus.create_item(MANIFEST_COLLECTION, manifest)
        if created and use_voice_primary_key:
            current_rows = [stored or manifest]
            _remember_voice_manifest(manifest_id, current_rows[0])
            mark("manifest_created")
        elif not created:
            current_rows = await _items(directus, MANIFEST_COLLECTION, manifest_query)
            if not current_rows:
                raise RuntimeError("Unable to persist assistant speech manifest")

    # Segments this call added to the manifest have no row yet: rows are only
    # created after their membership lands, so their existence read is skipped.
    newly_added: set[str] = set()
    for _attempt in range(MANIFEST_UPDATE_RETRIES):
        newly_added = set()
        if not use_voice_primary_key or _attempt:
            current_rows = await _items(directus, MANIFEST_COLLECTION, manifest_query)
            if use_voice_primary_key and versioned and current_rows:
                _remember_voice_manifest(manifest_id, current_rows[0])
            mark("manifest_reread")
        if not current_rows:
            raise RuntimeError("Assistant speech manifest disappeared during update")
        current = current_rows[0]
        current_ids = list(current.get("ordered_segment_ids") or [])
        requested_ids = {str(segment["segment_id"]) for segment in segments}
        if current.get("sealed") and requested_ids - set(current_ids):
            return {**current, "dispatch_segment_ids": []}
        merged_ids = list(current_ids)
        for segment in segments:
            segment_id = str(segment["segment_id"])
            replaced_segment_id = str(segment.get("replaces_segment_id") or "")
            if replaced_segment_id in merged_ids:
                merged_ids[merged_ids.index(replaced_segment_id)] = segment_id
            elif segment_id not in merged_ids:
                merged_ids.append(segment_id)
        if merged_ids == current_ids:
            if written is not None and not _attempt:
                # Membership the remembered row already shows is confirmed by a read.
                continue
            break
        newly_added = set(merged_ids) - set(current_ids)
        row_id = current.get("id") or current.get("manifest_id")
        if current.get("execution_version") is None or current.get("sealed") is None:
            return {**current, "dispatch_segment_ids": []}
        expected_version = int(current["execution_version"])
        update_if_version = getattr(directus, "update_item_if_version", None)
        if not callable(update_if_version):
            await directus.update_item(MANIFEST_COLLECTION, str(row_id), {"ordered_segment_ids": merged_ids})
            break
        updated = await update_if_version(
            MANIFEST_COLLECTION,
            str(row_id),
            {"ordered_segment_ids": merged_ids, "execution_version": expected_version + 1},
            expected_version,
            version_field="execution_version",
            extra_filters={"sealed": False},
        )
        if updated:
            mark("manifest_updated")
            if use_voice_primary_key:
                _remember_voice_manifest(manifest_id, {
                    **current, "ordered_segment_ids": merged_ids, "execution_version": expected_version + 1,
                })
            break
    else:
        raise RuntimeError("Assistant speech manifest membership update conflicted repeatedly")

    dispatch_segment_ids: list[str] = []
    for segment in segments:
        segment_id = str(segment["segment_id"])
        existing = [] if segment_id in newly_added else await _items(
            directus,
            SEGMENT_COLLECTION,
            {"filter[segment_id][_eq]": segment_id, "limit": 1},
        )
        if existing:
            if not live_track_lease_id and str(existing[0].get("status") or "") in {"error", "cancelled"}:
                dispatch_segment_ids.append(segment_id)
            continue
        record = {
            "segment_id": segment_id,
            "manifest_id": manifest_id,
            "user_id": user_id,
            "chat_id": chat_id,
            "assistant_message_id": assistant_message_id,
            "source_version": source_version,
            "sequence": int(segment["sequence"]),
            "kind": str(segment.get("kind") or "prose_paragraph"),
            "source_hash": str(segment["source_hash"]),
            "voice_profile_key": voice_key,
            "voice_profile_version": voice_version,
            "live_mock_mode": segment.get("live_mock_mode"),
            "live_mock_group": segment.get("live_mock_group"),
            **({"live_billing_charge_id": segment["live_billing_charge_id"]}
               if live_track_lease_id and segment.get("live_billing_charge_id") else {}),
            "live_mock_required": segment.get("live_mock_required"),
            "status": str(segment.get("dispatch_status") or "queued"),
            "execution_version": 0,
            "lease_id": None,
            "lease_expires_at": None,
        }
        if live_track_lease_id:
            record.update(
                id=str(uuid5(NAMESPACE_URL, f"openmates:voice-track:{segment_id}")),
                status="generating", execution_version=1, lease_id=live_track_lease_id,
                lease_expires_at=(datetime.now(timezone.utc) + timedelta(seconds=LEASE_TTL_SECONDS)).isoformat(),
            )
        created, _ = await directus.create_item(SEGMENT_COLLECTION, record)
        mark("segment_created")
        if not created:
            concurrent = await _items(
                directus, SEGMENT_COLLECTION, {"filter[segment_id][_eq]": segment_id, "limit": 1},
            )
            if not concurrent:
                raise RuntimeError("Unable to persist assistant speech segment")
            if (segment_id in newly_added and not live_track_lease_id
                    and str(concurrent[0].get("status") or "") in {"error", "cancelled"}):
                # Same retry rule as a row found by the existence read.
                dispatch_segment_ids.append(segment_id)
            continue
        dispatch_segment_ids.append(segment_id)
    return {**manifest, "dispatch_segment_ids": dispatch_segment_ids}


async def seal_speech_manifest(directus: Any, manifest_id: str) -> bool:
    """Seal final segment membership before one aggregate billing attempt."""
    _WRITTEN_VOICE_MANIFESTS.pop(manifest_id, None)
    for _attempt in range(MANIFEST_UPDATE_RETRIES):
        rows = await _items(directus, MANIFEST_COLLECTION, {"filter[manifest_id][_eq]": manifest_id, "limit": 1})
        if not rows:
            return False
        manifest = rows[0]
        if manifest.get("sealed"):
            return True
        row_id = manifest.get("id") or manifest.get("manifest_id")
        update_if_version = getattr(directus, "update_item_if_version", None)
        if not callable(update_if_version):
            await directus.update_item(MANIFEST_COLLECTION, str(row_id), {"sealed": True})
            return True
        if manifest.get("execution_version") is None or manifest.get("sealed") is None:
            await directus.update_item(
                MANIFEST_COLLECTION,
                str(row_id),
                {"execution_version": 0, "sealed": True},
            )
            return True
        expected_version = int(manifest["execution_version"])
        sealed = await update_if_version(
            MANIFEST_COLLECTION,
            str(row_id),
            {"sealed": True, "execution_version": expected_version + 1},
            expected_version,
            version_field="execution_version",
            extra_filters={"sealed": False},
        )
        if sealed:
            return True
    raise RuntimeError("Assistant speech manifest sealing conflicted repeatedly")


async def prepare_manifest_billing(directus: Any, manifest_id: str) -> dict[str, object] | None:
    """Return plaintext-free aggregate metadata only when final work is terminal."""
    manifests = await _items(directus, MANIFEST_COLLECTION, {"filter[manifest_id][_eq]": manifest_id, "limit": 1})
    if not manifests:
        return None
    manifest = manifests[0]
    if not manifest.get("sealed") or manifest.get("billing_status") in {"committed", "not_billable"}:
        return None
    segments = await _items(directus, SEGMENT_COLLECTION, {"filter[manifest_id][_eq]": manifest_id, "limit": -1})
    expected_ids = {str(value) for value in (manifest.get("ordered_segment_ids") or [])}
    current = {str(segment.get("segment_id")): segment for segment in segments if str(segment.get("segment_id")) in expected_ids}
    if expected_ids - current.keys():
        return None
    if any(str(segment.get("status") or "") in {"queued", "generating"} for segment in current.values()):
        return None
    if any(segment.get("status") == "error" and segment.get("retryable") for segment in current.values()):
        return None
    ready = [segment for segment in current.values() if segment.get("status") == "ready"]
    if any(not isinstance(segment.get("billable_character_count"), int) or int(segment["billable_character_count"]) <= 0 for segment in ready):
        raise RuntimeError("Ready assistant speech segment is missing billable character metadata")
    return {
        "manifest_row_id": str(manifest.get("id") or manifest_id),
        "user_id": str(manifest["user_id"]),
        "chat_id": str(manifest["chat_id"]),
        "assistant_message_id": str(manifest["assistant_message_id"]),
        "model": str(manifest.get("model") or ""),
        "submitted_characters": sum(int(segment.get("billable_character_count") or 0) for segment in ready),
        "duration_seconds": sum(float(segment.get("duration_seconds") or 0) for segment in ready),
    }


async def complete_manifest_billing(directus: Any, manifest_row_id: str, *, usage_id: str | None) -> None:
    status = "committed" if usage_id else "not_billable"
    await directus.update_item(MANIFEST_COLLECTION, manifest_row_id, {"billing_status": status, "billing_usage_id": usage_id})


async def prepare_next_segment_billing(directus: Any, manifest_id: str) -> dict[str, object] | None:
    """Claim one ready, unsettled segment; plaintext and audio never enter the ledger."""
    for _attempt in range(MANIFEST_UPDATE_RETRIES):
        manifests = await _items(directus, MANIFEST_COLLECTION, {"filter[manifest_id][_eq]": manifest_id, "limit": 1})
        if not manifests:
            return None
        manifest = manifests[0]
        rows = await _items(directus, SEGMENT_COLLECTION, {"filter[manifest_id][_eq]": manifest_id, "limit": -1})
        ready = sorted((row for row in rows if row.get("status") == "ready"), key=lambda row: (int(row.get("sequence") or 0), str(row.get("segment_id"))))
        if any(not isinstance(row.get("billable_character_count"), int) or int(row["billable_character_count"]) <= 0 for row in ready):
            raise RuntimeError("Ready assistant speech segment is missing billable character metadata")
        row_id = str(manifest.get("id") or manifest_id)
        version = int(manifest.get("execution_version") or 0)
        update_if_version = getattr(directus, "update_item_if_version", None)
        if not callable(update_if_version):
            raise RuntimeError("Assistant speech billing requires conditional updates")
        settled_ids = [str(value) for value in (manifest.get("billing_settled_segment_ids") or [])]
        settled_characters = int(manifest.get("billing_settled_characters") or 0)
        if (manifest.get("billing_status") == "committed" and not settled_ids and not settled_characters):
            # Old aggregate usage already covered every ready segment at cutover.
            migrated_ids = [str(row["segment_id"]) for row in ready]
            migrated_count = sum(int(row["billable_character_count"]) for row in ready)
            migrated = await update_if_version(
                MANIFEST_COLLECTION, row_id,
                {"billing_settled_segment_ids": migrated_ids, "billing_settled_characters": migrated_count,
                 "execution_version": version + 1},
                version, version_field="execution_version",
            )
            if migrated:
                for row in ready:
                    await directus.update_item(
                        SEGMENT_COLLECTION, str(row.get("id") or row["segment_id"]),
                        {"billing_usage_id": str(manifest.get("billing_usage_id") or "settled-legacy")},
                    )
                return None
            continue
        unsettled = [row for row in ready if str(row["segment_id"]) not in settled_ids]
        if not unsettled:
            for row in ready:
                if not row.get("billing_usage_id"):
                    await directus.update_item(
                        SEGMENT_COLLECTION, str(row.get("id") or row["segment_id"]),
                        {"billing_usage_id": str(manifest.get("billing_usage_id") or "settled-no-credit")},
                    )
            return None
        claim_id = str(manifest.get("billing_claim_segment_id") or "")
        segment = next((row for row in unsettled if str(row["segment_id"]) == claim_id), None) if claim_id else None
        if segment is None:
            segment = unsettled[0]
            claim_id = str(segment["segment_id"])
            claimed = await update_if_version(
                MANIFEST_COLLECTION, row_id,
                {"billing_claim_segment_id": claim_id,
                 "billing_claim_expires_at": (datetime.now(timezone.utc) + timedelta(seconds=LEASE_TTL_SECONDS)).isoformat(),
                 "execution_version": version + 1},
                version, version_field="execution_version",
            )
            if not claimed:
                continue
            version += 1
        else:
            # A redelivery may safely retry the same stable charge key. The
            # internal billing endpoint deduplicates even after a worker crash.
            expires = _parse_timestamp(manifest.get("billing_claim_expires_at"))
            if expires and expires < datetime.now(timezone.utc):
                refreshed = await update_if_version(
                    MANIFEST_COLLECTION, row_id,
                    {"billing_claim_expires_at": (datetime.now(timezone.utc) + timedelta(seconds=LEASE_TTL_SECONDS)).isoformat(),
                     "execution_version": version + 1},
                    version, version_field="execution_version",
                )
                if not refreshed:
                    continue
                version += 1
        return {
            "manifest_row_id": row_id, "manifest_id": manifest_id, "segment_id": claim_id,
            "segment_row_id": str(segment.get("id") or claim_id), "execution_version": version,
            "live_billing_charge_id": segment.get("live_billing_charge_id"),
            "user_id": str(manifest["user_id"]), "chat_id": str(manifest["chat_id"]),
            "assistant_message_id": str(manifest["assistant_message_id"]),
            "model": str(manifest.get("model") or ""), "settled_characters": settled_characters,
            "submitted_characters": int(segment["billable_character_count"]),
            "duration_seconds": float(segment.get("duration_seconds") or 0),
            "settled_segment_ids": settled_ids,
        }
    raise RuntimeError("Assistant speech billing claim conflicted repeatedly")


async def complete_segment_billing(directus: Any, billing: Mapping[str, object], *, usage_id: str | None) -> bool:
    """Atomically advance cumulative characters and the settled segment ledger."""
    segment_id = str(billing["segment_id"])
    row_id = str(billing["manifest_row_id"])
    version = int(billing["execution_version"])
    settled_ids = [str(value) for value in billing["settled_segment_ids"]]
    characters = int(billing["settled_characters"]) + int(billing["submitted_characters"])
    updated = await directus.update_item_if_version(
        MANIFEST_COLLECTION, row_id,
        {"billing_settled_segment_ids": [*settled_ids, segment_id],
         "billing_settled_characters": characters, "billing_claim_segment_id": None,
         "billing_claim_expires_at": None, "billing_status": "incremental",
         "execution_version": version + 1},
        version, version_field="execution_version", extra_filters={"billing_claim_segment_id": segment_id},
    )
    if updated:
        await directus.update_item(SEGMENT_COLLECTION, str(billing["segment_row_id"]), {"billing_usage_id": usage_id or "settled-no-credit"})
        return True
    manifests = await _items(directus, MANIFEST_COLLECTION, {"filter[manifest_id][_eq]": billing["manifest_id"], "limit": 1})
    if manifests and segment_id in (manifests[0].get("billing_settled_segment_ids") or []):
        return False
    raise RuntimeError("Assistant speech billing completion conflicted")


async def update_segment_status(directus: Any, segment_id: str, result: Mapping[str, object]) -> None:
    """Persist only safe operational metadata from a completed worker result."""
    record = {field: result[field] for field in PERSISTED_STATUS_FIELDS if field in result}
    record.pop("segment_id", None)
    if result.get("status") in {"ready", "error", "cancelled", "invalidated"}:
        record.update({"lease_id": None, "lease_expires_at": None})
    if not record:
        return
    rows = await _items(directus, SEGMENT_COLLECTION, {"filter[segment_id][_eq]": segment_id, "limit": 1})
    if not rows:
        raise RuntimeError("Assistant speech segment no longer exists")
    row_id = rows[0].get("id") or rows[0].get("segment_id")
    await directus.update_item(SEGMENT_COLLECTION, str(row_id), record)


async def finalize_speech_segment_execution(
    directus: Any,
    segment_id: str,
    result: Mapping[str, object],
    *,
    lease_id: str,
    execution_version: int,
    completed_live: bool = False,
) -> bool:
    """Publish a terminal result only from the exact worker claim that produced it."""
    record = {field: result[field] for field in PERSISTED_STATUS_FIELDS if field in result}
    record.pop("segment_id", None)
    record.update({"lease_id": None, "lease_expires_at": None})
    rows = await _items(directus, SEGMENT_COLLECTION, {"filter[segment_id][_eq]": segment_id, "limit": 1})
    if not rows:
        return False
    expected_status = "generating"
    if completed_live:
        # Completion accounting is independent from a subsequent hangup. This
        # exact execution may settle after cancellation, without publishing any
        # further audio or authorizing replay of its transient call source.
        expected_status = str(rows[0].get("status") or "")
        if expected_status not in {"generating", "cancelled", "invalidated"}:
            return expected_status == "ready" and rows[0].get("billable_character_count") == result.get("billable_character_count")
    row_id = rows[0].get("id") or rows[0].get("segment_id")
    update_if_version = getattr(directus, "update_item_if_version", None)
    if not callable(update_if_version):
        raise RuntimeError("Assistant speech finalization requires conditional updates")
    finalized = await update_if_version(
        SEGMENT_COLLECTION,
        str(row_id),
        record,
        execution_version,
        version_field="execution_version",
        extra_filters={"status": expected_status, "lease_id": lease_id},
    )
    if finalized:
        return True

    # Directus can acknowledge a filtered batch PATCH without returning the row.
    # Confirm the durable state before compensating a generated, charged asset.
    current = await get_speech_segment(directus, segment_id)
    return (
        current is not None
        and current.get("status") == result.get("status")
        and current.get("generated_asset_id") == result.get("generated_asset_id")
    )


async def get_speech_segment(directus: Any, segment_id: str) -> dict[str, object] | None:
    """Return durable state so redelivered tasks reuse a completed asset."""
    rows = await _items(directus, SEGMENT_COLLECTION, {"filter[segment_id][_eq]": segment_id, "limit": 1})
    return rows[0] if rows else None


async def invalidate_speech_segment(directus: Any, segment_id: str) -> None:
    """Make a rewritten source segment ineligible for current-message playback."""
    rows = await _items(directus, SEGMENT_COLLECTION, {"filter[segment_id][_eq]": segment_id, "limit": 1})
    if not rows:
        return
    row_id = rows[0].get("id") or rows[0].get("segment_id")
    await directus.update_item(SEGMENT_COLLECTION, str(row_id), {"status": "invalidated"})


async def tombstone_speech_assets(
    directus: Any,
    *,
    user_id: str,
    chat_id: str,
    assistant_message_id: str,
) -> bool:
    """Make assets ineligible before asynchronous cleanup can race a worker."""
    rows = await _items(
        directus,
        SEGMENT_COLLECTION,
        {
            "filter[user_id][_eq]": user_id,
            "filter[chat_id][_eq]": chat_id,
            "filter[assistant_message_id][_eq]": assistant_message_id,
            "limit": -1,
        },
    )
    changed = False
    for row in rows:
        row_id = row.get("id") or row.get("segment_id")
        if row_id and row.get("status") != "cancelled":
            await directus.update_item(SEGMENT_COLLECTION, str(row_id), {"status": "cancelled"})
            changed = True
    return changed


async def cancel_queued_speech_assets(
    directus: Any,
    *,
    user_id: str,
    chat_id: str,
    assistant_message_id: str,
) -> bool:
    """Cancel only unclaimed work; a claimed worker may settle its one execution."""
    rows = await _items(
        directus,
        SEGMENT_COLLECTION,
        {
            "filter[user_id][_eq]": user_id,
            "filter[chat_id][_eq]": chat_id,
            "filter[assistant_message_id][_eq]": assistant_message_id,
            "filter[status][_eq]": "queued",
            "limit": -1,
        },
    )
    update_if_version = getattr(directus, "update_item_if_version", None)
    changed = False
    for row in rows:
        row_id = row.get("id") or row.get("segment_id")
        if row_id and callable(update_if_version):
            cancelled = await update_if_version(
                SEGMENT_COLLECTION,
                str(row_id),
                {"status": "cancelled"},
                int(row.get("execution_version") or 0),
                version_field="execution_version",
                extra_filters={"status": "queued"},
            )
            changed = changed or bool(cancelled)
        elif row_id:
            await directus.update_item(SEGMENT_COLLECTION, str(row_id), {"status": "cancelled"})
            changed = True
    return changed


async def claim_speech_segment_execution(
    directus: Any,
    segment_id: str,
    *,
    lease_id: str,
) -> dict[str, object] | None:
    """Durably claim a queued segment before its provider request is issued."""
    segment = await get_speech_segment(directus, segment_id)
    if segment is None or str(segment.get("status") or "") in {"cancelled", "deleted", "invalidated", "ready"}:
        return None
    if str(segment.get("status") or "") == "generating" and segment.get("lease_id") != lease_id:
        lease_expires_at = _parse_timestamp(segment.get("lease_expires_at"))
        if lease_expires_at is None or lease_expires_at > datetime.now(timezone.utc):
            return None
    row_id = segment.get("id") or segment.get("segment_id")
    expected_version = int(segment.get("execution_version") or 0)
    claim = {
        "status": "generating",
        "lease_id": lease_id,
        "lease_expires_at": (datetime.now(timezone.utc) + timedelta(seconds=LEASE_TTL_SECONDS)).isoformat(),
        "execution_version": expected_version + 1,
    }
    update_if_version = getattr(directus, "update_item_if_version", None)
    if callable(update_if_version):
        claimed = await update_if_version(
            SEGMENT_COLLECTION,
            str(row_id),
            claim,
            expected_version,
            version_field="execution_version",
            extra_filters={"status": str(segment.get("status") or "queued")},
        )
        if not claimed:
            return None
        return {**segment, **claimed, **claim}
    # Minimal Directus doubles do not expose conditional updates. Production
    # services always use the versioned claim above before provider execution.
    await directus.update_item(SEGMENT_COLLECTION, str(row_id), claim)
    return {**segment, **claim}


async def _cleanup_items(directus: Any, collection: str, params: dict[str, object]) -> list[dict[str, object]]:
    """Require a successful read before discarding cleanup authority."""
    rows = await directus.get_items(collection, params=params, no_cache=True, raise_on_error=True)
    if not isinstance(rows, list):
        raise RuntimeError(f"Assistant speech cleanup could not read {collection}")
    return rows


async def _delete_cleanup_record(directus: Any, collection: str, row_id: object) -> None:
    """Retain dependent metadata when Directus cannot confirm deletion."""
    if not row_id:
        raise RuntimeError(f"Assistant speech cleanup identity missing for {collection}")
    if await directus.delete_item(collection, str(row_id)) is False:
        # A duplicate cleanup may have removed it concurrently. Confirm absence;
        # False alone also represents permission, transport, and database errors.
        remaining = await _cleanup_items(directus, collection, {"filter[id][_eq]": str(row_id), "limit": 1})
        if remaining:
            raise RuntimeError(f"Assistant speech cleanup could not delete {collection}")


async def delete_speech_assets(
    directus: Any,
    *,
    user_id: str,
    chat_id: str,
    assistant_message_id: str,
    delete_asset: Callable[[dict[str, object]], Awaitable[None]] | None = None,
) -> None:
    """Remove dependent assets before their owner-scoped cleanup authority."""
    scope = {
        "filter[user_id][_eq]": user_id,
        "filter[chat_id][_eq]": chat_id,
        "filter[assistant_message_id][_eq]": assistant_message_id,
        "limit": -1,
    }
    rows = await _cleanup_items(directus, SEGMENT_COLLECTION, scope)
    # Confirm cancellation here rather than trusting a previous dispatch. Keep
    # every row until all storage cleanup succeeds, so retries retain identities.
    for row in rows:
        row_id = row.get("id") or row.get("segment_id")
        if not row_id:
            raise RuntimeError("Assistant speech cleanup segment identity missing")
        if row.get("status") != "cancelled":
            updated = await directus.update_item(SEGMENT_COLLECTION, str(row_id), {"status": "cancelled"})
            if not updated:
                raise RuntimeError("Assistant speech cleanup cancellation failed")
    # Re-read after cancellation: an executing worker can have published its
    # pending asset identity while the cancellation was being persisted.
    rows = await _cleanup_items(directus, SEGMENT_COLLECTION, scope)
    for row in rows:
        # Only a reserved upload can outlive cancellation: reserving an asset
        # requires a generating row under the exact claim CAS. An unreserved
        # manual worker and an ephemeral live worker cannot upload after this
        # cancellation. Reserved uploads retain authority until compensation or
        # lease expiry, even when no upload_files index exists yet.
        deadline = _parse_timestamp(row.get("lease_expires_at"))
        if row.get("pending_generated_asset_id") and (
            (deadline is not None and deadline > datetime.now(timezone.utc))
            or (row.get("lease_id") and deadline is None)
        ):
            raise RuntimeError("Assistant speech cleanup is waiting for the execution lease")
        if row.get("status") != "cancelled":
            raise RuntimeError("Assistant speech cleanup cancellation was not confirmed")
    for row in rows:
        if delete_asset is None and (row.get("generated_asset_id") or row.get("pending_generated_asset_id")):
            raise RuntimeError("Assistant speech cleanup requires asset deletion")
        if delete_asset is not None:
            await delete_asset({**row, "status": "cancelled"})
    for row in rows:
        await _delete_cleanup_record(directus, SEGMENT_COLLECTION, row.get("id") or row.get("segment_id"))
    manifests = await _cleanup_items(directus, MANIFEST_COLLECTION, scope)
    for manifest in manifests:
        await _delete_cleanup_record(directus, MANIFEST_COLLECTION, manifest.get("id") or manifest.get("manifest_id"))


async def cleanup_generated_speech_asset(
    directus: Any,
    generated_asset_id: str,
    *,
    delete_file: Callable[[str], Awaitable[None]],
    fallback_file_key: str | None = None,
) -> None:
    """Delete objects before upload references; failures retain retry authority."""
    uploads = await _cleanup_items(
        directus, "upload_files",
        {"filter[embed_id][_eq]": generated_asset_id, "fields": "id,files_metadata", "limit": -1},
    )
    # The reserved server-derived key survives a crash after S3 PUT but before
    # upload indexing. Delete it before discarding either index or segment row.
    if fallback_file_key:
        await delete_file(fallback_file_key)
    for upload in uploads:
        files = upload.get("files_metadata")
        if not isinstance(files, dict) or not files:
            raise RuntimeError("Assistant speech cleanup upload metadata unavailable")
        for metadata in files.values():
            if not isinstance(metadata, dict) or not isinstance(metadata.get("s3_key"), str) or not metadata["s3_key"]:
                raise RuntimeError("Assistant speech cleanup object identity unavailable")
            # S3 deletion either succeeds or persists regional purge authority;
            # it raises on failure and deliberately does not return a boolean.
            if metadata["s3_key"] != fallback_file_key:
                await delete_file(metadata["s3_key"])
        await _delete_cleanup_record(directus, "upload_files", upload.get("id"))


def safe_segment_status(result: Mapping[str, object]) -> dict[str, object]:
    """Build a client event without plaintext, provider, or billing internals."""
    status = {field: result[field] for field in SAFE_STATUS_FIELDS if field in result}
    if "sequence" in result:
        status["sequence"] = result["sequence"]
    return status


def _parse_timestamp(value: object) -> datetime | None:
    if not isinstance(value, str) or not value:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed
