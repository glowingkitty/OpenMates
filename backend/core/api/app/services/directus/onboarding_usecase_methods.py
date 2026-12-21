"""Switchable storage for the existing anonymous onboarding feedback skill."""

import logging
from typing import TYPE_CHECKING

import httpx

from backend.core.api.app.services.data_layer_client import create_client

if TYPE_CHECKING:
    from backend.core.api.app.services.directus.directus import DirectusService

logger = logging.getLogger(__name__)


def create_onboarding_usecase_writer() -> httpx.AsyncClient | None:
    """Provision the insert-only credential when the Rust path is selected."""
    return create_client("OPENMATES_ONBOARDING_WRITE_BACKEND", "OPENMATES_DATA_ONBOARDING_WRITE_TOKEN")


class OnboardingUsecaseMethods:
    """Persist only the summary, language and submission time."""

    def __init__(
        self, directus: "DirectusService", writer: httpx.AsyncClient | None = None,
    ) -> None:
        self._directus = directus
        self._writer = writer

    async def record(self, summary: str, language: str, timestamp: int) -> bool:
        """Return whether the anonymous submission was committed."""
        payload = {"summary": summary, "language": language, "timestamp": timestamp}
        if self._writer is None:
            success, _ = await self._directus.create_item("onboarding_usecases", payload)
            return success
        try:
            response = await self._writer.post("/internal/v1/onboarding-usecases", json=payload)
            response.raise_for_status()
            result = response.json()
        except (httpx.HTTPError, ValueError) as error:
            logger.warning("Rust onboarding feedback write failed: %s", type(error).__name__)
            return False
        inserted = result.get("inserted") if isinstance(result, dict) else None
        return type(inserted) is int and inserted == 1
