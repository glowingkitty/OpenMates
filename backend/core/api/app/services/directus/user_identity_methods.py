"""Existence checks for callers that require a confirmed durable account."""

from typing import TYPE_CHECKING

import httpx

from backend.core.api.app.services.data_layer_client import create_client

if TYPE_CHECKING:
    from backend.core.api.app.services.directus.directus import DirectusService


def create_user_existence_reader() -> httpx.AsyncClient | None:
    """Provision the independently scoped user-existence credential."""
    return create_client("OPENMATES_USER_EXISTENCE_BACKEND", "OPENMATES_DATA_USER_EXISTENCE_TOKEN")


class UserIdentityMethods:
    """Check account existence without loading account attributes."""

    def __init__(
        self, directus: "DirectusService", reader: httpx.AsyncClient | None = None,
    ) -> None:
        self._directus = directus
        self._reader = reader

    async def exists(self, canonical_user_id: str) -> bool:
        """Return confirmed existence or absence, and raise if the result is uncertain."""
        if self._reader is not None:
            response = await self._reader.post("/internal/v1/users/exists", json={"id": canonical_user_id})
            response.raise_for_status()
            presence = response.json()
            if not isinstance(presence, dict) or type(presence.get("exists")) is not bool:
                raise ValueError("Invalid user-existence response")
            return presence["exists"]

        # Directus uses 403 for a missing user detail. A successful empty list
        # distinguishes confirmed absence from authorization or transport failure.
        rows = await self._directus.get_items(
            "users",
            params={"filter[id][_eq]": canonical_user_id, "fields": "id", "limit": 1},
            admin_required=True, no_cache=True, raise_on_error=True,
        )
        if not isinstance(rows, list) or len(rows) > 1 or any(
            not isinstance(row, dict) or row.get("id") != canonical_user_id for row in rows
        ):
            raise RuntimeError("Invalid user-existence response")
        return bool(rows)
