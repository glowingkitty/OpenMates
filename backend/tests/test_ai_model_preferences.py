# backend/tests/test_ai_model_preferences.py
#
# Contract tests for authenticated owner-scoped AI tier model defaults.
# They require a partial update to preserve the three independent selections,
# including the most-demanding tier, without cross-owner or multi-value state.
# Product implementation belongs to backend/core/api/app/routes/settings.py.

from backend.core.api.app.schemas.settings import AiModelDefaultsRequest


# contract-test: direct surface=rest_api assertions=ai-model-routing.preferences.exclusive-tier-defaults
def test_owner_can_set_exactly_one_value_for_each_of_three_tiers() -> None:
    """The owner default transport must retain one independent scalar per tier."""

    request = AiModelDefaultsRequest(
        default_ai_model_simple="google/gemini-3.5-flash-lite",
        default_ai_model_complex="google/gemini-3.7-flash",
        default_ai_model_most_demanding="google/gemini-3.7-flash-high",
    )

    assert request.model_fields_set == {
        "default_ai_model_simple",
        "default_ai_model_complex",
        "default_ai_model_most_demanding",
    }
    assert request.default_ai_model_simple == "google/gemini-3.5-flash-lite"
    assert request.default_ai_model_complex == "google/gemini-3.7-flash"
    assert request.default_ai_model_most_demanding == "google/gemini-3.7-flash-high"


# contract-test: direct surface=rest_api assertions=ai-model-routing.preferences.exclusive-tier-defaults
def test_most_demanding_update_is_owner_scoped_and_does_not_replace_other_tiers() -> None:
    """A partial owner update replaces only that owner's one tier selection."""

    request_data = AiModelDefaultsRequest(
        default_ai_model_most_demanding="google/gemini-3.7-flash-high",
    )

    assert request_data.model_fields_set == {"default_ai_model_most_demanding"}
    assert request_data.default_ai_model_most_demanding == "google/gemini-3.7-flash-high"


# contract-test: direct surface=rest_api assertions=ai-model-routing.preferences.exclusive-tier-defaults
def test_owner_can_reset_most_demanding_preference_to_auto() -> None:
    """Null is the exclusive Auto selection, rather than an unavailable exact model."""

    request_data = AiModelDefaultsRequest(default_ai_model_most_demanding=None)

    assert request_data.model_fields_set == {"default_ai_model_most_demanding"}
    assert request_data.default_ai_model_most_demanding is None


# contract-test: supporting surface=rest_api assertions=ai-model-routing.preferences.exclusive-tier-defaults
async def test_tier_default_writes_reject_retired_and_non_chat_models_before_storage(monkeypatch) -> None:
    import inspect
    from pathlib import Path
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    import pytest
    import yaml
    from fastapi import HTTPException
    from backend.core.api.app.routes import settings

    providers = Path(__file__).resolve().parents[1] / "providers"
    models = {
        f"{provider}/{model['id']}": model
        for provider in ("anthropic", "openai")
        for model in yaml.safe_load((providers / f"{provider}.yml").read_text())["models"]
    }
    monkeypatch.setattr(settings.config_manager, "get_model_pricing", lambda provider, model: models.get(f"{provider}/{model}"))
    directus = SimpleNamespace(update_user=AsyncMock(return_value=True))
    cache = SimpleNamespace(update_user=AsyncMock(return_value=True))
    handler = inspect.unwrap(settings.update_ai_model_defaults)
    for model in ("anthropic/claude-opus-4-1-20250805", "openai/gpt-5-chat-latest", "openai/gpt-image-2"):
        with pytest.raises(HTTPException) as error:
            await handler(
                request=SimpleNamespace(), request_data=AiModelDefaultsRequest(default_ai_model_simple=model),
                current_user=SimpleNamespace(id="owner"), directus_service=directus, cache_service=cache,
            )
        assert error.value.status_code == 400
    directus.update_user.assert_not_awaited()
    cache.update_user.assert_not_awaited()

    for model in ("anthropic/claude-haiku-5-5", "anthropic/claude-sonnet-5-5", "openai/gpt-6.1-sol", "anthropic/claude-opus-4-8", "openai/gpt-6-sol", None):
        response = await handler(
            request=SimpleNamespace(), request_data=AiModelDefaultsRequest(default_ai_model_simple=model),
            current_user=SimpleNamespace(id="owner"), directus_service=directus, cache_service=cache,
        )
        assert response.success
        directus.update_user.assert_awaited_with("owner", {"default_ai_model_simple": model})
        cache.update_user.assert_awaited_with("owner", {"default_ai_model_simple": model})


# contract-test: direct surface=rest_api assertions=ai-model-routing.preferences.voice-call-model
async def test_voice_call_model_accepts_call_models_and_rejects_others() -> None:
    """Only null or a model that passed the call questions is stored; omitting keeps it."""

    import inspect
    from types import SimpleNamespace
    from unittest.mock import AsyncMock

    import pytest
    from fastapi import HTTPException
    from backend.core.api.app.routes import settings
    from backend.shared.python_utils.fast_voice_settings import CALL_MODELS

    directus = SimpleNamespace(update_user=AsyncMock(return_value=True))
    cache = SimpleNamespace(update_user=AsyncMock(return_value=True))
    handler = inspect.unwrap(settings.update_ai_model_defaults)

    async def call(**fields):
        return await handler(
            request=SimpleNamespace(), request_data=AiModelDefaultsRequest(**fields),
            current_user=SimpleNamespace(id="owner"), directus_service=directus, cache_service=cache,
        )

    for model in (*CALL_MODELS, None):
        assert (await call(default_ai_model_voice_call=model)).success
        directus.update_user.assert_awaited_with("owner", {"default_ai_model_voice_call": model})
        cache.update_user.assert_awaited_with("owner", {"default_ai_model_voice_call": model})

    directus.update_user.reset_mock()
    cache.update_user.reset_mock()
    with pytest.raises(HTTPException) as error:
        await call(default_ai_model_voice_call="openai/gpt-5-chat-latest")
    assert error.value.status_code == 400
    directus.update_user.assert_not_awaited()
    cache.update_user.assert_not_awaited()

    # A request without the field never touches the stored voice-call model.
    assert "default_ai_model_voice_call" not in AiModelDefaultsRequest(default_ai_model_simple=None).model_fields_set
    await call(default_ai_model_simple=None)
    directus.update_user.assert_awaited_with("owner", {"default_ai_model_simple": None})


# contract-test: direct surface=rest_api assertions=ai-model-routing.preferences.voice-call-model
def test_call_model_candidates_put_the_choice_first_and_ignore_unknown() -> None:
    """The chosen model leads, the rest follow in order; unknown or empty gives the default order."""

    from backend.shared.python_utils.fast_voice_settings import CALL_MODELS, call_model_candidates

    assert call_model_candidates(None) == list(CALL_MODELS)
    assert call_model_candidates("unknown/model") == list(CALL_MODELS)
    assert call_model_candidates(CALL_MODELS[0]) == list(CALL_MODELS)
    assert call_model_candidates(CALL_MODELS[1]) == [CALL_MODELS[1], CALL_MODELS[0]]
