"""Use the encrypted wallet's existing reservation for a warm live speech track."""
from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
from typing import Any
from uuid import uuid4

from backend.apps.audio.pricing import calculate_assistant_response_speech_credits
from backend.core.api.app.services.billing_service import BillingService
from backend.core.api.app.services.sub_chat_orchestration_service import SubChatOrchestrationService
from backend.shared.providers.elevenlabs.realtime import ELEVENLABS_REALTIME_MODEL

# Fast-call prose is capped at 440 characters. Leave room for short work
# notices and segment separators without reserving the ordinary long-form cap.
_WARM_SPEECH_CHARACTERS = 1_024


@dataclass
class CallSpeechCredit:
    key: str
    quoted_credits: int
    owner_hash: str
    directus: Any
    durable_usage: bool = False

    @classmethod
    async def reserve(cls, *, user_id: str, call_id: str, cache: Any, encryption: Any,
                      directus: Any) -> CallSpeechCredit | None:
        owner_hash = sha256(user_id.encode()).hexdigest()
        key = f"voice-call:{call_id}:speech:{uuid4().hex}"
        quote = calculate_assistant_response_speech_credits(
            submitted_characters=_WARM_SPEECH_CHARACTERS, model=ELEVENLABS_REALTIME_MODEL,
        )
        result = await BillingService(
            cache_service=cache, encryption_service=encryption, directus_service=directus,
        ).reserve_user_credits(
            user_id=user_id, user_id_hash=owner_hash, charge_id=key, quoted_credits=quote,
            app_id="assistant_response_speech", skill_id="segment",
        )
        if result.get("state") == "skipped":
            return None
        if result.get("state") != "reserved" or result.get("quoted_credits") != quote:
            raise RuntimeError("Warm speech credit reservation unavailable")
        return cls(key, quote, owner_hash, directus)

    async def release_unused(self) -> None:
        if self.durable_usage:
            return
        await SubChatOrchestrationService(self.directus).execute("release_billing_reservation", {
            "protocol_version": 1, "charge_id": self.key, "subject_kind": "personal",
            "subject_hash": self.owner_hash, "actor_user_hash": self.owner_hash,
            "reason": "cancelled_before_dispatch",
        })
