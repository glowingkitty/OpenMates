"""Transfer a single authorized Project upload to the sandbox as ciphertext."""

import re
from typing import Any

from fastapi import HTTPException

from backend.core.api.app.services.s3 import S3UploadService
from backend.core.api.app.services.s3.config import get_bucket_name
from backend.shared.providers.e2b_project_sandbox import ProjectSandboxError

_EMBED_ID = re.compile(r"[A-Za-z0-9._:-]{1,128}")
_OBJECT_KEY = re.compile(r"[A-Za-z0-9_.\-/]{1,1024}")


async def load_project_media(
    *, client: Any, user_id: str, project_id: str, team_id: str | None,
    directus: Any, secrets_manager: Any, path: str | None = None, requested_embed_id: str | None = None,
    head_loader: Any = None, storage: Any = None,
    allowed_types: frozenset[str] | None = None,
) -> dict:
    """Resolve the path in the sandbox, then presign the recorded encrypted storage object."""
    arguments = {"path": path} if path is not None else {"embed_id": requested_embed_id}
    plan = await client.call("/v1/media-plan", arguments)
    if allowed_types is not None and plan.get("type") not in allowed_types:
        raise ProjectSandboxError("unsupported_media_type")
    embed_id = plan.get("embed_id")
    if not isinstance(embed_id, str) or not _EMBED_ID.fullmatch(embed_id):
        raise ProjectSandboxError("invalid_media_plan")
    if head_loader is None:
        from backend.core.api.app.routes.embeds_api import build_project_embed_head
        head_loader = build_project_embed_head
    try:
        head = await head_loader(directus_service=directus, user_id=user_id, project_id=project_id,
                                 team_id=team_id, embed_id=embed_id)
    except HTTPException as exc:
        raise ProjectSandboxError("media_access_denied") from exc
    revision = (head.get("embed") or {}).get("version_number") or 1
    if revision != plan.get("revision"):
        raise ProjectSandboxError("media_head_changed")
    if requested_embed_id is not None and requested_embed_id != embed_id:
        raise ProjectSandboxError("media_head_changed")
    request = {**arguments, "embed_id": embed_id, "revision": revision}
    if plan.get("loaded") is not True:
        rows = await directus.get_items(
            "upload_files", params={"filter": {"embed_id": {"_eq": embed_id}},
                                    "fields": "embed_id,files_metadata", "limit": 1},
            no_cache=True,
        )
        if (not isinstance(rows, list) or len(rows) != 1 or not isinstance(rows[0], dict)
                or rows[0].get("embed_id") != embed_id):
            raise ProjectSandboxError("media_object_missing")
        files = rows[0].get("files_metadata")
        original = files.get("original") if isinstance(files, dict) else None
        object_key = original.get("s3_key") if isinstance(original, dict) else None
        if (not isinstance(object_key, str) or not _OBJECT_KEY.fullmatch(object_key)
                or any(part in {"", ".", ".."} for part in object_key.split("/"))):
            raise ProjectSandboxError("media_object_missing")
        if storage is None:
            storage = S3UploadService(secrets_manager, directus_service=directus)
            await storage.initialize(configure_buckets=False)
        bucket = get_bucket_name("chatfiles", storage.environment)
        region = original.get("active_region")
        request["encrypted_url"] = storage.generate_presigned_url(
            bucket, object_key, expiration=90,
            region=region if isinstance(region, str) and region in storage.region_clients else None,
        )
    loaded = await client.call("/v1/load-media", request, timeout=60)
    if allowed_types is not None:
        return {**loaded, "embed_id": embed_id, "revision": revision}
    return loaded
