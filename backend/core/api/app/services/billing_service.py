import hashlib
import json
import logging
import asyncio
import random
import time
import uuid
from typing import Dict, Any, Optional

from fastapi import HTTPException

from backend.core.api.app.services.cache import CacheService
from backend.core.api.app.services.directus import DirectusService
from backend.core.api.app.utils.encryption import EncryptionService
from backend.core.api.app.services.server_stats_service import ServerStatsService
from backend.core.api.app.services.stats_account_label import is_test_account_user
from backend.core.api.app.services.sub_chat_orchestration_service import (
    SubChatOrchestrationProtocolError,
    SubChatOrchestrationService,
)
from backend.core.api.app.services.billing_settlement_service import BillingSettlementLock
from backend.core.api.app.services.llm_usage_receipt import settle_public_llm_usage_receipt
from backend.core.api.app.services.team_billing_service import frozen_summary_billing_intent
from backend.core.api.app.routes.connection_manager import manager as websocket_manager
from backend.shared.python_utils.e2e_user_detection import is_non_production_e2e_user_profile

logger = logging.getLogger(__name__)
MAX_BALANCE_CAS_RETRIES = 3
PERSONAL_CREDIT_OVERDRAFT_LIMIT = -500
BALANCE_CAS_RETRY_BASE_SECONDS = 0.05
EXPLICIT_USAGE_SOURCES = frozenset({"benchmark", "workflow", "workflow_test"})
WORKFLOW_USAGE_SOURCES = frozenset({"workflow", "workflow_test"})
DEFAULT_USAGE_TYPE = "skill_execution"
EXPLICIT_USAGE_TYPES = frozenset(
    {"realtime_transcription", "realtime_transcription_interrupted"}
)


def _resolve_usage_source(
    usage_details: Optional[Dict[str, Any]],
    *,
    api_key_hash: Optional[str],
    chat_id: Optional[str],
) -> str:
    explicit_source = usage_details.get("source") if usage_details else None
    if explicit_source in EXPLICIT_USAGE_SOURCES:
        return str(explicit_source)
    if api_key_hash:
        return "api_key"
    return "chat" if chat_id else "direct"


def _resolve_usage_type(usage_details: Optional[Dict[str, Any]]) -> str:
    explicit_type = usage_details.get("usage_type") if usage_details else None
    if explicit_type in EXPLICIT_USAGE_TYPES:
        return str(explicit_type)
    return DEFAULT_USAGE_TYPE


def _usage_details_for_actual_charge(
    usage_details: Optional[Dict[str, Any]], charged_credits: int
) -> Optional[Dict[str, Any]]:
    """Freeze the receipt against the actual debit without mutating caller state.

    A balance clamp changes only the charged amount and its reconciliation term;
    token counts, rates and raw credits remain the immutable pricing snapshot.
    """
    if not usage_details or not isinstance(usage_details.get("llm_usage_breakdown"), dict):
        return usage_details
    details = dict(usage_details)
    details["llm_usage_breakdown"] = settle_public_llm_usage_receipt(
        details["llm_usage_breakdown"], charged_credits
    )
    return details


class BillingService:
    def __init__(
        self,
        cache_service: CacheService,
        directus_service: DirectusService,
        encryption_service: EncryptionService,
        server_stats_service: Optional[ServerStatsService] = None,
    ):
        self.cache_service = cache_service
        self.directus_service = directus_service
        self.encryption_service = encryption_service
        self.server_stats_service = server_stats_service
        self.websocket_manager = websocket_manager
        self.settlement_lock = BillingSettlementLock(cache_service)
        # Strong references to in-flight auto top-up tasks.
        # asyncio discards unreferenced tasks before completion — keeping a set
        # prevents GC mid-payment and ensures exception callbacks fire.
        # Tasks remove themselves via add_done_callback.
        self._pending_topup_tasks: set[asyncio.Task] = set()

    async def get_authoritative_personal_balance(self, *, user_id: str, user_id_hash: str) -> int:
        """Read the current personal wallet for admission without placing a hold.

        Cached plaintext alone cannot prove the durable encrypted balance. Read
        and decrypt the current Directus ciphertext under the settlement lock so
        a missing or stale cache entry cannot admit an unfunded request.
        """
        if not user_id or hashlib.sha256(user_id.encode("utf-8")).hexdigest() != user_id_hash:
            raise ValueError("Billing admission identity is invalid")
        lock_started = time.monotonic()
        async with self.settlement_lock.hold(user_id_hash) as lease:
            lock_wait_ms = (time.monotonic() - lock_started) * 1000
            read_started = time.monotonic()
            rows = await self.directus_service.get_items(
                "directus_users",
                params={"filter[id][_eq]": user_id,
                        "fields": "id,vault_key_id,encrypted_credit_balance", "limit": 1},
                no_cache=True,
                admin_required=True,
            )
            read_ms = (time.monotonic() - read_started) * 1000
            if not isinstance(rows, list) or len(rows) != 1 or rows[0].get("id") != user_id:
                raise ValueError("Billing admission profile is unavailable")
            row = rows[0]
            vault_key_id = row.get("vault_key_id")
            encrypted_balance = row.get("encrypted_credit_balance")
            if (not isinstance(vault_key_id, str) or not vault_key_id
                    or not isinstance(encrypted_balance, str) or not encrypted_balance):
                raise ValueError("Billing admission profile is incomplete")
            decrypt_started = time.monotonic()
            decrypted = await self.encryption_service.decrypt_with_user_key(
                encrypted_balance, vault_key_id
            )
            logger.info("Billing admission timing lock_wait_ms=%.1f read_ms=%.1f decrypt_ms=%.1f",
                        lock_wait_ms, read_ms, (time.monotonic() - decrypt_started) * 1000)
            try:
                if decrypted is None or isinstance(decrypted, bool):
                    raise ValueError
                balance = int(decrypted)
            except (TypeError, ValueError) as exc:
                raise ValueError("Billing admission balance is invalid") from exc
            if lease.acquired and not lease.lock_lost:
                try:
                    projection = await self.cache_service.get_billing_projection(user_id)
                    if (projection is None or projection["credits"] != balance
                            or projection["encrypted_balance"] != encrypted_balance
                            or projection["vault_key_id"] != vault_key_id):
                        await self.cache_service.set_billing_projection(
                            user_id, credits=balance, encrypted_balance=encrypted_balance,
                            vault_key_id=vault_key_id,
                        )
                except Exception:
                    # The durable wallet was verified; a cache repair failure
                    # must not turn an otherwise valid admission into an error.
                    logger.warning("Personal admission projection refresh unavailable")
            return balance

    async def reserve_user_credits(
        self, *, user_id: str, user_id_hash: str, charge_id: str,
        quoted_credits: int, app_id: str, skill_id: str,
    ) -> Dict[str, Any]:
        """Durably hold an authenticated quote against the encrypted wallet authority."""
        from backend.core.api.app.utils.server_mode import is_payment_enabled

        if not is_payment_enabled():
            return {"state": "skipped", "charge_id": charge_id, "quoted_credits": 0,
                    "idempotent": True, "created": False}
        if not isinstance(quoted_credits, int) or quoted_credits <= 0:
            raise ValueError("quoted_credits must be positive")
        async with self.settlement_lock.hold(user_id_hash):
            for attempt in range(MAX_BALANCE_CAS_RETRIES + 1):
                projection = None if attempt else await self.cache_service.get_billing_projection(user_id)
                if projection:
                    balance = projection["credits"]
                    encrypted_balance = projection["encrypted_balance"]
                else:
                    rows = await self.directus_service.get_items(
                        "directus_users",
                        params={"filter[id][_eq]": user_id,
                                "fields": "id,vault_key_id,encrypted_credit_balance", "limit": 1},
                        no_cache=True,
                        admin_required=True,
                    )
                    if not isinstance(rows, list) or not rows:
                        raise HTTPException(status_code=404, detail="Billing profile not found.")
                    row = rows[0]
                    vault_key_id = row.get("vault_key_id")
                    encrypted_balance = row.get("encrypted_credit_balance")
                    if not vault_key_id or not encrypted_balance:
                        raise HTTPException(status_code=409, detail="Billing profile is incomplete.")
                    decrypted = await self.encryption_service.decrypt_with_user_key(
                        encrypted_balance, vault_key_id
                    )
                    if decrypted is None:
                        raise HTTPException(status_code=500, detail="Billing balance could not be decrypted.")
                    try:
                        balance = int(decrypted)
                    except (TypeError, ValueError) as exc:
                        raise HTTPException(status_code=500, detail="Billing balance is invalid.") from exc
                    await self.cache_service.set_billing_projection(
                        user_id, credits=balance, encrypted_balance=encrypted_balance,
                        vault_key_id=vault_key_id,
                    )
                try:
                    return await SubChatOrchestrationService(self.directus_service).execute(
                        "reserve_personal_credits",
                        {"protocol_version": 1, "charge_id": charge_id, "user_id": user_id,
                         "hashed_user_id": user_id_hash, "app_id": app_id, "skill_id": skill_id,
                         "quoted_credits": quoted_credits,
                         "expected_encrypted_balance": encrypted_balance,
                         "current_credits": balance},
                    )
                except SubChatOrchestrationProtocolError as exc:
                    if exc.code != "stale_credit_balance" or attempt >= MAX_BALANCE_CAS_RETRIES:
                        raise
            raise RuntimeError("Billing quote reservation retries exhausted")

    async def record_summary_billing_intent(
        self, *, user_id: str, user_id_hash: str, charge_id: str,
        chat_id: str, message_id: str, summary_message_id: str,
        llm_usage_breakdown: Dict[str, Any],
    ) -> Dict[str, Any]:
        if hashlib.sha256(user_id.encode("utf-8")).hexdigest() != user_id_hash:
            raise ValueError("Summary billing actor does not match user")
        serialized, digest = frozen_summary_billing_intent(
            charge_id=charge_id, chat_id=chat_id, message_id=message_id,
            summary_message_id=summary_message_id, llm_usage_breakdown=llm_usage_breakdown,
        )
        actor = await self.directus_service.get_user_fields_direct(
            user_id, ["id", "vault_key_id"], no_cache=True,
        )
        if not actor or actor.get("id") != user_id or not actor.get("vault_key_id"):
            raise ValueError("Summary billing actor vault key unavailable")
        key_id = actor["vault_key_id"]
        encrypted, _ = await self.encryption_service.encrypt_with_user_key(
            plaintext=serialized, key_id=key_id,
        )
        if not encrypted:
            raise ValueError("Summary billing intent encryption failed")
        return await SubChatOrchestrationService(self.directus_service).execute(
            "record_billing_reservation_intent",
            {"protocol_version": 1, "charge_id": charge_id, "subject_kind": "personal",
             "subject_hash": user_id_hash, "actor_user_hash": user_id_hash,
             "app_id": "ai", "skill_id": "ask", "encrypted_intent": encrypted,
             "intent_vault_key_id": key_id, "intent_digest": digest,
             "receipt_credits": llm_usage_breakdown["credits_charged"]},
        )

    async def _create_or_reuse_pending_settlement(
        self,
        *,
        user_id: str,
        user_id_hash: str,
        vault_key_id: str,
        credits_to_deduct: int,
        app_id: str,
        skill_id: str,
        idempotency_key: str,
        usage_details: Optional[Dict[str, Any]],
        api_key_hash: Optional[str],
        device_hash: Optional[str],
        retryable_error_code: str,
    ) -> Dict[str, Any]:
        settlement_payload = json.dumps(
            {
                "credits_to_deduct": credits_to_deduct,
                "app_id": app_id,
                "skill_id": skill_id,
                "idempotency_key": idempotency_key,
                "usage_details": usage_details,
                "api_key_hash": api_key_hash,
                "device_hash": device_hash,
            },
            separators=(",", ":"),
            sort_keys=True,
        )
        encrypted_payload, _ = await self.encryption_service.encrypt_with_user_key(
            plaintext=settlement_payload,
            key_id=vault_key_id,
        )
        pending = await SubChatOrchestrationService(self.directus_service).execute(
            "create_or_reuse_pending_settlement",
            {
                "protocol_version": 1,
                "charge_id": idempotency_key,
                "user_id": user_id,
                "hashed_user_id": user_id_hash,
                "vault_key_id": vault_key_id,
                "encrypted_settlement_payload": encrypted_payload,
                "settlement_payload_hash": hashlib.sha256(settlement_payload.encode("utf-8")).hexdigest(),
                "retryable_error_code": retryable_error_code,
            },
        )
        if pending.get("state") != "committed":
            self._dispatch_pending_settlement(
                outbox_id=pending["outbox_id"],
                charge_id=idempotency_key,
                user_id_hash=user_id_hash,
            )
        return pending

    @staticmethod
    def _dispatch_pending_settlement(*, outbox_id: str, charge_id: str, user_id_hash: str) -> None:
        try:
            from backend.core.api.app.tasks.billing_settlement_tasks import retry_personal_billing_settlement

            retry_personal_billing_settlement.apply_async(
                kwargs={
                    "outbox_id": outbox_id,
                    "charge_id": charge_id,
                    "user_id_hash": user_id_hash,
                },
                queue="persistence",
            )
        except Exception:
            # The durable row is also swept periodically, so broker dispatch
            # failure does not lose settlement work.
            logger.exception("Failed to dispatch durable billing settlement retry")

    async def _is_monitoring_account(self, user_id: str) -> bool:
        """Operator-listed (Vault) status-monitor accounts are never billed."""
        from backend.core.api.app.utils.secrets_manager import SecretsManager
        from backend.shared.python_utils.monitor_traffic import is_monitor_account

        secrets_manager = getattr(self, "_monitor_secrets_manager", None)
        if secrets_manager is None:
            secrets_manager = SecretsManager(cache_service=self.cache_service)
            await secrets_manager.initialize()
            self._monitor_secrets_manager = secrets_manager
        return await is_monitor_account(secrets_manager, user_id)

    async def charge_user_credits(
        self,
        user_id: str,
        credits_to_deduct: int,
        user_id_hash: str,
        app_id: str,
        skill_id: str,
        idempotency_key: str,
        usage_details: Optional[Dict[str, Any]] = None,
        api_key_hash: Optional[str] = None,  # SHA-256 hash of API key for tracking
        device_hash: Optional[str] = None,  # SHA-256 hash of device for tracking
        _cas_retry_count: int = 0,
        _settlement_locked: bool = False,
        _force_balance_refresh: bool = False,
        _defer_exhausted_conflict: bool = True,
        require_full_charge: bool = False,
    ) -> Dict[str, Any]:
        """
        Deducts credits and records the usage entry.
        
        Args:
            user_id: Actual user ID for cache lookup
            credits_to_deduct: Number of credits to charge
            user_id_hash: Hashed user ID for privacy
            app_id: ID of the app that executed the skill (required, must not be empty)
            skill_id: ID of the skill that was executed (required, must not be empty)
            idempotency_key: Stable identity for exactly-once charge settlement
            usage_details: Optional dict containing additional usage metadata:
                - chat_id: Chat ID if skill was triggered in a chat context
                - message_id: Message ID if skill was triggered from a message
                - model_used: Model identifier if applicable
                - input_tokens: Input token count if applicable
                - output_tokens: Output token count if applicable
                - tool_inference_iterations: Extra LLM calls from tool use (0 = no tools used).
                    Only present for AI Ask skill. Stored as cleartext integer for client-side display.
            api_key_hash: Optional SHA-256 hash of the API key that created this usage entry (for API key-based usage)
            device_hash: Optional SHA-256 hash of the device that created this usage entry (for API key-based usage)
        """
        if not isinstance(credits_to_deduct, int) or credits_to_deduct < 0:
            raise HTTPException(status_code=400, detail="Credits to deduct must be a non-negative integer.")
        if not isinstance(idempotency_key, str) or not idempotency_key.strip():
            raise HTTPException(status_code=400, detail="idempotency_key is required for credit charges.")
        
        # Validate required fields - app_id and skill_id must be provided and non-empty
        if not app_id or not isinstance(app_id, str) or not app_id.strip():
            logger.error(f"Invalid app_id provided for credit charge: {app_id}. Cannot create usage entry.")
            raise HTTPException(status_code=400, detail="app_id is required and must not be empty.")
        
        if not skill_id or not isinstance(skill_id, str) or not skill_id.strip():
            logger.error(f"Invalid skill_id provided for credit charge: {skill_id}. Cannot create usage entry.")
            raise HTTPException(status_code=400, detail="skill_id is required and must not be empty.")

        if await self._is_monitoring_account(user_id):
            logger.info("monitoring account charge skipped: credits=%s", credits_to_deduct)
            return {
                "charge_id": idempotency_key,
                "charged_credits": 0,
                "requested_credits": credits_to_deduct,
                "idempotent": False,
            }

        if not _settlement_locked:
            billing_subject = user_id_hash
            lock_started_at = time.monotonic()
            async with self.settlement_lock.hold(billing_subject) as lease:
                logger.info(
                    "Billing settlement lock acquired: charge_ref=%s wait_ms=%.1f",
                    hashlib.sha256(idempotency_key.encode()).hexdigest()[:12],
                    (time.monotonic() - lock_started_at) * 1000,
                )
                result = await self.charge_user_credits(
                    user_id=user_id,
                    credits_to_deduct=credits_to_deduct,
                    user_id_hash=user_id_hash,
                    app_id=app_id,
                    skill_id=skill_id,
                    idempotency_key=idempotency_key,
                    usage_details=usage_details,
                    api_key_hash=api_key_hash,
                    device_hash=device_hash,
                    _cas_retry_count=_cas_retry_count,
                    _settlement_locked=True,
                    _force_balance_refresh=_force_balance_refresh,
                    _defer_exhausted_conflict=_defer_exhausted_conflict,
                    require_full_charge=require_full_charge,
                )
            if lease.lock_lost:
                logger.warning(
                    "Billing settlement lock was lost for subject %s; durable charge identity and CAS protected the commit",
                    billing_subject[:12],
                )
            return result

        from backend.core.api.app.utils.server_mode import is_payment_enabled
        settlement_started_at = time.monotonic()
        charge_ref = hashlib.sha256(idempotency_key.encode()).hexdigest()[:12]
        payment_enabled = is_payment_enabled()
        expected_encrypted_balance: str | None = None
        requested_credits = credits_to_deduct
        charge_result: Dict[str, Any] = {
            "charge_id": idempotency_key,
            "charged_credits": credits_to_deduct if payment_enabled else 0,
            "requested_credits": requested_credits,
            "idempotent": False,
        }
        durable_charge_result: Optional[Dict[str, Any]] = None

        try:
            # 1. Get user profile using the cache service
            user = await self.cache_service.get_user_by_id(user_id)
            
            # If user not in cache, fetch from Directus and cache it
            if not user:
                logger.info(f"User {user_id} not found in cache, fetching from Directus")
                profile_success, user_profile, profile_message = await self.directus_service.get_user_profile(user_id)
                
                if not profile_success or not user_profile:
                    logger.error(f"User profile not found in Directus for user {user_id}: {profile_message}")
                    raise HTTPException(status_code=404, detail=f"User with ID {user_id} not found.")
                
                # Ensure user_id is present in the profile for caching
                if "user_id" not in user_profile:
                    user_profile["user_id"] = user_id
                if "id" not in user_profile:
                    user_profile["id"] = user_id
                
                # Cache the fetched profile
                await self.cache_service.set_user(user_profile, user_id=user_id)
                user = user_profile
                logger.info(f"Successfully fetched and cached user {user_id} from Directus")

            if payment_enabled:
                projection = None if _force_balance_refresh else await self.cache_service.get_billing_projection(user_id)
                if projection is not None:
                    user = projection["user"]
                    vault_key_id = projection["vault_key_id"]
                    expected_encrypted_balance = projection["encrypted_balance"]
                    authoritative_credits = projection["credits"]
                else:
                    # Cache loss or a stale legacy profile performs one bounded
                    # durable recovery read, then restores the projection.
                    billing_rows = await self.directus_service.get_items(
                        "directus_users",
                        params={
                            "filter[id][_eq]": user_id,
                            "fields": "id,vault_key_id,encrypted_credit_balance",
                            "limit": 1,
                        },
                        no_cache=True,
                        admin_required=True,
                    )
                    if not isinstance(billing_rows, list) or not billing_rows:
                        raise HTTPException(status_code=404, detail="Billing profile not found.")
                    billing_profile = billing_rows[0]
                    vault_key_id = billing_profile.get("vault_key_id")
                    expected_encrypted_balance = billing_profile.get("encrypted_credit_balance")
                    if not vault_key_id or not expected_encrypted_balance:
                        raise HTTPException(status_code=409, detail="Billing profile is incomplete.")
                    decrypted_balance = await self.encryption_service.decrypt_with_user_key(
                        expected_encrypted_balance,
                        vault_key_id,
                    )
                    if decrypted_balance is None:
                        raise HTTPException(status_code=500, detail="Billing balance could not be decrypted.")
                    try:
                        authoritative_credits = int(decrypted_balance)
                    except (TypeError, ValueError) as exc:
                        raise HTTPException(status_code=500, detail="Billing balance is invalid.") from exc
                    await self.cache_service.set_billing_projection(
                        user_id,
                        credits=authoritative_credits,
                        encrypted_balance=expected_encrypted_balance,
                        vault_key_id=vault_key_id,
                    )

                user["credits"] = authoritative_credits
                user["vault_key_id"] = vault_key_id
                user["encrypted_credit_balance"] = expected_encrypted_balance

            # Resolve vault_key_id: the cached profile may be stale (e.g., after an account
            # recovery reset which re-generates the Vault key). If the key is absent, re-fetch
            # the full profile from Directus before continuing. This is intentionally a fallback
            # rather than the primary path — normal logins always populate vault_key_id.
            if not user.get("vault_key_id"):
                logger.warning(
                    f"vault_key_id missing from cached profile for user_id={user_id}. "
                    "Re-fetching full profile from Directus (possible stale cache after account recovery)."
                )
                profile_success, user_profile, profile_message = await self.directus_service.get_user_profile(user_id)
                if profile_success and user_profile and user_profile.get("vault_key_id"):
                    if "user_id" not in user_profile:
                        user_profile["user_id"] = user_id
                    if "id" not in user_profile:
                        user_profile["id"] = user_id
                    await self.cache_service.set_user(user_profile, user_id=user_id)
                    user = user_profile
                    logger.info(
                        f"Re-fetched profile for user_id={user_id} — vault_key_id now available."
                    )
                else:
                    # vault_key_id is still unavailable. We can still charge credits in cache
                    # and skip the Directus encrypted balance update (it will self-heal on next
                    # login). Usage entry creation (which also needs vault_key_id) will be
                    # attempted later and guarded there too.
                    logger.error(
                        f"vault_key_id unavailable for user_id={user_id} even after re-fetch: {profile_message}. "
                        "Credits will be deducted in cache; Directus balance update and usage entry will be skipped."
                    )

            profile_finished_at = time.monotonic()
            logger.info(
                "Billing profile ready: charge_ref=%s profile_ms=%.1f projection_hit=%s",
                charge_ref, (profile_finished_at - settlement_started_at) * 1000,
                projection is not None if payment_enabled else None,
            )

            # Ensure credits are treated as integers, matching preprocessor logic
            current_credits = user.get("credits", 0)
            if not isinstance(current_credits, int):
                logger.warning(f"User credits for {user_id} were not an integer: {current_credits}. Converting to 0.")
                current_credits = 0

            # 2. Check for sufficient balance and calculate new balance
            # Skip balance check if payment is disabled (self-hosted mode)
            # Maximum allowed overdraft (negative credit balance). Skills are always charged to
            # ensure users are billed even when a multi-step request (web searches, image
            # generations) consumes slightly more than the remaining balance. When the user
            # purchases credits again, the overdraft is subtracted from the purchased amount.
            # See docs/architecture/billing.md for the full overdraft policy.
            OVERDRAFT_LIMIT = PERSONAL_CREDIT_OVERDRAFT_LIMIT
            
            if payment_enabled:
                # Payment enabled — allow up to OVERDRAFT_LIMIT before refusing the charge.
                # This prevents multi-skill requests (which start concurrently) from failing
                # mid-flight just because the user is a few credits short.
                if current_credits <= OVERDRAFT_LIMIT:
                    # A timed-out caller may retry after its first charge took
                    # the wallet exactly to the floor. Check the durable charge
                    # identity before refusing a new debit. This read is only
                    # needed at the floor; normal charges keep the cache-first
                    # path and the transaction's idempotency check.
                    existing_charges = await self.directus_service.get_items(
                        "billing_charge_identities",
                        params={
                            "filter[charge_id][_eq]": idempotency_key,
                            "fields": "charge_id,hashed_user_id,app_id,skill_id,requested_credits,charged_credits,usage_id,state",
                            "limit": 1,
                        },
                        no_cache=True,
                        admin_required=True,
                    )
                    if isinstance(existing_charges, list) and existing_charges:
                        existing = existing_charges[0]
                        if (
                            existing.get("hashed_user_id") != user_id_hash
                            or existing.get("app_id") != app_id.strip()
                            or existing.get("skill_id") != skill_id.strip()
                            or existing.get("requested_credits") != requested_credits
                        ):
                            raise HTTPException(status_code=409, detail="charge_identity_mismatch")
                        if existing.get("state") == "committed":
                            logger.info("Billing floor replayed committed charge: charge_ref=%s", charge_ref)
                            return {
                                "charge_id": idempotency_key,
                                "charged_credits": existing["charged_credits"],
                                "requested_credits": requested_credits,
                                "usage_id": existing.get("usage_id"),
                                "state": "committed",
                                "idempotent": True,
                            }
                    # Hard stop: user is already at or beyond the overdraft limit.
                    logger.warning(
                        f"User {user_id} has exceeded overdraft limit "
                        f"(credits={current_credits}, limit={OVERDRAFT_LIMIT}). "
                        "Refusing credit charge."
                    )
                    raise HTTPException(
                        status_code=402,
                        detail="Insufficient credits. Please purchase more credits to continue.",
                    )
                # Allow the charge even if it takes the balance below 0 (overdraft).
                new_credits = current_credits - credits_to_deduct
                if new_credits < OVERDRAFT_LIMIT:
                    if require_full_charge:
                        raise HTTPException(
                            status_code=402,
                            detail="Insufficient credits for the full charge.",
                        )
                    # Clamp: don't go deeper than the limit in a single charge.
                    new_credits = OVERDRAFT_LIMIT
                    credits_to_deduct = current_credits - OVERDRAFT_LIMIT
                if new_credits < 0:
                    logger.warning(
                        f"User {user_id} balance going into overdraft: "
                        f"{current_credits} - {credits_to_deduct} = {new_credits}. "
                        "Skill charge allowed (overdraft policy)."
                    )
            else:
                # Payment disabled (self-hosted mode) - skip balance check but still track usage
                # Set new_credits to current_credits (no deduction) but still create usage entry
                logger.info(f"Payment disabled (self-hosted mode). Skipping credit balance check for user {user_id}. Credits remain: {current_credits}")
                new_credits = current_credits
                # Note: credits_to_deduct is still used for usage entry tracking, but not actually deducted
            user['credits'] = new_credits  # Store as integer in the dictionary for caching
            actual_wallet_debit = credits_to_deduct if payment_enabled else 0
            charged_usage_details = _usage_details_for_actual_charge(usage_details, actual_wallet_debit)

            # 3. Commit the encrypted balance with the charge identity in one database transaction.
            if payment_enabled:
                vault_key_id = user.get("vault_key_id")
                if not vault_key_id or not expected_encrypted_balance:
                    raise HTTPException(status_code=409, detail="Billing profile is incomplete.")
                transaction_timestamp = int(time.time())
                transaction_chat_id = None
                transaction_message_id = None
                if charged_usage_details:
                    raw_chat_id = charged_usage_details.get("chat_id")
                    if isinstance(raw_chat_id, str) and raw_chat_id.strip():
                        transaction_chat_id = (
                            "incognito" if charged_usage_details.get("is_incognito") else raw_chat_id.strip()
                        )
                    raw_message_id = charged_usage_details.get("message_id")
                    if isinstance(raw_message_id, str) and raw_message_id.strip():
                        transaction_message_id = raw_message_id.strip()
                transaction_source = _resolve_usage_source(
                    charged_usage_details,
                    api_key_hash=api_key_hash,
                    chat_id=transaction_chat_id,
                )
                workflow_usage = transaction_source in WORKFLOW_USAGE_SOURCES
                if workflow_usage:
                    transaction_chat_id = None
                    transaction_message_id = None
                transaction_usage_payload = await self.directus_service.usage.create_usage_entry(
                    user_id_hash=user_id_hash,
                    app_id=app_id.strip(),
                    skill_id=skill_id.strip(),
                    usage_type=_resolve_usage_type(usage_details),
                    timestamp=transaction_timestamp,
                    credits_charged=credits_to_deduct,
                    user_vault_key_id=vault_key_id,
                    model_used=usage_details.get("model_used") if usage_details else None,
                    chat_id=transaction_chat_id,
                    root_chat_id=None if workflow_usage else usage_details.get("root_chat_id") if usage_details else None,
                    actual_chat_id=None if workflow_usage else (usage_details.get("actual_chat_id") if usage_details else None) or transaction_chat_id,
                    root_turn_id=None if workflow_usage else usage_details.get("root_turn_id") if usage_details else None,
                    orchestration_id=None if workflow_usage else usage_details.get("orchestration_id") if usage_details else None,
                    depth=None if workflow_usage else usage_details.get("depth") if usage_details else None,
                    charge_id=idempotency_key,
                    operation_id=usage_details.get("operation_id") if usage_details else None,
                    message_id=transaction_message_id,
                    source=transaction_source,
                    cost_system_prompt_credits=usage_details.get("system_prompt_credits") if usage_details else None,
                    cost_history_credits=usage_details.get("history_credits") if usage_details else None,
                    cost_response_credits=usage_details.get("response_credits") if usage_details else None,
                    actual_input_tokens=usage_details.get("input_tokens") if usage_details else None,
                    actual_output_tokens=usage_details.get("output_tokens") if usage_details else None,
                    user_input_tokens=usage_details.get("user_input_tokens") if usage_details else None,
                    system_prompt_tokens=usage_details.get("system_prompt_tokens") if usage_details else None,
                    api_key_hash=api_key_hash,
                    device_hash=device_hash,
                    server_provider=usage_details.get("server_provider") if usage_details else None,
                    server_region=usage_details.get("server_region") if usage_details else None,
                    code_run_filenames=usage_details.get("code_run_filenames") if usage_details else None,
                    code_run_duration_seconds=usage_details.get("duration_seconds") if usage_details else None,
                    duration_second=usage_details.get("duration_second") if usage_details else None,
                    tool_inference_iterations=(
                        usage_details.get("tool_inference_iterations") if usage_details else None
                    ),
                    llm_usage_breakdown=charged_usage_details.get("llm_usage_breakdown") if charged_usage_details else None,
                    build_only=True,
                )
                if not isinstance(transaction_usage_payload, dict):
                    raise HTTPException(status_code=500, detail="Usage entry could not be encrypted.")
                transaction_usage_payload["id"] = str(
                    uuid.uuid5(uuid.NAMESPACE_URL, f"openmates:billing-charge:{idempotency_key}")
                )
                encrypted_new_credits_tuple = await self.encryption_service.encrypt_with_user_key(
                    plaintext=str(new_credits),
                    key_id=vault_key_id,
                )
                encrypted_new_credits = encrypted_new_credits_tuple[0]
                commit_started_at = time.monotonic()
                charge_result = await SubChatOrchestrationService(self.directus_service).execute(
                    "commit_personal_charge",
                    {
                        "protocol_version": 1,
                        "charge_id": idempotency_key,
                        "user_id": user_id,
                        "hashed_user_id": user_id_hash,
                        "app_id": app_id.strip(),
                        "skill_id": skill_id.strip(),
                        "requested_credits": requested_credits,
                        "charged_credits": credits_to_deduct,
                        "current_credits": current_credits,
                        "reservation_required": bool(usage_details and usage_details.get("reservation_required") is True),
                        "expected_encrypted_balance": expected_encrypted_balance,
                        "new_encrypted_balance": encrypted_new_credits,
                        "usage_entry": transaction_usage_payload,
                    },
                )
                durable_charge_result = charge_result
                logger.info(
                    "Billing durable charge completed: charge_ref=%s preparation_ms=%.1f commit_ms=%.1f idempotent=%s",
                    charge_ref,
                    (commit_started_at - profile_finished_at) * 1000,
                    (time.monotonic() - commit_started_at) * 1000,
                    bool(charge_result.get("idempotent")),
                )
                if charge_result.get("idempotent"):
                    committed_balance = await self.encryption_service.decrypt_with_user_key(
                        charge_result["encrypted_balance_after"],
                        vault_key_id,
                    )
                    user["credits"] = int(committed_balance)
                    await self.cache_service.set_billing_projection(
                        user_id,
                        credits=user["credits"],
                        encrypted_balance=charge_result["encrypted_balance_after"],
                        vault_key_id=vault_key_id,
                    )
                    logger.info(
                        "Billing idempotent projection completed: charge_ref=%s total_ms=%.1f",
                        charge_ref, (time.monotonic() - settlement_started_at) * 1000,
                    )
                    return charge_result
            else:
                logger.debug(f"Payment disabled (self-hosted mode). Skipping Directus credit balance update for user {user_id}.")

            postcommit_started_at = time.monotonic()
            # Cache, stats, notifications, and top-up happen only after durable commit.
            _is_test_charge = await is_test_account_user(
                self.cache_service, self.directus_service, user_id, user
            )
            if self.server_stats_service and not _is_test_charge:
                await self.server_stats_service.increment_stat("credits_used", credits_to_deduct)
                await self.server_stats_service.update_liability(-credits_to_deduct)
            if payment_enabled:
                await self.cache_service.set_billing_projection(
                    user_id,
                    credits=new_credits,
                    encrypted_balance=encrypted_new_credits,
                    vault_key_id=vault_key_id,
                )
            else:
                await self.cache_service.set_user(user, user_id=user_id)
            if payment_enabled:
                await self._check_and_trigger_low_balance_topup(user_id, user, new_credits)
            
            logger.info(f"Successfully charged {credits_to_deduct} credits from user {user_id}. New balance: {new_credits}")

            # Track paid request timestamp for Daily Inspiration eligibility.
            # The daily inspiration generation job uses this to identify active users
            # (only users who made a paid request in the last 24h get new inspirations).
            # Non-fatal: if caching fails, the user may not get personalized inspirations
            # on this cycle but the core billing flow is unaffected.
            # Skip for incognito chats (is_incognito is checked below when usage_details is parsed,
            # but we need it here too — read it directly from usage_details).
            _is_incognito_charge = (
                usage_details.get("is_incognito", False) if usage_details else False
            )
            if not _is_incognito_charge and not is_non_production_e2e_user_profile(user):
                try:
                    # Pass the user's UI language so generated inspirations match their locale.
                    # The language is available on the cached user profile (set during login).
                    _user_language = user.get("language", "en") or "en"
                    await self.cache_service.track_inspiration_paid_request(
                        user_id=user_id, language=_user_language
                    )
                except Exception as e_track:
                    logger.warning(
                        f"Failed to track paid request for daily inspiration (non-fatal): {e_track}"
                    )
            elif not _is_incognito_charge:
                logger.debug(
                    "Skipping daily inspiration paid-request tracking for non-production E2E user %s...",
                    user_id[:8],
                )

            # 4.5. Update Server Global Stats (Incremental)
            # Track credits used and decrease total liability
            if payment_enabled and not _is_test_charge:
                await self.cache_service.increment_stat("credits_used", credits_to_deduct)
                await self.cache_service.update_liability(-credits_to_deduct)

            # 4.6. Track token usage for cost analytics (Phase 6)
            # Increment total_input_tokens and total_output_tokens from usage_details
            if usage_details and not _is_test_charge:
                try:
                    input_tok = usage_details.get("input_tokens")
                    output_tok = usage_details.get("output_tokens")
                    if input_tok and isinstance(input_tok, int) and input_tok > 0:
                        await self.cache_service.increment_stat("total_input_tokens", input_tok)
                    if output_tok and isinstance(output_tok, int) and output_tok > 0:
                        await self.cache_service.increment_stat("total_output_tokens", output_tok)
                except Exception as _tok_err:
                    logger.warning(f"Failed to increment token counters: {_tok_err}")

            # 5. Broadcast the new credit balance to all user devices
            await self.websocket_manager.broadcast_to_user(
                user_id=user_id,
                message={
                    "type": "user_credits_updated",
                    "payload": {"credits": new_credits}
                }
            )

            # 6. Create usage entry
            # Extract optional fields from usage_details, ensuring we only pass non-empty values
            # chat_id and message_id should be included when skill is triggered in a chat context
            timestamp = int(time.time())
            
            # Extract chat_id and message_id from usage_details if available
            # These are important for linking usage entries to chat sessions
            # CRITICAL: For incognito chats, use "incognito" as chat_id for aggregation
            chat_id = None
            message_id = None
            is_incognito = False
            if usage_details:
                # Check if this is an incognito chat
                is_incognito = usage_details.get("is_incognito", False)
                
                # Only use chat_id and message_id if they are non-empty strings
                chat_id_val = usage_details.get("chat_id")
                if chat_id_val and isinstance(chat_id_val, str) and chat_id_val.strip():
                    if is_incognito:
                        # For incognito chats, use "incognito" as chat_id for aggregation
                        chat_id = "incognito"
                        logger.debug("Using 'incognito' as chat_id for incognito chat usage tracking")
                    else:
                        chat_id = chat_id_val.strip()
                
                message_id_val = usage_details.get("message_id")
                if message_id_val and isinstance(message_id_val, str) and message_id_val.strip():
                    message_id = message_id_val.strip()
            
            # Trusted semantic sources win, then API key/chat/direct attribution.
            source = _resolve_usage_source(usage_details, api_key_hash=api_key_hash, chat_id=chat_id)
            workflow_usage = source in WORKFLOW_USAGE_SOURCES
            if workflow_usage:
                chat_id = None
                message_id = None
            
            # Extract tool_inference_iterations from usage_details (AI Ask skill only).
            # This is the count of extra LLM calls triggered by tool use in this turn.
            # 0 = no tool calls were made; stored as cleartext integer in the usage entry.
            _tool_inference_iterations: Optional[int] = None
            if usage_details:
                _raw_tii = usage_details.get("tool_inference_iterations")
                if isinstance(_raw_tii, int):
                    _tool_inference_iterations = _raw_tii

            _vault_key_id_for_usage = user.get("vault_key_id")
            if payment_enabled:
                await self.directus_service.usage.update_summaries_for_committed_entry(
                    user_id_hash=user_id_hash,
                    timestamp=timestamp,
                    credits_charged=credits_to_deduct,
                    chat_id=None if workflow_usage else (usage_details.get("root_chat_id") if usage_details else None) or chat_id,
                    app_id=app_id.strip(),
                    api_key_hash=api_key_hash,
                    device_hash=device_hash,
                )
            elif not _vault_key_id_for_usage:
                # Usage entry encryption is not possible without vault_key_id.
                # Log as error but do not fail the charge — billing always succeeds.
                logger.error(
                    f"Skipping usage entry creation for user_id={user_id} "
                    f"({app_id}/{skill_id}) because vault_key_id is unavailable."
                )
            else:
                await self.directus_service.usage.create_usage_entry(
                    user_id_hash=user_id_hash,
                    app_id=app_id.strip(),  # Ensure no leading/trailing whitespace
                    skill_id=skill_id.strip(),  # Ensure no leading/trailing whitespace
                    usage_type=_resolve_usage_type(usage_details),
                    timestamp=timestamp,
                    credits_charged=credits_to_deduct,
                    user_vault_key_id=_vault_key_id_for_usage,
                    model_used=usage_details.get("model_used") if usage_details else None,
                    chat_id=chat_id,  # Cleartext - for client-side matching with IndexedDB
                    root_chat_id=None if workflow_usage else usage_details.get("root_chat_id") if usage_details else None,
                    actual_chat_id=None if workflow_usage else (usage_details.get("actual_chat_id") if usage_details else None) or chat_id,
                    root_turn_id=None if workflow_usage else usage_details.get("root_turn_id") if usage_details else None,
                    orchestration_id=None if workflow_usage else usage_details.get("orchestration_id") if usage_details else None,
                    depth=None if workflow_usage else usage_details.get("depth") if usage_details else None,
                    charge_id=idempotency_key,
                    operation_id=usage_details.get("operation_id") if usage_details else None,
                    message_id=message_id,  # Cleartext - for client-side matching with IndexedDB
                    source=source,  # "chat" or "api_key"
                    cost_system_prompt_credits=usage_details.get("system_prompt_credits") if usage_details else None,
                    cost_history_credits=usage_details.get("history_credits") if usage_details else None,
                    cost_response_credits=usage_details.get("response_credits") if usage_details else None,
                    actual_input_tokens=usage_details.get("input_tokens") if usage_details else None,
                    actual_output_tokens=usage_details.get("output_tokens") if usage_details else None,
                    user_input_tokens=usage_details.get("user_input_tokens") if usage_details else None,
                    system_prompt_tokens=usage_details.get("system_prompt_tokens") if usage_details else None,
                    api_key_hash=api_key_hash,  # API key hash for tracking which API key created this usage
                    device_hash=device_hash,  # Device hash for tracking which device created this usage
                    server_provider=usage_details.get("server_provider") if usage_details else None,
                    server_region=usage_details.get("server_region") if usage_details else None,
                    code_run_filenames=usage_details.get("code_run_filenames") if usage_details else None,
                    code_run_duration_seconds=usage_details.get("duration_seconds") if usage_details else None,
                    duration_second=usage_details.get("duration_second") if usage_details else None,
                    tool_inference_iterations=_tool_inference_iterations,
                    llm_usage_breakdown=charged_usage_details.get("llm_usage_breakdown") if charged_usage_details else None,
                )

            logger.info(
                "Billing projections completed: charge_ref=%s postcommit_ms=%.1f total_ms=%.1f",
                charge_ref,
                (time.monotonic() - postcommit_started_at) * 1000,
                (time.monotonic() - settlement_started_at) * 1000,
            )
            return charge_result

        except SubChatOrchestrationProtocolError as e:
            if durable_charge_result is not None:
                logger.exception(
                    "Post-commit billing projection failed; durable charge remains committed: charge_id=%s",
                    idempotency_key,
                )
                return durable_charge_result
            if e.code == "stale_credit_balance" and _cas_retry_count < MAX_BALANCE_CAS_RETRIES:
                retry_delay = BALANCE_CAS_RETRY_BASE_SECONDS * (2 ** _cas_retry_count)
                await asyncio.sleep(retry_delay + random.uniform(0, retry_delay))
                return await self.charge_user_credits(
                    user_id=user_id,
                    credits_to_deduct=requested_credits,
                    user_id_hash=user_id_hash,
                    app_id=app_id,
                    skill_id=skill_id,
                    idempotency_key=idempotency_key,
                    usage_details=usage_details,
                    api_key_hash=api_key_hash,
                    device_hash=device_hash,
                    _cas_retry_count=_cas_retry_count + 1,
                    _settlement_locked=True,
                    _force_balance_refresh=True,
                    _defer_exhausted_conflict=_defer_exhausted_conflict,
                    require_full_charge=require_full_charge,
                )
            if e.code == "stale_credit_balance" and _defer_exhausted_conflict:
                pending = await self._create_or_reuse_pending_settlement(
                    user_id=user_id,
                    user_id_hash=user_id_hash,
                    vault_key_id=user.get("vault_key_id"),
                    credits_to_deduct=requested_credits,
                    app_id=app_id,
                    skill_id=skill_id,
                    idempotency_key=idempotency_key,
                    usage_details=usage_details,
                    api_key_hash=api_key_hash,
                    device_hash=device_hash,
                    retryable_error_code=e.code,
                )
                if pending.get("state") == "committed":
                    committed_balance = await self.encryption_service.decrypt_with_user_key(
                        pending["encrypted_balance_after"],
                        user["vault_key_id"],
                    )
                    await self.cache_service.set_billing_projection(
                        user_id,
                        credits=int(committed_balance),
                        encrypted_balance=pending["encrypted_balance_after"],
                        vault_key_id=user["vault_key_id"],
                    )
                    return pending
                logger.warning(
                    "Personal billing settlement deferred after stale balance retries: charge_id=%s outbox_id=%s",
                    idempotency_key,
                    pending.get("outbox_id"),
                )
                return {
                    "charge_id": idempotency_key,
                    "charged_credits": 0,
                    "requested_credits": requested_credits,
                    "state": "retry_scheduled",
                    "outbox_id": pending.get("outbox_id"),
                    "idempotent": bool(pending.get("idempotent")),
                }
            raise HTTPException(status_code=e.status_code, detail=e.code) from e
        except HTTPException as e:
            if durable_charge_result is not None:
                logger.exception(
                    "Post-commit billing projection failed; durable charge remains committed: charge_id=%s",
                    idempotency_key,
                )
                return durable_charge_result
            raise e
        except Exception as e:
            if durable_charge_result is not None:
                logger.exception(
                    "Post-commit billing projection failed; durable charge remains committed: charge_id=%s",
                    idempotency_key,
                )
                return durable_charge_result
            logger.error(f"An unexpected error occurred while charging credits for user {user_id}: {e}", exc_info=True)
            raise HTTPException(status_code=500, detail="An internal error occurred during credit deduction.")

    async def refund_user_credits(
        self,
        user_id: str,
        credits_to_refund: int,
        user_id_hash: str,
        app_id: str,
        skill_id: str,
        idempotency_key: str,
        reason: str = "",
        _cas_retry_count: int = 0,
        _settlement_locked: bool = False,
        _force_balance_refresh: bool = False,
    ) -> None:
        """Refund credits under the same subject lock and durable CAS as charges."""
        if not isinstance(credits_to_refund, int) or credits_to_refund <= 0:
            raise HTTPException(
                status_code=400,
                detail="Credits to refund must be a positive integer.",
            )
        if not isinstance(idempotency_key, str) or not idempotency_key.strip():
            raise HTTPException(status_code=400, detail="idempotency_key is required for credit refunds.")

        if not _settlement_locked:
            async with self.settlement_lock.hold(user_id_hash) as lease:
                await self.refund_user_credits(
                    user_id=user_id,
                    credits_to_refund=credits_to_refund,
                    user_id_hash=user_id_hash,
                    app_id=app_id,
                    skill_id=skill_id,
                    idempotency_key=idempotency_key,
                    reason=reason,
                    _cas_retry_count=_cas_retry_count,
                    _settlement_locked=True,
                    _force_balance_refresh=_force_balance_refresh,
                )
            if lease.lock_lost:
                logger.warning(
                    "Refund settlement lock was lost for subject %s; durable CAS protected the mutation",
                    user_id_hash[:12],
                )
            return

        from backend.core.api.app.utils.server_mode import is_payment_enabled
        if not is_payment_enabled():
            logger.info("[Refund] Payment disabled. Skipping refund for user %s.", user_id)
            return

        durable_refund_committed = False
        try:
            user = await self.cache_service.get_user_by_id(user_id)
            if not user:
                profile_success, user_profile, profile_message = (
                    await self.directus_service.get_user_profile(user_id)
                )
                if not profile_success or not user_profile:
                    logger.error(
                        f"[Refund] User profile not found in Directus for user {user_id}: {profile_message}"
                    )
                    raise HTTPException(status_code=404, detail=f"User {user_id} not found.")
                if "user_id" not in user_profile:
                    user_profile["user_id"] = user_id
                if "id" not in user_profile:
                    user_profile["id"] = user_id
                await self.cache_service.set_user(user_profile, user_id=user_id)
                user = user_profile

            projection = None if _force_balance_refresh else await self.cache_service.get_billing_projection(user_id)
            if projection is not None:
                vault_key_id = projection["vault_key_id"]
                expected_encrypted_balance = projection["encrypted_balance"]
                current_credits = projection["credits"]
            else:
                billing_rows = await self.directus_service.get_items(
                    "directus_users",
                    params={
                        "filter[id][_eq]": user_id,
                        "fields": "id,vault_key_id,encrypted_credit_balance",
                        "limit": 1,
                    },
                    no_cache=True,
                    admin_required=True,
                    raise_on_error=True,
                )
                if not isinstance(billing_rows, list) or not billing_rows:
                    raise HTTPException(status_code=404, detail="Billing profile not found.")
                billing_profile = billing_rows[0]
                vault_key_id = billing_profile.get("vault_key_id")
                expected_encrypted_balance = billing_profile.get("encrypted_credit_balance")
                if not vault_key_id or not expected_encrypted_balance:
                    raise HTTPException(status_code=409, detail="Billing profile is incomplete.")
                decrypted_balance = await self.encryption_service.decrypt_with_user_key(
                    expected_encrypted_balance,
                    vault_key_id,
                )
                if decrypted_balance is None:
                    raise HTTPException(status_code=500, detail="Billing balance could not be decrypted.")
                current_credits = int(decrypted_balance)

            new_credits = int(current_credits) + credits_to_refund
            encrypted_new_credits, _ = await self.encryption_service.encrypt_with_user_key(
                plaintext=str(new_credits),
                key_id=vault_key_id,
            )
            refund_result = await SubChatOrchestrationService(self.directus_service).execute(
                "commit_personal_refund",
                {
                    "protocol_version": 1,
                    "refund_id": idempotency_key,
                    "user_id": user_id,
                    "hashed_user_id": user_id_hash,
                    "app_id": app_id,
                    "skill_id": skill_id,
                    "credits_to_refund": credits_to_refund,
                    "expected_encrypted_balance": expected_encrypted_balance,
                    "new_encrypted_balance": encrypted_new_credits,
                },
            )
            durable_refund_committed = True
            committed_balance = await self.encryption_service.decrypt_with_user_key(
                refund_result["encrypted_balance_after"],
                vault_key_id,
            )
            if committed_balance is None:
                raise HTTPException(status_code=500, detail="Committed refund balance could not be decrypted.")
            new_credits = int(committed_balance)
            await self.cache_service.set_billing_projection(
                user_id,
                credits=new_credits,
                encrypted_balance=refund_result["encrypted_balance_after"],
                vault_key_id=vault_key_id,
            )

            if refund_result.get("idempotent"):
                return

            if not await is_test_account_user(self.cache_service, self.directus_service, user_id, user):
                if self.server_stats_service:
                    await self.server_stats_service.increment_stat("credits_used", -credits_to_refund)
                    await self.server_stats_service.update_liability(credits_to_refund)
                await self.cache_service.increment_stat("credits_used", -credits_to_refund)
                await self.cache_service.update_liability(credits_to_refund)
            await self.websocket_manager.broadcast_to_user(
                user_id=user_id,
                message={"type": "user_credits_updated", "payload": {"credits": new_credits}},
            )
            logger.info(
                "[Refund] Refunded %s credits to user %s (%s/%s). Reason: %s",
                credits_to_refund,
                user_id[:8],
                app_id,
                skill_id,
                reason[:200],
            )
        except SubChatOrchestrationProtocolError as exc:
            if durable_refund_committed:
                logger.exception(
                    "Post-commit refund projection failed; durable refund remains committed: refund_id=%s",
                    idempotency_key,
                )
                return
            if exc.code == "stale_credit_balance" and _cas_retry_count < MAX_BALANCE_CAS_RETRIES:
                retry_delay = BALANCE_CAS_RETRY_BASE_SECONDS * (2 ** _cas_retry_count)
                await asyncio.sleep(retry_delay + random.uniform(0, retry_delay))
                return await self.refund_user_credits(
                    user_id=user_id,
                    credits_to_refund=credits_to_refund,
                    user_id_hash=user_id_hash,
                    app_id=app_id,
                    skill_id=skill_id,
                    idempotency_key=idempotency_key,
                    reason=reason,
                    _cas_retry_count=_cas_retry_count + 1,
                    _settlement_locked=True,
                    _force_balance_refresh=True,
                )
            raise HTTPException(status_code=exc.status_code, detail=exc.code) from exc
        except HTTPException:
            if durable_refund_committed:
                logger.exception(
                    "Post-commit refund projection failed; durable refund remains committed: refund_id=%s",
                    idempotency_key,
                )
                return
            raise
        except Exception as e:
            if durable_refund_committed:
                logger.exception(
                    "Post-commit refund projection failed; durable refund remains committed: refund_id=%s",
                    idempotency_key,
                )
                return
            logger.error(
                f"[Refund] Unexpected error refunding credits for user {user_id}: {e}",
                exc_info=True,
            )
            raise HTTPException(
                status_code=500,
                detail="An internal error occurred during credit refund.",
            )

    async def _check_and_trigger_low_balance_topup(
        self,
        user_id: str,
        user: Dict[str, Any],
        new_credits: int
    ) -> None:
        """
        Checks if low balance auto top-up should trigger and initiates it asynchronously.
        This method is fire-and-forget to not block the credit deduction.
        """
        try:
            # Check if feature is enabled and threshold is set
            if not user.get('auto_topup_low_balance_enabled', False):
                return

            # No charges while the account is safety-suspended
            from backend.shared.python_utils.image_safety.account_suspension import active_suspension
            if active_suspension(user) is not None:
                logger.info(f"Skipping low-balance auto top-up for suspended user {user_id[:8]}")
                return

            # Fixed threshold: always 100 credits (cannot be changed to simplify setup)
            # Enforce this even if database has a different value
            FIXED_THRESHOLD = 100
            threshold = user.get('auto_topup_low_balance_threshold')
            
            # If threshold is not set or is not 100, use the fixed value
            # This ensures consistency even if old data exists
            if threshold != FIXED_THRESHOLD:
                threshold = FIXED_THRESHOLD
                logger.debug(f"Using fixed threshold of {FIXED_THRESHOLD} credits for user {user_id} (stored value was {user.get('auto_topup_low_balance_threshold')})")

            # Check if balance is at or below threshold
            if new_credits > threshold:
                return

            logger.info(f"Low balance detected for user {user_id}: {new_credits} <= {threshold}. Triggering auto top-up.")

            # Trigger async top-up without blocking the current request.
            # We store a strong reference to prevent GC before completion and
            # attach a done callback so unhandled exceptions are logged rather
            # than silently dropped.  Tasks remove themselves when they finish.
            task = asyncio.create_task(
                self._trigger_low_balance_topup(user_id, user),
                name=f"auto_topup_{user_id[:8]}",
            )
            self._pending_topup_tasks.add(task)
            task.add_done_callback(self._pending_topup_tasks.discard)
            task.add_done_callback(
                lambda t: logger.error(
                    f"[BillingService] Auto top-up task for user {user_id[:8]} "
                    f"raised an unhandled exception: {t.exception()!r}",
                    exc_info=t.exception(),
                ) if not t.cancelled() and t.exception() else None
            )

        except Exception as e:
            # Log but don't raise - we don't want to fail the main credit deduction
            logger.error(f"Error checking low balance auto top-up for user {user_id}: {e}", exc_info=True)

    async def _trigger_low_balance_topup(
        self,
        user_id: str,
        user: Dict[str, Any]
    ) -> bool:
        """
        Triggers automatic credit purchase when balance falls below threshold.
        Runs asynchronously to not block the main credit deduction.

        Returns:
            True  — a Stripe charge was actually initiated and confirmed.
                    The caller should wait (asyncio.sleep) for the webhook to
                    add credits before re-checking the user's balance.
            False — no charge was attempted (cooldown, missing config, no email,
                    no payment method, etc.).  The caller must NOT wait.
        """
        try:
            # 1. Check cooldown period - but only if user now has sufficient credits
            # If they still have 0 credits, the previous auto top-up likely failed to add credits
            current_credits = user.get('credits', 0)
            last_triggered = await self._get_last_topup_timestamp(user)

            if last_triggered and (time.time() - last_triggered) < 3600:
                # If user has credits now, respect the cooldown
                if current_credits > 100:  # Above the auto top-up threshold
                    logger.info(f"Low balance auto top-up for user {user_id} on cooldown (last trigger: {int(time.time() - last_triggered)}s ago)")
                    return False
                else:
                    # If user still has insufficient credits, previous auto top-up likely failed
                    # Allow retry but with a shorter cooldown (5 minutes) to prevent spam
                    if (time.time() - last_triggered) < 300:  # 5 minutes
                        logger.info(f"Auto top-up retry for user {user_id} on short cooldown (last trigger: {int(time.time() - last_triggered)}s ago, waiting 5min)")
                        return False
                    else:
                        logger.info(f"Auto top-up retry for user {user_id} allowed - previous attempt may have failed to add credits")

            # 2. Get customer ID - required for payment method verification
            customer_id = user.get('stripe_customer_id')
            if not customer_id:
                logger.warning(f"No Stripe customer ID found for user {user_id} auto top-up. Feature may not be configured properly.")
                return False

            # 3. Decrypt payment method
            logger.debug(f"Decrypting payment method for user {user_id} auto top-up")
            payment_method_id = await self._get_decrypted_payment_method(user)
            if not payment_method_id:
                logger.warning(f"No payment method found for user {user_id} auto top-up. Feature may not be configured properly.")
                return False
            logger.debug(f"Successfully decrypted payment method for user {user_id}: pm_****{payment_method_id[-4:]}")

            # 4. Get configuration
            credits_amount = user.get('auto_topup_low_balance_amount')
            if not credits_amount or credits_amount <= 0:
                logger.warning(f"Invalid credits amount for user {user_id} auto top-up: {credits_amount}")
                return False

            currency = user.get('auto_topup_low_balance_currency', 'eur').lower()

            # 5. Get pricing info from config
            price_data = await self._get_price_for_tier(credits_amount, currency)
            if not price_data:
                logger.error(f"No pricing found for {credits_amount} credits in {currency} for user {user_id}")
                return False

            # 6. Get decrypted email for receipt
            logger.debug(f"Decrypting email for user {user_id} auto top-up")
            email = await self._get_decrypted_email(user)
            logger.debug(f"Email decryption result for user {user_id}: {'success' if email else 'failed/empty'}")
            if not email:
                logger.warning(f"No email found for user {user_id} auto top-up — skipping to avoid Stripe InvalidRequestError.")
                return False

            # 7. Create PaymentIntent using existing payment service
            # Initialize SecretsManager with cache service
            from backend.core.api.app.utils.secrets_manager import SecretsManager
            from backend.core.api.app.services.payment.payment_service import PaymentService
            import os
            
            secrets_manager = SecretsManager(cache_service=self.cache_service)
            await secrets_manager.initialize()
            
            # Determine if production or sandbox environment
            is_production = os.getenv('ENVIRONMENT', 'development') == 'production'
            
            # Create and initialize PaymentService
            payment_service = PaymentService(secrets_manager=secrets_manager)
            await payment_service.initialize(is_production=is_production)

            # Create order with correct parameters
            # PaymentService.create_order expects: (amount, currency, email, credits_amount, customer_id)
            order_result = await payment_service.create_order(
                amount=price_data['amount'],  # Amount in cents from pricing config
                currency=currency,
                email=email,
                credits_amount=credits_amount,
                customer_id=customer_id  # Required for auto top-up with saved payment method
            )

            if not order_result or not order_result.get('client_secret'):
                logger.error(f"Failed to create payment intent for user {user_id} auto top-up")
                return False

            # Cache the order for webhook processing (critical for credit addition)
            payment_intent_id = order_result['id']
            from backend.core.api.app.services.billing_profile_service import BillingProfileService
            await BillingProfileService(self.directus_service, self.encryption_service).save_order_context(
                order_id=payment_intent_id, owner_kind="personal", owner_id=user_id, actor_user_id=user_id,
                credits_amount=credits_amount, currency=currency, provider="stripe",
                vault_key_id=user["vault_key_id"], email_encryption_key=None, buyer_address=None,
            )
            cache_success = await self.cache_service.set_order(
                order_id=payment_intent_id,
                user_id=user_id,
                credits_amount=credits_amount,
                currency=currency,
                status="auto_topup_pending",
                is_auto_topup=True  # Flag to indicate this is auto top-up (no client email key)
            )

            if not cache_success:
                logger.error(f"Failed to cache auto top-up order {payment_intent_id} for user {user_id}. Webhook processing will fail.")
                return False

            # 8. Validate payment method belongs to customer and confirm payment
            import stripe
            stripe.api_key = await self._get_stripe_api_key()

            try:
                # Verify payment method belongs to customer (same validation as in payments.py)
                payment_method = stripe.PaymentMethod.retrieve(payment_method_id)
                if payment_method.customer != customer_id:
                    logger.error(f"Payment method {payment_method_id} does not belong to customer {customer_id} for user {user_id}")
                    return False

                # Use 'id' field from order_result (PaymentIntent ID)
                # Include return_url for automatic payment methods that might redirect
                confirmed_intent = stripe.PaymentIntent.confirm(
                    order_result['id'],
                    payment_method=payment_method_id,
                    return_url="https://app.openmates.com/billing/return"  # Dummy URL for auto top-up (not used)
                )

                logger.info(f"Auto top-up payment confirmed for user {user_id}: {credits_amount} credits, Payment Intent: {confirmed_intent.id}")

                # Update cached order status to completed so webhook can process it
                await self.cache_service.update_order_status(payment_intent_id, "auto_topup_confirmed")

            except stripe.error.StripeError as e:
                logger.error(f"Stripe error confirming auto top-up payment for user {user_id}: {e.user_message}", exc_info=True)
                # Update cached order status to failed
                await self.cache_service.update_order_status(payment_intent_id, "auto_topup_failed")
                return False

            # 9. Update last triggered timestamp
            await self._update_last_topup_timestamp(user_id)

            logger.info(f"✅ Auto top-up successfully triggered for user {user_id}: {credits_amount} credits via {currency.upper()}")

            # Charge was successfully initiated — caller should wait for webhook to add credits
            return True

        except Exception as e:
            logger.error(f"❌ Auto top-up failed for user {user_id}: {e}", exc_info=True)
            # Don't raise - this is a background operation
            return False

    async def _get_last_topup_timestamp(self, user: Dict[str, Any]) -> Optional[float]:
        """
        Retrieves the last auto top-up timestamp.
        Checks cache first (plaintext float), falls back to decrypting from Directus if needed.
        Returns timestamp as float (Unix time) or None if not set.
        """
        try:
            # Check cache first (stored as float)
            cached_timestamp = user.get('auto_topup_last_triggered')
            if cached_timestamp is not None:
                return float(cached_timestamp)

            # Fallback: decrypt from encrypted field if not in cache
            encrypted_timestamp = user.get('encrypted_auto_topup_last_triggered')
            if not encrypted_timestamp:
                return None

            try:
                decrypted_timestamp = await self.encryption_service.decrypt_with_user_key(
                    ciphertext=encrypted_timestamp,
                    key_id=user['vault_key_id']
                )

                # Store in cache for next time
                timestamp_float = float(decrypted_timestamp)
                user['auto_topup_last_triggered'] = timestamp_float

                return timestamp_float
            except Exception as vault_error:
                logger.warning(f"Failed to decrypt auto_topup_last_triggered, treating as not set: {vault_error}")
                # Return None to indicate no timestamp available, which allows auto top-up to proceed
                return None
        except Exception as e:
            logger.warning(f"Error getting last topup timestamp: {e}")
            return None

    async def _update_last_topup_timestamp(self, user_id: str) -> None:
        """
        Updates the last auto top-up timestamp to current time.
        Follows cache-first pattern: update cache, then Directus.
        Cache stores plaintext timestamp (float), Directus stores encrypted.
        """
        try:
            # Get user from cache
            user = await self.cache_service.get_user_by_id(user_id)
            if not user:
                logger.error(f"User {user_id} not found when updating topup timestamp")
                return

            # Current timestamp
            current_time = time.time()

            # 1. Update cache first (store as float in cache)
            user['auto_topup_last_triggered'] = current_time
            await self.cache_service.set_user(user, user_id=user_id)

            # 2. Encrypt timestamp for Directus
            encrypted_timestamp_tuple = await self.encryption_service.encrypt_with_user_key(
                plaintext=str(current_time),
                key_id=user['vault_key_id']
            )
            encrypted_timestamp = encrypted_timestamp_tuple[0]

            # 3. Update Directus
            await self.directus_service.update_user(
                user_id,
                {"encrypted_auto_topup_last_triggered": encrypted_timestamp}
            )

            logger.debug(f"Updated last topup timestamp for user {user_id}: {current_time}")

        except Exception as e:
            logger.error(f"Error updating last topup timestamp for user {user_id}: {e}", exc_info=True)

    async def _get_decrypted_payment_method(self, user: Dict[str, Any]) -> Optional[str]:
        """
        Decrypts and returns the saved payment method ID.
        Returns None if not found or decryption fails.
        """
        try:
            encrypted_pm = user.get('encrypted_payment_method_id')
            if not encrypted_pm:
                return None

            decrypted_pm = await self.encryption_service.decrypt_with_user_key(
                ciphertext=encrypted_pm,
                key_id=user['vault_key_id']
            )

            return decrypted_pm
        except Exception as e:
            logger.error(f"Error decrypting payment method: {e}", exc_info=True)
            return None

    async def _get_decrypted_email(self, user: Dict[str, Any]) -> str:
        """
        Decrypts and returns user email for receipts.
        For auto top-up, uses server-encrypted email field.
        Returns empty string if decryption fails.
        """
        try:
            # First try auto top-up specific email (server-encrypted)
            encrypted_email_auto_topup = user.get('encrypted_email_auto_topup')
            if encrypted_email_auto_topup:
                try:
                    decrypted_email = await self.encryption_service.decrypt_with_user_key(
                        ciphertext=encrypted_email_auto_topup,
                        key_id=user['vault_key_id']
                    )
                    if decrypted_email:
                        logger.debug("Successfully decrypted auto top-up email")
                        return decrypted_email
                    logger.warning("Vault decryption returned empty for auto top-up email")
                except Exception as auto_email_error:
                    logger.warning(f"Failed to decrypt auto top-up email, falling back to regular email: {auto_email_error}")
            return ""
        except Exception as e:
            logger.warning(f"Error decrypting email: {e}")
            return ""

    async def _get_price_for_tier(self, credits_amount: int, currency: str) -> Optional[Dict[str, Any]]:
        """
        Gets price information for a credit tier from pricing config.
        Returns dict with 'amount' (in cents) and 'currency', or None if not found.
        """
        try:
            # Import pricing config
            import yaml
            import os

            # Try absolute path first (Docker standard)
            pricing_file = "/shared/config/pricing.yml"
            
            if not os.path.exists(pricing_file):
                # Fallback to relative path (local development)
                pricing_file = os.path.join(
                    os.path.dirname(__file__),
                    '../../../../../shared/config/pricing.yml'
                )

            logger.debug(f"Loading pricing config from: {pricing_file}")
            with open(pricing_file, 'r') as f:
                pricing_config = yaml.safe_load(f)

            # Find matching tier
            for tier in pricing_config.get('pricingTiers', []):
                if tier.get('credits') == credits_amount:
                    price = tier.get('price', {}).get(currency)
                    if price is not None:
                        # Convert to cents (Stripe expects smallest currency unit).
                        # EUR and USD are the only currencies used with Stripe.
                        amount_cents = int(price * 100)

                        return {
                            'amount': amount_cents,
                            'currency': currency
                        }

            logger.warning(f"No pricing found for {credits_amount} credits in {currency}")
            return None

        except Exception as e:
            logger.error(f"Error loading pricing config: {e}", exc_info=True)
            return None

    async def _get_stripe_api_key(self) -> str:
        """
        Gets Stripe API key from secrets manager.
        This is a simplified version - in production you'd use the StripeService.
        """
        try:
            from backend.core.api.app.utils.secrets_manager import SecretsManager
            secrets_manager = SecretsManager()

            # Determine if production or sandbox
            import os
            is_production = os.getenv('ENVIRONMENT', 'development') == 'production'

            key_suffix = "production_secret_key" if is_production else "sandbox_secret_key"
            secret_path = "kv/data/providers/stripe"

            api_key = await secrets_manager.get_secret(
                secret_path=secret_path,
                secret_key=key_suffix
            )

            if not api_key:
                raise ValueError("Stripe API key not found in vault")

            return api_key

        except Exception as e:
            logger.error(f"Error getting Stripe API key: {e}", exc_info=True)
            raise
