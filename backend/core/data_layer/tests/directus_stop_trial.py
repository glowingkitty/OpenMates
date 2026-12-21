"""Use the migrated Python adapters after CI stops the Directus container."""

import asyncio
from contextlib import AsyncExitStack
from datetime import datetime, timezone
import os
from types import SimpleNamespace

from backend.core.api.app.services.directus.analytics_methods import (
    AnalyticsMethods,
    create_analytics_reader,
    create_analytics_writer,
)
from backend.core.api.app.services.directus.app_analytics_rollup_methods import (
    AppAnalyticsRollupMethods,
    create_analytics_rollup_writer,
)
from backend.core.api.app.services.directus.chat_model_preference_methods import (
    ChatModelPreferenceMethods,
    create_chat_preference_reader,
    create_chat_preference_writer,
    hash_user_id,
)
from backend.core.api.app.services.chat_recovery_service import (
    ChatRecoveryService,
    create_chat_cleanup_writer,
    create_personal_chat_draft_writer,
)
from backend.core.api.app.services.directus.health_event_methods import (
    HealthEventMethods,
    create_health_event_reader,
    create_health_event_writer,
)
from backend.core.api.app.services.directus.onboarding_usecase_methods import (
    OnboardingUsecaseMethods,
    create_onboarding_usecase_writer,
)
from backend.core.api.app.services.directus.upload_image_index_methods import (
    UploadImageIndexMethods,
    create_upload_image_index_reader,
)
from backend.core.api.app.services.inspiration_data_client import (
    create_inspiration_data_client,
    create_inspiration_pool_writer,
    create_inspiration_write_client,
    create_user_inspirations_open_writer,
    create_user_inspirations_reader,
    create_user_inspirations_writer,
)

from adapter_fixture import load_adapter
from chat_preferences_parity import CHAT as PREFERENCE_CHAT, OWNER as PREFERENCE_OWNER
from chat_preferences_parity import STOP_VOICE_CHAT, VOICE_ATTEMPT
from upload_image_index_parity import IMAGE as UPLOAD_IMAGE, OWNER as UPLOAD_OWNER


async def stop_trial() -> None:
    """Prove switched reads and writes have no Directus connection dependency."""
    for switch in (
        "INSPIRATION_DEFAULTS", "INSPIRATION_DEFAULTS_WRITE", "INSPIRATION_POOL_WRITE",
        "USER_INSPIRATIONS_READ", "USER_INSPIRATIONS_OPEN", "USER_INSPIRATIONS_WRITE",
        "HEALTH_EVENTS_READ", "HEALTH_EVENTS_WRITE", "ONBOARDING_WRITE",
        "ANALYTICS_READ", "ANALYTICS_WRITE", "ANALYTICS_ROLLUP",
        "CHAT_PREFERENCES_READ", "UPLOAD_IMAGE_INDEX",
        "CHAT_PREFERENCES_WRITE", "CHAT_CLEANUP", "PERSONAL_CHAT_DRAFT",
    ):
        os.environ[f"OPENMATES_{switch}_BACKEND"] = "rust"

    async with AsyncExitStack() as stack:
        async def open_client(factory):
            client = factory()
            assert client is not None
            return await stack.enter_async_context(client)

        reader = await open_client(create_inspiration_data_client)
        defaults = load_adapter("daily_inspiration_defaults", "DailyInspirationDefaultsMethods")(
            None, reader, await open_client(create_inspiration_write_client),
        )
        pool = load_adapter("daily_inspiration_pool", "DailyInspirationPoolMethods")(
            None, reader, pool_writer=await open_client(create_inspiration_pool_writer),
        )
        candidate = await pool.add_to_pool(
            youtube_id=None, language="en", phrase="Why do leaves change color?", title="Autumn leaves",
            assistant_response="Day length changes how leaves produce pigments.",
            category="general_knowledge", content_type="wiki",
        )
        assert candidate is not None
        date = "2026-02-02"
        assert await defaults.set_defaults_for_date(date, "en", [candidate]) == 1
        selected = await defaults.get_defaults_for_date(date, "en")
        assert len(selected) == 1 and selected[0]["pool_entry_id"] == candidate["id"]
        print("Public inspiration: published one candidate and read its curated default.")

        user = load_adapter("user_daily_inspiration", "UserDailyInspirationMethods")(
            None, await open_client(create_user_inspirations_reader),
            await open_client(create_user_inspirations_open_writer),
            await open_client(create_user_inspirations_writer),
        )
        owner = "isolated-cms-stop-fixture"
        inspiration_id = "bbbbbbbb-4444-4000-8000-000000000001"
        ciphertext = "synthetic-opaque-cutover-fixture=="
        result = await user.upsert_inspiration(owner, {
            "daily_inspiration_id": inspiration_id, "encrypted_phrase": ciphertext, "content_type": "wiki",
        })
        assert result is not None
        assert not await user.mark_opened("isolated-other-owner", inspiration_id)
        assert await user.mark_opened(owner, inspiration_id, "example-chat")
        personal = await user.get_user_inspirations(owner)
        assert len(personal) == 1
        assert personal[0]["encrypted_phrase"] == ciphertext and personal[0]["is_opened"] is True
        assert await user.get_user_inspirations("isolated-other-owner") == []
        print("Personal inspiration: preserved opaque content and updated only the owner's opened state.")

        health = HealthEventMethods(
            None, await open_client(create_health_event_reader), await open_client(create_health_event_writer),
        )
        assert await health.record_health_event("app", "cutover-fixture", None, "healthy")
        prior = await health.get_last_status("app", "cutover-fixture")
        assert prior is not None and prior["new_status"] == "healthy"
        print("Operational health: stored and read a transition.")

        now = datetime.now(timezone.utc)
        onboarding = OnboardingUsecaseMethods(None, await open_client(create_onboarding_usecase_writer))
        assert await onboarding.record("Plan a weekly cooking schedule.", "en", int(now.timestamp()))
        analytics = AnalyticsMethods(
            None, await open_client(create_analytics_reader), await open_client(create_analytics_writer),
        )
        assert await analytics.create_analytics_entry("notes", "fixture", timestamp=int(now.timestamp()))
        assert any(row["app_id"] == "notes" for row in await analytics.get_most_used_apps_last_30_days())
        rollup = AppAnalyticsRollupMethods(None, await open_client(create_analytics_rollup_writer))
        counts = await rollup.aggregate_day(now.date().isoformat())
        assert counts["events"] >= 1 and counts["aggregated"] >= 1
        print("Anonymous data: accepted feedback, ranked an app event and committed its UTC rollup.")

        preferences = ChatModelPreferenceMethods(None, await open_client(create_chat_preference_reader))
        saved = await preferences.get_preference(PREFERENCE_OWNER, PREFERENCE_CHAT)
        assert saved is not None and saved["preference_v"] == 1
        assert await preferences.get_preference("isolated-other-owner", PREFERENCE_CHAT) is None
        uploads = UploadImageIndexMethods(None, await open_client(create_upload_image_index_reader))
        assert await uploads.is_owned_image(embed_id=UPLOAD_IMAGE, user_id=UPLOAD_OWNER)
        assert not await uploads.is_owned_image(embed_id=UPLOAD_IMAGE, user_id="isolated-other-owner")
        print("Private reads: restored an owner-scoped chat preference and classified an owned image.")

        cleanup = SimpleNamespace(
            _chat_cleanup_writer=await open_client(create_chat_cleanup_writer),
            _personal_chat_draft_writer=await open_client(create_personal_chat_draft_writer),
        )
        preferences = ChatModelPreferenceMethods(
            cleanup, await open_client(create_chat_preference_reader),
            await open_client(create_chat_preference_writer),
        )
        new_chat = "bbbbbbbb-7777-4000-8000-000000000022"
        stored = await preferences.upsert_preference(
            user_id=PREFERENCE_OWNER, chat_id=new_chat, expected_preference_v=0,
            encrypted_selected_ai_model=saved["encrypted_selected_ai_model"],
        )
        assert stored["preference_v"] == 1
        assert await preferences.get_preference(PREFERENCE_OWNER, new_chat) == stored
        print("Private writes: disqualified empty-call cleanup and saved an encrypted preference.")  # sensitive-logging: allow - constant text and status only

        recovery = ChatRecoveryService(cleanup)
        shell = await recovery.register_personal_chat_draft(
            hashed_user_id=hash_user_id(PREFERENCE_OWNER), chat_id=STOP_VOICE_CHAT,
            encrypted_chat_key="opaque-cutover-wrapped-key==", created_at=int(now.timestamp()),
            cleanup_attempt_id=VOICE_ATTEMPT,
        )
        assert shell == {"chat_id": STOP_VOICE_CHAT, "created": True, "cleanup_attempt_id": VOICE_ATTEMPT}
        operation = "update_call_cleanup_candidate"
        request = {
            "protocol_version": 1, "hashed_user_id": hash_user_id(PREFERENCE_OWNER),
            "chat_id": STOP_VOICE_CHAT, "cleanup_attempt_id": VOICE_ATTEMPT, "call_id": "c" * 32,
        }
        assert await recovery.execute(operation, {**request, "mode": "start"}) == {"eligible": True}
        assert await recovery.execute(operation, {
            **request, "mode": "finish", "ready_exposed": False,
        }) == {"eligible": True}
        print("Voice cleanup bookkeeping: registered a key shell, bound a call and recorded its finish before Ready.")


if __name__ == "__main__":
    asyncio.run(stop_trial())
