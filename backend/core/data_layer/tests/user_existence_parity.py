"""Verify that account-existence reads distinguish absence from failure."""

import os

import httpx

from backend.core.api.app.services.directus.user_identity_methods import (
    UserIdentityMethods,
    create_user_existence_reader,
)

PATH = "/internal/v1/users/exists"
ABSENT = "00000000-0000-4000-8000-000000000000"


class DirectusIdentity:
    """Keep the original privileged lookup against the disposable fixture."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def get_items(self, name: str, *, params: dict, admin_required: bool,
                        no_cache: bool, raise_on_error: bool) -> list:
        assert name == "users" and admin_required and no_cache and raise_on_error
        response = await self.client.get("/users", params=params)
        response.raise_for_status()
        return response.json()["data"]


async def verify_user_existence(directus: httpx.AsyncClient, public_reader: httpx.AsyncClient) -> None:
    """Compare the real account row, missing account, invalid input and denied access."""
    os.environ["OPENMATES_USER_EXISTENCE_BACKEND"] = "rust"
    reader = create_user_existence_reader()
    assert reader is not None
    old = UserIdentityMethods(DirectusIdentity(directus))
    response = await directus.get("/users/me", params={"fields": "id"})
    response.raise_for_status()
    existing = response.json()["data"]["id"]

    async with reader:
        new = UserIdentityMethods(None, reader)
        assert await old.exists(existing) is await new.exists(existing) is True
        assert await old.exists(ABSENT) is await new.exists(ABSENT) is False
        assert (await reader.post(PATH, json={"id": existing})).json() == {"exists": True}
        assert (await reader.post(PATH, json={"id": "invalid"})).status_code == 422
        assert (await public_reader.post(PATH, json={"id": existing})).status_code == 401
        wrong_scope = UserIdentityMethods(None, public_reader)
        try:
            await wrong_scope.exists(existing)
        except httpx.HTTPStatusError as failure:
            assert failure.response.status_code == 401
        else:
            raise AssertionError("A denied existence read must raise before orphan retirement")
