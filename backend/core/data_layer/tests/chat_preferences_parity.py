"""Compare scoped encrypted preference reads against the real Directus fixture."""

import base64
import json
import os

import httpx

from backend.core.api.app.services.directus.chat_model_preference_methods import (
    COLLECTION_NAME,
    ChatModelPreferenceMethods,
    create_chat_preference_reader,
    hash_user_id,
)

PATH = "/internal/v1/chat-model-preferences/get"
CHAT = "fixture-model-preference-chat"
OWNER = "fixture-preference-owner"
MEMBER = "fixture-preference-member"


class DirectusPreferences:
    """Issue the existing scoped operation over the disposable Directus service."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def get_items(self, name: str, *, params: dict, admin_required: bool,
                        no_cache: bool, raise_on_error: bool) -> list:
        assert name == COLLECTION_NAME and admin_required and no_cache and raise_on_error
        response = await self.client.get(
            f"/items/{name}", params={**params, "filter": json.dumps(params["filter"])}
        )
        response.raise_for_status()
        return response.json()["data"]


async def verify_chat_preferences(directus: httpx.AsyncClient, public_reader: httpx.AsyncClient) -> None:
    """Check ciphertext, independent owners and denied reads on the same table."""
    fixtures = [
        {
            "id": f"bbbbbbbb-7777-4000-8000-{index:012d}",
            "hashed_user_id": hash_user_id(owner),
            "chat_id": CHAT,
            "encrypted_selected_ai_model": base64.b64encode(bytes([index]) * 32).decode(),
            "preference_v": index,
            "updated_at": 1767398400 + index,
        }
        for index, owner in ((1, OWNER), (2, MEMBER))
    ]
    response = await directus.post(f"/items/{COLLECTION_NAME}", json=fixtures)
    response.raise_for_status()
    old = ChatModelPreferenceMethods(DirectusPreferences(directus))
    os.environ["OPENMATES_CHAT_PREFERENCES_READ_BACKEND"] = "rust"
    reader = create_chat_preference_reader()
    assert reader is not None
    async with reader:
        new = ChatModelPreferenceMethods(None, reader)
        assert await old.get_preference(OWNER, CHAT) == await new.get_preference(OWNER, CHAT) == fixtures[0]
        assert await old.get_preference(MEMBER, CHAT) == await new.get_preference(MEMBER, CHAT) == fixtures[1]
        assert await old.get_preference("fixture-preference-outsider", CHAT) is None
        assert await new.get_preference("fixture-preference-outsider", CHAT) is None
        assert await old.get_preference(OWNER, "another-chat") is None
        assert await new.get_preference(OWNER, "another-chat") is None
        payload = {"owner_hash": hash_user_id(OWNER), "chat_id": CHAT}
        assert (await public_reader.post(PATH, json=payload)).status_code == 401
        assert (await reader.post(PATH, json={**payload, "owner_hash": OWNER})).status_code == 422
