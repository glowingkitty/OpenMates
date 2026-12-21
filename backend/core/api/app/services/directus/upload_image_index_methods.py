"""Classify owner-scoped file records for image Enhance without loading file keys."""

from typing import TYPE_CHECKING

import httpx

from backend.core.api.app.services.data_layer_client import create_client

if TYPE_CHECKING:
    from backend.core.api.app.services.directus.directus import DirectusService


def create_upload_image_index_reader() -> httpx.AsyncClient | None:
    """Provision the independently scoped file type lookup credential."""
    return create_client("OPENMATES_UPLOAD_IMAGE_INDEX_BACKEND", "OPENMATES_DATA_UPLOAD_IMAGE_INDEX_TOKEN")


class UploadImageIndexMethods:
    """Use the selected backend to check the authenticated user's file index."""

    def __init__(self, service: "DirectusService", reader: httpx.AsyncClient | None = None) -> None:
        self._service = service
        self._reader = reader

    async def is_owned_image(self, *, embed_id: str, user_id: str) -> bool:
        """Return whether exactly one matching row has an image MIME type."""
        if self._reader is not None:
            response = await self._reader.post(
                "/internal/v1/upload-image-index/classify",
                json={"embed_id": embed_id, "user_id": user_id},
            )
            response.raise_for_status()
            classification = response.json()
            if not isinstance(classification, dict) or type(classification.get("is_image")) is not bool:
                raise ValueError("Invalid upload image classification response")
            return classification["is_image"]

        rows = await self._service.get_items("upload_files", params={
            "filter[embed_id][_eq]": embed_id, "filter[user_id][_eq]": user_id,
            "fields": "id,content_type", "limit": 2,
        }, admin_required=True, no_cache=True, raise_on_error=True)
        if not isinstance(rows, list) or len(rows) != 1:
            return False
        return str(rows[0].get("content_type") or "").startswith("image/")
