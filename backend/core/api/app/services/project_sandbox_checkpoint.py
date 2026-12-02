"""Store a sandbox's opaque working checkpoint and reconcile authorized revision metadata."""

from __future__ import annotations

import hashlib
import json
import logging
import re
from typing import Any

from fastapi import HTTPException

from backend.core.api.app.services.s3.config import get_bucket_name

_CHECKPOINT_BUCKET = "workspace_history_archives"
_CHECKPOINT_PREFIX = "project-sandbox/checkpoints/"
_POINTER_PREFIX = "project_sandbox_checkpoint:"
_POINTER_TTL_SECONDS = 1095 * 24 * 60 * 60
_MAX_CHECKPOINT_BYTES = 56 * 1024 * 1024
_MAX_OBJECT_BYTES = _MAX_CHECKPOINT_BYTES + len(b'{"ciphertext":""}')
_EMBED_ID = re.compile(r"[A-Za-z0-9._:-]{1,128}")
_CIPHERTEXT = re.compile(r"[A-Za-z0-9+/]+={0,2}")
_HEAD_BATCH_SIZE = 50
_DIGEST = re.compile(r"[a-f0-9]{64}")
logger = logging.getLogger(__name__)


def checkpoint_scope(user_id: str, chat_id: str, project_id: str) -> str:
    """Derive the opaque namespace for one authorized chat workspace."""
    scope = "\0".join((user_id, chat_id, project_id)).encode()
    return hashlib.sha256(scope).hexdigest()


def _object_key(scope: str, digest: str) -> str:
    return f"{_CHECKPOINT_PREFIX}{scope}/{digest}.json"


async def checkpoint_pointer(cache: Any, scope: str) -> str | None:
    digest = await cache.get(_POINTER_PREFIX + scope)
    return digest if isinstance(digest, str) and _DIGEST.fullmatch(digest) else None


class ProjectSandboxCheckpointStore:
    """S3 stores the daemon's authenticated ciphertext without opening the bundle."""

    def __init__(self, storage: Any, cache: Any) -> None:
        self.storage = storage
        self.cache = cache

    async def put(self, scope: str, ciphertext: str) -> None:
        self._validate(ciphertext)
        body = json.dumps({"ciphertext": ciphertext}, separators=(",", ":")).encode("ascii")
        digest = hashlib.sha256(body).hexdigest()
        pointer = _POINTER_PREFIX + scope
        previous = await self.cache.get(pointer)
        if previous == digest:
            return
        object_key = _object_key(scope, digest)
        await self.storage.upload_file(
            bucket_key=_CHECKPOINT_BUCKET, file_key=object_key, content=body,
            content_type="application/json",
        )
        if not await self.cache.set(pointer, digest, ttl=_POINTER_TTL_SECONDS):
            raise HTTPException(503, "PROJECT_CHECKPOINT_POINTER_UNAVAILABLE")
        if isinstance(previous, str) and _DIGEST.fullmatch(previous):
            try:
                await self.storage.delete_file(_CHECKPOINT_BUCKET, _object_key(scope, previous))
            except HTTPException as exc:
                logger.warning("Could not remove superseded Project checkpoint (status %s)", exc.status_code)

    async def get(self, scope: str) -> str | None:
        digest = await checkpoint_pointer(self.cache, scope)
        if digest is None:
            return None
        bucket_name = get_bucket_name(_CHECKPOINT_BUCKET, self.storage.environment)
        data = await self.storage.get_file(
            bucket_name=bucket_name, object_key=_object_key(scope, digest), max_bytes=_MAX_OBJECT_BYTES,
        )
        if data is None:
            return None
        try:
            bundle = json.loads(data)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise HTTPException(502, "PROJECT_CHECKPOINT_INVALID") from exc
        if not isinstance(bundle, dict) or set(bundle) != {"ciphertext"}:
            raise HTTPException(502, "PROJECT_CHECKPOINT_INVALID")
        self._validate(bundle["ciphertext"])
        return bundle["ciphertext"]

    @staticmethod
    def _validate(ciphertext: Any) -> None:
        if (not isinstance(ciphertext, str) or not 40 <= len(ciphertext) <= _MAX_CHECKPOINT_BYTES
                or len(ciphertext) % 4 or not _CIPHERTEXT.fullmatch(ciphertext)):
            raise HTTPException(502, "PROJECT_CHECKPOINT_INVALID")


async def current_checkpoint_versions(
    directus: Any, items: list[dict[str, Any]], embed_ids: list[str],
) -> dict[str, int]:
    """Get only revision numbers of embeds linked in the authorized manifest."""
    authorized = {
        row.get("target_id_hash") for row in items
        if row.get("item_type") in {"embed", "upload"} and not row.get("deleted_target_state")
    }
    if any(not isinstance(embed_id, str) or not _EMBED_ID.fullmatch(embed_id)
           or hashlib.sha256(embed_id.encode()).hexdigest() not in authorized for embed_id in embed_ids):
        raise HTTPException(403, "PROJECT_CHECKPOINT_SCOPE_MISMATCH")
    versions: dict[str, int] = {}
    for start in range(0, len(embed_ids), _HEAD_BATCH_SIZE):
        batch = embed_ids[start:start + _HEAD_BATCH_SIZE]
        rows = await directus.get_items(
            "embeds",
            params={
                "filter[embed_id][_in]": ",".join(batch),
                "fields": "embed_id,version_number,encryption_mode",
                "limit": len(batch),
            },
            no_cache=True,
            admin_required=True,
        )
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise HTTPException(502, "PROJECT_CHECKPOINT_HEADS_UNAVAILABLE")
        batch_ids = set(batch)
        for row in rows:
            embed_id, version = row.get("embed_id"), row.get("version_number")
            if (embed_id in batch_ids and type(version) is int and version > 0
                    and row.get("encryption_mode") == "client"):
                versions[embed_id] = version
    if len(versions) != len(embed_ids):
        raise HTTPException(409, "PROJECT_CHECKPOINT_HEADS_CHANGED")
    return versions
