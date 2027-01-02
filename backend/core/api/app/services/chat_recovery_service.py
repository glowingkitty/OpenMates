"""
Internal client for atomic chat completion recovery persistence.

The public API and workers authorize recovery operations, then this service
delegates the cross-collection transaction to the internal Directus extension.
Payloads may contain ciphertext and sealed envelopes and are never logged.
"""

from __future__ import annotations

import logging
import os
import hashlib
import hmac
import json
import asyncio
from collections.abc import Mapping
from functools import lru_cache
from typing import Any

import httpx

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client


logger = logging.getLogger(__name__)

_RECOVERY_STATUS = frozenset({"get_finished_turn", "has_pending_chat_outputs"})
_QUEUE_READS = frozenset({
    "list_pending_queued_messages", "get_queued_revision_state", "get_sealed_job_receipt",
})
_QUEUE_DISPATCH = frozenset({
    "mark_queued_message_pending", "mark_queued_message_paused", "mark_queued_message_started",
    "restore_queued_message_pending",
})
_QUEUE_REVISION = frozenset({
    "revise_queued_message_ciphertext", "commit_queued_message_revision",
    "abort_queued_message_revision", "pause_consumed_steers_for_task",
})
_RECOVERY_JOBS = frozenset({
    "list_available_jobs", "lease_job", "renew_lease", "lookup_chat_deletion_fences",
    "disqualify_call_cleanup_owner", "persist_call_lifecycle", "get_cutover_state", "set_sends_paused",
})
_RECOVERY_PRODUCERS = frozenset({
    "register_output_producer", "register_legacy_output_producer", "verify_volatile_output_actor",
    "register_authorized_rerender", "register_authorized_direct_skill",
    "complete_authorized_direct_skill", "complete_authorized_standalone_asset",
    "complete_authorized_rerender", "complete_authorized_direct_by_embed",
    "claim_authorized_direct_producer", "verify_claimed_output_producer",
    "reconcile_authorized_direct_completions", "resolve_output_producer",
    "register_output_producer_child", "close_output_producer",
    "classify_untagged_output_producer", "get_producer_output",
})
# Stopgap until the Rust replacement: these sets route ported transaction operations to the
# Rust data layer when their area switch is on; every other operation stays on Directus.
_RECOVERY_LEGACY = frozenset({
    "cleanup_expired", "acknowledge_failure_alert", "admit_legacy_inference",
    "bind_ordinary_legacy_dispatch", "claim_legacy_inference_start", "prepare_legacy_batch",
    "claim_legacy_batch", "mark_legacy_inference_completed", "acknowledge_legacy_persistence",
    "authorize_legacy_completion", "release_legacy_inference", "activate_protocol_epoch",
})
_OUTPUT_READS = frozenset({
    "list_pending_outputs", "get_pending_output", "get_output_status", "get_replay_output",
    "get_replay_outputs", "register_legacy_output_asset_references", "get_legacy_output_asset_binding",
    "inspect_output_asset_references", "release_output_asset_references",
})
_TURN_ADMISSION = frozenset({
    "prepare_preflight", "prepare_personal_voice_preflight", "admit_first_personal",
    "admit_saved_personal", "enqueue_inference", "verify_routing_admission",
    "create_sealed_job", "invalidate_deletion", "invalidate_rewind",
})
_OUTPUT_WRITES = frozenset({
    "create_sealed_output", "prepare_sealed_output", "create_sealed_outputs", "persist_output_message",
    "persist_output_summary", "persist_terminal", "acknowledge_output_checkpoint",
    "mark_child_result_delivered", "mark_child_parent_consumed", "mark_child_canonical_acknowledged",
    "acknowledge_output_embed",
})
_METADATA_RECOVERY = frozenset({
    "create_metadata_job", "list_metadata_jobs", "metadata_job_admitted",
    "claim_metadata_job", "persist_metadata_job",
})


@lru_cache(maxsize=1)
def _recovery_status_reader() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_RECOVERY_STATUS_BACKEND", "OPENMATES_DATA_CHAT_RECOVERY_STATUS_TOKEN")


@lru_cache(maxsize=1)
def _queue_reader() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_QUEUE_READ_BACKEND", "OPENMATES_DATA_CHAT_QUEUE_READ_TOKEN")


@lru_cache(maxsize=1)
def _queue_dispatch_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_QUEUE_DISPATCH_BACKEND", "OPENMATES_DATA_CHAT_QUEUE_DISPATCH_TOKEN")


@lru_cache(maxsize=1)
def _queue_revision_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_QUEUE_REVISION_BACKEND", "OPENMATES_DATA_CHAT_QUEUE_REVISION_TOKEN")


@lru_cache(maxsize=1)
def _recovery_jobs_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_RECOVERY_JOBS_BACKEND", "OPENMATES_DATA_CHAT_RECOVERY_JOBS_TOKEN")


@lru_cache(maxsize=1)
def _metadata_recovery_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_METADATA_RECOVERY_BACKEND", "OPENMATES_DATA_CHAT_METADATA_RECOVERY_TOKEN")


@lru_cache(maxsize=1)
def _recovery_producers_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_RECOVERY_PRODUCERS_BACKEND", "OPENMATES_DATA_CHAT_RECOVERY_PRODUCERS_TOKEN")


@lru_cache(maxsize=1)
def _recovery_legacy_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_RECOVERY_LEGACY_BACKEND", "OPENMATES_DATA_CHAT_RECOVERY_LEGACY_TOKEN")


@lru_cache(maxsize=1)
def _output_reads_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_RECOVERY_OUTPUT_READS_BACKEND", "OPENMATES_DATA_CHAT_RECOVERY_OUTPUT_READS_TOKEN")


@lru_cache(maxsize=1)
def _output_writes_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_RECOVERY_OUTPUTS_BACKEND", "OPENMATES_DATA_CHAT_RECOVERY_OUTPUTS_TOKEN")


@lru_cache(maxsize=1)
def _turn_admission_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_TURN_ADMISSION_BACKEND", "OPENMATES_DATA_CHAT_TURN_ADMISSION_TOKEN")


@lru_cache(maxsize=1)
def _message_version_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_CHAT_MESSAGE_VERSION_BACKEND", "OPENMATES_DATA_CHAT_MESSAGE_VERSION_TOKEN")


@lru_cache(maxsize=1)
def _inference_dispatch_writer() -> LoopBoundClient | None:
    return create_client(
        "OPENMATES_INFERENCE_DISPATCH_RECEIPT_BACKEND", "OPENMATES_DATA_INFERENCE_DISPATCH_RECEIPT_TOKEN",
    )


@lru_cache(maxsize=1)
def _outbox_release_writer() -> LoopBoundClient | None:
    return create_client("OPENMATES_INFERENCE_OUTBOX_RELEASE_BACKEND", "OPENMATES_DATA_INFERENCE_OUTBOX_RELEASE_TOKEN")


_INFERENCE_LIFECYCLE = frozenset({
    "claim_inference", "pause_inference_for_skill", "resume_inference_for_skill",
    "mark_inference_failed",
    "verify_committed_team_message",
})


@lru_cache(maxsize=1)
def _inference_lifecycle_writer() -> LoopBoundClient | None:
    return create_client(
        "OPENMATES_CHAT_INFERENCE_LIFECYCLE_BACKEND", "OPENMATES_DATA_CHAT_INFERENCE_LIFECYCLE_TOKEN",
    )


def create_chat_cleanup_writer() -> httpx.AsyncClient | None:
    """Provision the independently scoped private call cleanup writer."""
    return create_client("OPENMATES_CHAT_CLEANUP_BACKEND", "OPENMATES_DATA_CHAT_CLEANUP_TOKEN")


def create_personal_chat_draft_writer() -> httpx.AsyncClient | None:
    """Provision the independently scoped immutable chat draft writer."""
    return create_client("OPENMATES_PERSONAL_CHAT_DRAFT_BACKEND", "OPENMATES_DATA_PERSONAL_CHAT_DRAFT_TOKEN")

RECOVERY_OPERATIONS = {
    "register_personal_chat_draft",
    "update_call_cleanup_candidate",
    "disqualify_call_cleanup_owner",
    "persist_call_lifecycle",
    "revise_queued_message_ciphertext",
    "commit_queued_message_revision",
    "abort_queued_message_revision",
    "mark_queued_message_pending",
    "mark_queued_message_paused",
    "pause_consumed_steers_for_task",
    "list_pending_queued_messages",
    "get_sealed_job_receipt",
    "get_queued_revision_state",
    "verify_routing_admission",
    "mark_queued_message_started",
    "advance_user_message_version",
    "restore_queued_message_pending",
    "create_metadata_job",
    "metadata_job_admitted",
    "list_metadata_jobs",
    "claim_metadata_job",
    "persist_metadata_job",
    "prepare_preflight",
    "prepare_personal_voice_preflight",
    "admit_first_personal",
    "admit_saved_personal",
    "verify_committed_team_message",
    "enqueue_inference",
    "release_inference_outbox",
    "claim_inference",
    "pause_inference_for_skill",
    "resume_inference_for_skill",
    "mark_outbox_dispatched",
    "mark_inference_failed",
    "create_sealed_job",
    "create_sealed_output",
    "create_sealed_outputs",
    "prepare_sealed_output",
    "register_output_producer",
    "register_legacy_output_producer",
    "verify_volatile_output_actor",
    "resolve_output_producer",
    "register_output_producer_child",
    "close_output_producer",
    "classify_untagged_output_producer",
    "get_producer_output",
    "get_replay_output",
    "get_replay_outputs",
    "register_authorized_rerender",
    "register_authorized_direct_skill",
    "complete_authorized_direct_skill",
    "complete_authorized_standalone_asset",
    "complete_authorized_rerender",
    "complete_authorized_direct_by_embed",
    "claim_authorized_direct_producer",
    "verify_claimed_output_producer",
    "reconcile_authorized_direct_completions",
    "list_pending_outputs",
    "get_pending_output",
    "get_output_status",
    "persist_output_message",
    "persist_output_summary",
    "has_pending_chat_outputs",
    "acknowledge_output_checkpoint",
    "acknowledge_output_embed",
    "mark_child_result_delivered",
    "mark_child_parent_consumed",
    "mark_child_canonical_acknowledged",
    "list_available_jobs",
    "get_finished_turn",
    "lease_job",
    "renew_lease",
    "persist_terminal",
    "invalidate_deletion",
    "invalidate_rewind",
    "lookup_chat_deletion_fences",
    "cleanup_expired",
    "acknowledge_failure_alert",
    "get_cutover_state",
    "set_sends_paused",
    "admit_legacy_inference",
    "bind_ordinary_legacy_dispatch",
    "claim_legacy_inference_start",
    "register_legacy_output_asset_references",
    "get_legacy_output_asset_binding",
    "inspect_output_asset_references",
    "release_output_asset_references",
    "prepare_legacy_batch",
    "claim_legacy_batch",
    "release_legacy_inference",
    "mark_legacy_inference_completed",
    "acknowledge_legacy_persistence",
    "authorize_legacy_completion",
    "activate_protocol_epoch",
}


class ChatRecoveryProtocolError(RuntimeError):
    def __init__(self, status_code: int, code: str) -> None:
        self.status_code = status_code
        self.code = code
        super().__init__(f"Chat recovery operation failed: {code}")


class ChatRecoveryService:
    def __init__(self, directus_service: Any) -> None:
        self._directus = directus_service

    async def register_legacy_output_asset_references(self, data: Mapping[str, Any]) -> dict[str, Any]:
        """Bind selected storage metadata to an actual ordinary legacy admission."""
        result = await self.execute("register_legacy_output_asset_references", dict(data))
        if (result.get("registered") is not True
                or type(result.get("idempotent")) is not bool
                or any(result.get(key) != data.get(key) for key in ("task_identity", "embed_id", "output_version"))):
            raise RuntimeError("Malformed legacy asset registration receipt")
        return result

    async def get_legacy_output_asset_binding(self, data: Mapping[str, Any]) -> dict[str, Any] | None:
        """Read an exact trusted binding; no client plaintext or storage key grant."""
        result = await self.execute("get_legacy_output_asset_binding", dict(data))
        if "binding" not in result:
            raise RuntimeError("Malformed legacy output asset binding")
        binding = result.get("binding")
        if binding is None:
            return None
        if (not isinstance(binding, dict)
                or set(binding) != {"task_identity", "embed_id", "output_version", "content_commitment"}
                or any(not isinstance(binding.get(key), str) or not binding[key]
                       for key in ("task_identity", "embed_id", "content_commitment"))
                or type(binding.get("output_version")) is not int):
            raise RuntimeError("Malformed legacy output asset binding")
        if binding["embed_id"] != data.get("embed_id") or binding["output_version"] != data.get("output_version"):
            raise RuntimeError("Legacy output asset binding identity mismatch")
        return binding

    async def register_personal_chat_draft(
        self, *, hashed_user_id: str, chat_id: str, encrypted_chat_key: str, created_at: int, cleanup_attempt_id: str | None = None,
    ) -> dict[str, Any]:
        """Atomically create or confirm an owned immutable-key personal shell."""
        return await self.execute("register_personal_chat_draft", {
            "protocol_version": 1, "hashed_user_id": hashed_user_id, "chat_id": chat_id,
            "encrypted_chat_key": encrypted_chat_key, "created_at": created_at,
            **({"cleanup_attempt_id": cleanup_attempt_id} if cleanup_attempt_id is not None else {}),
        })

    @staticmethod
    def content_commitment(canonical_content: bytes | str) -> str:
        """Bind private canonical output with an existing server-managed HMAC key."""
        token = os.getenv("INTERNAL_API_SHARED_TOKEN")
        if not token:
            raise RuntimeError("INTERNAL_API_SHARED_TOKEN is required for chat recovery commitments")
        if isinstance(canonical_content, str):
            raw = canonical_content.encode("utf-8")
        elif isinstance(canonical_content, bytes):
            raw = canonical_content
        else:
            raise TypeError("Canonical output must be bytes or text")
        return hmac.new(token.encode("utf-8"), b"openmates-recovery-output-v1\0" + raw, hashlib.sha256).hexdigest()

    async def get_producer_output(
        self, data: Mapping[str, Any], *, s3_service: Any | None = None,
    ) -> dict[str, Any]:
        """Return a status-only pre-provider probe or the first sealed receipt."""
        result = await self.execute("get_producer_output", data)
        if "content_commitment" not in data or result.get("status") != "PENDING":
            return result
        if result.get("payload_storage") != "s3":
            return result
        if s3_service is None:
            raise RuntimeError("Regional S3 is required to reuse a sealed output")
        from backend.core.api.app.services.bounded_archive_io import read_verified_bytes

        regions = result.get("payload_verified_regions")
        if isinstance(regions, str):
            regions = json.loads(regions)
        raw = await read_verified_bytes(
            s3_service, result["payload_s3_key"],
            checksum=result["sealed_payload_digest"],
            size_bytes=result["payload_size_bytes"],
            regions=regions, max_bytes=24 * 1024 * 1024,
        )
        result["sealed_payload"] = raw.decode("utf-8")
        result.pop("payload_s3_key", None)
        return result

    async def get_replay_output(
        self, data: Mapping[str, Any], *, s3_service: Any | None = None,
    ) -> dict[str, Any]:
        """Read a same-record main-context output while its preflight still runs."""
        result = await self.execute("get_replay_output", data)
        if result.get("status") != "PENDING" or result.get("payload_storage") != "s3":
            return result
        if s3_service is None:
            raise RuntimeError("Regional S3 is required to reuse a sealed output")
        from backend.core.api.app.services.bounded_archive_io import read_verified_bytes

        regions = result.get("payload_verified_regions")
        if isinstance(regions, str):
            regions = json.loads(regions)
        raw = await read_verified_bytes(
            s3_service, result["payload_s3_key"],
            checksum=result["sealed_payload_digest"],
            size_bytes=result["payload_size_bytes"],
            regions=regions, max_bytes=24 * 1024 * 1024,
        )
        result["sealed_payload"] = raw.decode("utf-8")
        result.pop("payload_s3_key", None)
        return result

    async def get_replay_outputs(self, data: list[Mapping[str, Any]]) -> list[dict[str, Any]]:
        """Probe inline same-record outputs in bounded, ordered transactions."""
        return await self._inline_output_batches("get_replay_outputs", data)

    async def save_sealed_outputs(self, data: list[Mapping[str, Any]]) -> list[dict[str, Any]]:
        """Commit inline envelopes before callers publish any dependent output."""
        return await self._inline_output_batches("create_sealed_outputs", data)

    async def _inline_output_batches(
        self, operation: str, data: list[Mapping[str, Any]],
    ) -> list[dict[str, Any]]:
        if not isinstance(data, list):
            raise TypeError("Output batch must be a list")
        chunks: list[list[dict[str, Any]]] = []
        chunk: list[dict[str, Any]] = []
        ids: set[str] = set()
        identity_fields = (
            "hashed_user_id", "root_chat_id", "target_chat_id", "preflight_id",
            "turn_id", "inference_task_id", "chat_key_version", "producer_intent_id",
            "producer_task_name", "producer_kwargs_binding",
        )
        first: dict[str, Any] | None = None

        def request_size(outputs: list[dict[str, Any]]) -> int:
            # Include the RPC envelope and default JSON whitespace/ASCII escaping,
            # conservatively bounding the actual HTTP client's serialization.
            return len(json.dumps({"operation": operation, "data": {
                "protocol_version": 1, "outputs": outputs,
            }}).encode("utf-8"))

        # Validate the entire request before issuing even its first transaction.
        for entry in data:
            if not isinstance(entry, Mapping):
                raise TypeError("Output batch entries must be mappings")
            body = dict(entry)
            record_id = body.get("record_id")
            if body.get("protocol_version") != 1 or not isinstance(record_id, str) or not record_id:
                raise ValueError("Invalid output batch identity")
            if record_id in ids:
                raise ValueError("Duplicate output batch record")
            ids.add(record_id)
            if first is None:
                first = body
            if any(body.get(field) != first.get(field) for field in identity_fields):
                raise ValueError("Mixed output batch identity")
            if "payload_s3_key" in body:
                raise ValueError("Output batches require inline storage")
            if operation == "create_sealed_outputs":
                payload = body.get("sealed_payload")
                if not isinstance(payload, str) or len(payload.encode("utf-8")) > 256 * 1024:
                    raise ValueError("Output batch requires bounded inline sealed payloads")
            if request_size([body]) > 512 * 1024:
                raise ValueError("Output batch entry exceeds request limit")
            if chunk and (len(chunk) == 32 or request_size([*chunk, body]) > 512 * 1024):
                chunks.append(chunk)
                chunk = []
            chunk.append(body)
        if chunk:
            chunks.append(chunk)

        receipts: list[dict[str, Any]] = []
        for chunk in chunks:
            result = await self.execute(operation, {"protocol_version": 1, "outputs": chunk})
            outputs = result.get("outputs")
            if not isinstance(outputs, list) or len(outputs) != len(chunk):
                raise RuntimeError("Malformed output batch response")
            for body, receipt in zip(chunk, outputs):
                if not isinstance(receipt, dict) or receipt.get("record_id") != body["record_id"]:
                    raise RuntimeError("Malformed output batch response identity")
                state_key = "status" if operation == "get_replay_outputs" else "state"
                allowed = (
                    ("ABSENT", "PREPARING", "PENDING", "ACKNOWLEDGED")
                    if state_key == "status" else ("PENDING", "ACKNOWLEDGED")
                )
                if receipt.get(state_key) not in allowed:
                    raise RuntimeError("Malformed output batch response state")
                if "state" in receipt and receipt["state"] != receipt[state_key]:
                    raise RuntimeError("Malformed output batch response state")
                payload = receipt.get("sealed_payload")
                if operation == "get_replay_outputs" and receipt.get("payload_storage") == "s3":
                    # A probe can discover a large output sealed by an earlier
                    # attempt. Preserve its status without fetching private bytes.
                    key = receipt.get("payload_s3_key")
                    digest = receipt.get("sealed_payload_digest")
                    size = receipt.get("payload_size_bytes")
                    regions = receipt.get("payload_verified_regions")
                    if isinstance(regions, str) and len(regions) <= 4096:
                        try:
                            regions = json.loads(regions)
                        except ValueError:
                            regions = None
                    if (payload is not None
                            or receipt.get("status") == "ABSENT"
                            or (key is not None and (not isinstance(key, str) or not 1 <= len(key) <= 1024))
                            or (receipt.get("status") == "PENDING" and key is None)
                            or not isinstance(digest, str) or len(digest) != 64
                            or any(char not in "0123456789abcdef" for char in digest)
                            or type(size) is not int or not 1 <= size <= 24 * 1024 * 1024
                            or not (
                                (receipt.get("status") == "PREPARING" and regions is None)
                                or (isinstance(regions, list) and 1 <= len(regions) <= 32
                                    and all(isinstance(region, str) and 1 <= len(region) <= 128 for region in regions))
                            )):
                        raise RuntimeError("Malformed output batch S3 metadata")
                else:
                    if (receipt.get("payload_storage") not in (None, "inline")
                            or receipt.get("payload_s3_key") is not None):
                        raise RuntimeError("Output batch response requires inline storage")
                    if payload is not None and (not isinstance(payload, str) or len(payload.encode("utf-8")) > 256 * 1024):
                        raise RuntimeError("Oversize output batch response payload")
                receipts.append(receipt)
        return receipts

    async def save_sealed_output(
        self, data: Mapping[str, Any], *, s3_service: Any | None = None,
    ) -> dict[str, Any]:
        """Verify large ciphertext in regional S3 before publishing its DB locator."""
        body = dict(data)
        payload = body.get("sealed_payload")
        if not isinstance(payload, str):
            raise ValueError("sealed output is missing")
        raw = payload.encode("utf-8")
        if len(raw) <= 256 * 1024:
            # Atomic create validates identity/commitment and reuses the first
            # sealed receipt, so inline persistence needs no additional probe.
            receipt = await self.execute("create_sealed_output", body)
            record_id = receipt.get("record_id")
            if (not isinstance(record_id, str) or not record_id
                    or (body.get("producer_intent_id") is None and record_id != body.get("record_id"))
                    or receipt.get("state") not in ("PENDING", "ACKNOWLEDGED")):
                raise RuntimeError("Malformed inline sealed output receipt")
            return receipt
        if body.get("producer_intent_id") is not None:
            probe = await self.get_producer_output({
                "protocol_version": body["protocol_version"],
                "producer_intent_id": body["producer_intent_id"],
                "task_name": body["producer_task_name"],
                "kwargs_binding": body["producer_kwargs_binding"],
                "ordinal": body["producer_ordinal"],
                "content_commitment": body["content_commitment"],
            }, s3_service=s3_service)
            if probe.get("status") in {"PENDING", "ACKNOWLEDGED"}:
                return probe
            if probe.get("status") != "ABSENT":
                raise RuntimeError("Sealed output upload is already being prepared")
        elif body.get("content_commitment") is not None:
            probe = await self.get_replay_output({
                "protocol_version": body["protocol_version"],
                "record_id": body["record_id"],
                "hashed_user_id": body["hashed_user_id"],
                "preflight_id": body["preflight_id"],
                "root_chat_id": body["root_chat_id"],
                "target_chat_id": body["target_chat_id"],
                "subject_id": body["subject_id"],
                "output_kind": body["output_kind"],
                "output_version": body["output_version"],
                "content_commitment": body["content_commitment"],
            }, s3_service=s3_service)
            if probe.get("status") in {"PENDING", "ACKNOWLEDGED"}:
                return probe
            if probe.get("status") != "ABSENT":
                raise RuntimeError("Sealed output upload is already being prepared")
        if s3_service is None:
            raise RuntimeError("Large sealed output requires regional S3 before dependent work")
        from backend.core.api.app.services.bounded_archive_io import put_verified_bytes

        digest = hashlib.sha256(raw).hexdigest()
        record_id = str(body["record_id"])
        key = f"chat-recovery/v2/{digest[:2]}/{record_id}/{digest}.json"
        body.pop("sealed_payload")
        body.update({
            "payload_s3_key": key,
            "payload_size_bytes": len(raw),
            "sealed_payload_digest": digest,
        })
        prepared = await self.execute("prepare_sealed_output", body)
        if prepared.get("state") in {"PENDING", "ACKNOWLEDGED"}:
            return prepared
        if prepared.get("state") != "PREPARING":
            raise RuntimeError("Large sealed output intent was not durably prepared")
        # The PREPARING row inventories this key even if the process crashes
        # during the bounded regional upload. It is never visible to clients.
        async with asyncio.timeout(60):
            verified = await put_verified_bytes(
                s3_service, key, raw, content_type="application/json",
                metadata={"recovery-record-id": record_id},
            )
        if verified["checksum"] != digest or verified["size_bytes"] != len(raw):
            raise RuntimeError("Large sealed output regional verification mismatch")
        body["payload_verified_regions"] = verified["verified_regions"]
        return await self.execute("create_sealed_output", body)

    async def get_sealed_output(
        self, data: Mapping[str, Any], *, s3_service: Any | None = None,
    ) -> dict[str, Any]:
        """Return only an authorized, bounded, integrity-checked envelope."""
        result = await self.execute("get_pending_output", data)
        if result.get("payload_storage") != "s3":
            return result
        if s3_service is None:
            raise RuntimeError("Regional S3 is required to recover this output")
        from backend.core.api.app.services.bounded_archive_io import read_verified_bytes

        regions = result.get("payload_verified_regions")
        if isinstance(regions, str):
            regions = json.loads(regions)
        raw = await read_verified_bytes(
            s3_service, result["payload_s3_key"],
            checksum=result["sealed_payload_digest"],
            size_bytes=result["payload_size_bytes"],
            regions=regions, max_bytes=24 * 1024 * 1024,
        )
        result["sealed_payload"] = raw.decode("utf-8")
        result.pop("payload_s3_key", None)
        return result

    async def execute(self, operation: str, data: Mapping[str, Any]) -> dict[str, Any]:
        if operation not in RECOVERY_OPERATIONS:
            raise ValueError("Unsupported chat recovery operation")
        if not isinstance(data, Mapping):
            raise TypeError("Chat recovery operation data must be a mapping")
        cleanup_writer = getattr(self._directus, "_chat_cleanup_writer", None)
        draft_writer = getattr(self._directus, "_personal_chat_draft_writer", None)
        if operation in _RECOVERY_STATUS and (status_reader := _recovery_status_reader()) is not None:
            response = await status_reader.post(f"/internal/v1/chat-recovery-status/{operation}", json=dict(data))
        elif operation in _QUEUE_READS and (queue_reader := _queue_reader()) is not None:
            response = await queue_reader.post(f"/internal/v1/chat-queue-reads/{operation}", json=dict(data))
        elif operation in _QUEUE_DISPATCH and (queue_writer := _queue_dispatch_writer()) is not None:
            response = await queue_writer.post(f"/internal/v1/chat-queue-dispatch/{operation}", json=dict(data))
        elif operation in _QUEUE_REVISION and (revision_writer := _queue_revision_writer()) is not None:
            response = await revision_writer.post(f"/internal/v1/chat-queue-revision/{operation}", json=dict(data))
        elif operation in _RECOVERY_JOBS and (jobs_writer := _recovery_jobs_writer()) is not None:
            response = await jobs_writer.post(f"/internal/v1/chat-recovery-jobs/{operation}", json=dict(data))
        elif operation in _METADATA_RECOVERY and (metadata_writer := _metadata_recovery_writer()) is not None:
            response = await metadata_writer.post(f"/internal/v1/chat-metadata-recovery/{operation}", json=dict(data))
        elif operation in _RECOVERY_PRODUCERS and (producers_writer := _recovery_producers_writer()) is not None:
            response = await producers_writer.post(
                f"/internal/v1/chat-recovery-producers/{operation}", json=dict(data),
            )
        elif operation in _RECOVERY_LEGACY and (legacy_writer := _recovery_legacy_writer()) is not None:
            response = await legacy_writer.post(f"/internal/v1/chat-recovery-legacy/{operation}", json=dict(data))
        elif operation in _OUTPUT_READS and (reads_writer := _output_reads_writer()) is not None:
            response = await reads_writer.post(f"/internal/v1/chat-recovery-output-reads/{operation}", json=dict(data))
        elif operation in _OUTPUT_WRITES and (outputs_writer := _output_writes_writer()) is not None:
            response = await outputs_writer.post(f"/internal/v1/chat-recovery-outputs/{operation}", json=dict(data))
        elif operation in _TURN_ADMISSION and (admission_writer := _turn_admission_writer()) is not None:
            response = await admission_writer.post(f"/internal/v1/chat-turn-admission/{operation}", json=dict(data))
        elif operation == "advance_user_message_version" and (version_writer := _message_version_writer()) is not None:
            response = await version_writer.post("/internal/v1/chat-message-version", json=dict(data))
        elif operation == "mark_outbox_dispatched" and (dispatch_writer := _inference_dispatch_writer()) is not None:
            response = await dispatch_writer.post("/internal/v1/inference-dispatch-receipt", json=dict(data))
        elif operation in _INFERENCE_LIFECYCLE and (lifecycle_writer := _inference_lifecycle_writer()) is not None:
            response = await lifecycle_writer.post(
                f"/internal/v1/chat-inference-lifecycle/{operation}", json=dict(data),
            )
        elif operation == "release_inference_outbox" and (release_writer := _outbox_release_writer()) is not None:
            response = await release_writer.post("/internal/v1/inference-outbox-release", json=dict(data))
        elif (
            isinstance(cleanup_writer, (httpx.AsyncClient, LoopBoundClient))
            and operation == "update_call_cleanup_candidate"
        ):
            response = await cleanup_writer.post("/internal/v1/chat-cleanup/update", json=dict(data))
        elif isinstance(draft_writer, (httpx.AsyncClient, LoopBoundClient)) and operation == "register_personal_chat_draft":
            response = await draft_writer.post("/internal/v1/personal-chat-draft/register", json=dict(data))
        else:
            internal_token = os.getenv("INTERNAL_API_SHARED_TOKEN")
            if not internal_token:
                raise RuntimeError("INTERNAL_API_SHARED_TOKEN is required for chat recovery transactions")
            response = await self._directus._make_api_request(
                "POST",
                f"{self._directus.base_url.rstrip('/')}/chat-recovery-transaction",
                headers={"X-Internal-Service-Token": internal_token},
                json={"operation": operation, "data": dict(data)},
            )
        try:
            payload = response.json()
        except (TypeError, ValueError) as exc:
            raise RuntimeError("Chat recovery service returned malformed JSON") from exc

        if response.status_code != 200:
            error = payload.get("error") if isinstance(payload, dict) else None
            code = error.get("code") if isinstance(error, dict) else None
            safe_code = code if isinstance(code, str) and code else "transaction_failed"
            logger.warning(
                "Chat recovery transaction rejected: operation=%s code=%s status=%s",
                operation,
                safe_code,
                response.status_code,
            )
            raise ChatRecoveryProtocolError(response.status_code, safe_code)

        result = payload.get("data") if isinstance(payload, dict) else None
        if not isinstance(result, dict):
            raise RuntimeError("Chat recovery service returned malformed success data")
        return result


async def assert_no_pending_team_account_recovery(
    *, directus_service: Any, user_id_hash: str,
) -> dict[str, Any]:
    """Atomically reject sole-copy Team recovery and fence an explicit account deletion.

    The idempotent account invalidation prevents later preflight or sealed-output
    publication. It must run before deleting authentication material, including
    when an account deletion task is invoked without the HTTP endpoint.
    """
    return await ChatRecoveryService(directus_service).execute("invalidate_deletion", {
        "protocol_version": 1, "hashed_user_id": user_id_hash, "scope": "account",
    })
