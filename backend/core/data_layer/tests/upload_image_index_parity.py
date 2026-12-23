"""Verify that the owner-scoped file classification uses the same durable rows."""

import os

import httpx

from backend.core.api.app.services.directus.upload_image_index_methods import (
    UploadImageIndexMethods,
    create_upload_image_index_reader,
)

COLLECTION = "upload_files"
PATH = "/internal/v1/upload-image-index/classify"
OWNER = "fixture-upload-owner"
IMAGE = "fixture-upload-image"


class DirectusUploadIndex:
    """Issue the old lookup against the disposable Directus collection."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def get_items(self, name: str, *, params: dict, admin_required: bool,
                        no_cache: bool, raise_on_error: bool) -> list:
        assert name == COLLECTION and admin_required and no_cache and raise_on_error
        response = await self.client.get(f"/items/{name}", params=params)
        response.raise_for_status()
        return response.json()["data"]


async def verify_upload_image_index(directus: httpx.AsyncClient, public_reader: httpx.AsyncClient) -> None:
    """Compare image, document, untyped and missing files across owners."""
    assets = [(IMAGE, "image/png"), ("fixture-upload-document", "application/pdf"),
              ("fixture-upload-untyped", None), ("fixture-upload-mixed-case", "Image/png")]
    response = await directus.post(f"/items/{COLLECTION}", json=[
        {"user_id": OWNER, "embed_id": embed_id, "content_type": content_type}
        for embed_id, content_type in assets
    ])
    response.raise_for_status()
    created = [row["id"] for row in response.json()["data"]]
    try:
        old = UploadImageIndexMethods(DirectusUploadIndex(directus))
        os.environ["OPENMATES_UPLOAD_IMAGE_INDEX_BACKEND"] = "rust"
        reader = create_upload_image_index_reader()
        assert reader is not None
        async with reader:
            new = UploadImageIndexMethods(None, reader)
            for embed_id, content_type in assets + [("fixture-upload-missing", None)]:
                expected = bool(content_type and content_type.startswith("image/"))
                assert await old.is_owned_image(embed_id=embed_id, user_id=OWNER) is expected
                assert await new.is_owned_image(embed_id=embed_id, user_id=OWNER) is expected
            assert await old.is_owned_image(embed_id=IMAGE, user_id="fixture-upload-outsider") is False
            assert await new.is_owned_image(embed_id=IMAGE, user_id="fixture-upload-outsider") is False
            lookup = {"user_id": OWNER, "embed_id": IMAGE}
            assert (await reader.post(PATH, json=lookup)).json() == {"is_image": True}
            assert (await public_reader.post(PATH, json=lookup)).status_code == 401
    finally:
        # These rows carry no files_metadata. Storage expiry treats such a row anywhere in the
        # database as an unknown object reference and refuses, so later parity tests need them gone.
        (await directus.request("DELETE", f"/items/{COLLECTION}", json=created)).raise_for_status()
