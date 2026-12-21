"""Turn-owned reads that may overlap setup after durable inference claim."""

from __future__ import annotations

import asyncio
import logging
import time
from typing import TYPE_CHECKING

from backend.core.api.app.services.translations import TranslationService

if TYPE_CHECKING:
    from backend.apps.ai.skills.ask_skill import AskSkillRequest
    from backend.core.api.app.services.cache import CacheService
    from backend.core.api.app.services.directus.directus import DirectusService
    from backend.core.api.app.utils.encryption import EncryptionService

logger = logging.getLogger(__name__)

PERSONAL_CREDIT_READ_MAX_AGE_SECONDS = 1.0


def start_claimed_turn_reads(
    request: AskSkillRequest,
    task_id: str,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService | None,
    *,
    owned_tasks: list[asyncio.Task] | None,
    warm_project: bool,
) -> asyncio.Task | None:
    """Load the client routing frame and personal wallet while worker setup runs."""
    if owned_tasks is None or not getattr(request, "client_context_pending", False):
        return None
    if (
        request.recovery_task_id == task_id
        and not warm_project
        and not any((request.team_id, request.is_incognito, request.is_anonymous,
                     request.is_external, request.voice_mode, request.user_task_id))
    ):
        credit_read = start_personal_credit_read(request, cache_service, directus_service, encryption_service)
        if credit_read is not None:
            owned_tasks.append(credit_read)
    if encryption_service is None:
        return None
    from backend.core.api.app.services.client_context_continuation import await_client_context_phase

    routing = asyncio.create_task(await_client_context_phase(
        cache_service=cache_service, request=request, phase="routing", encryption_service=encryption_service,
    ))
    owned_tasks.append(routing)
    return routing


def start_personal_credit_read(
    request_data: AskSkillRequest,
    cache_service: CacheService,
    directus_service: DirectusService,
    encryption_service: EncryptionService | None,
) -> asyncio.Task | None:
    """Start the admitted turn's read alongside setup. Payment still starts at the gate."""
    from backend.core.api.app.utils.server_mode import is_payment_enabled

    if not request_data.user_id or not request_data.user_id_hash:
        return None
    payment_enabled = is_payment_enabled()
    if payment_enabled:
        from backend.core.api.app.services.billing_service import BillingService

        billing = BillingService(cache_service, directus_service, encryption_service)
        read = billing.get_authoritative_personal_balance(
            user_id=request_data.user_id, user_id_hash=request_data.user_id_hash,
        )
    else:
        read = cache_service.get_user_by_id(request_data.user_id)
    task = asyncio.create_task(read)
    object.__setattr__(request_data, "_personal_credit_read", (task, payment_enabled, time.monotonic()))
    return task


def take_personal_credit_read(request_data: AskSkillRequest, payment_enabled: bool) -> asyncio.Task | None:
    """Consume a matching, fresh read once at the normal credit gate."""
    prefetched = getattr(request_data, "_personal_credit_read", None)
    if prefetched is not None:
        object.__setattr__(request_data, "_personal_credit_read", None)
        task, was_payment_enabled, started = prefetched
        if payment_enabled == was_payment_enabled and time.monotonic() - started <= PERSONAL_CREDIT_READ_MAX_AGE_SECONDS:
            return task
        task.cancel()

    return None


def insufficient_credits_error_message() -> str:
    """
    Get the insufficient credits error message from translations.
    Uses TranslationService which loads translations from cache (pre-loaded on server startup).
    Falls back to English hardcoded message if translation service fails.

    Translation structure: settings -> billing -> insufficient_credits_error -> { text: "..." }

    Returns:
        Translated error message string
    """
    try:
        # TranslationService uses class-level cache, so it's safe to create a new instance
        # Translations are pre-loaded on server startup into shared cache
        translation_service = TranslationService()
        translations = translation_service.get_translations(lang="en")

        # Navigate to settings.billing.insufficient_credits_error.text
        # Translation structure: settings -> billing -> insufficient_credits_error -> { text: "..." }
        if translations and "settings" in translations:
            settings = translations["settings"]
            if settings and isinstance(settings, dict) and "billing" in settings:
                billing = settings["billing"]
                if billing and isinstance(billing, dict) and "insufficient_credits_error" in billing:
                    error_msg = billing["insufficient_credits_error"]
                    # Translation is stored as a dict with "text" key per _convert_yaml_to_json_structure
                    if isinstance(error_msg, dict) and "text" in error_msg:
                        return error_msg["text"]
                    elif isinstance(error_msg, str):
                        # Fallback in case structure is different
                        return error_msg
    except Exception as e:
        logger.warning(f"Failed to load insufficient_credits_error translation: {e}. Using fallback message.")

    # Fallback to English message if translation lookup fails
    return "You don't have enough credits to complete this request. Please buy more credits or activate auto top-up with a valid payment method."
