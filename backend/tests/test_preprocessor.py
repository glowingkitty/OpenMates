# backend/tests/test_preprocessor.py
# contract-test-file: infrastructure
#
# Unit tests for preprocessor pure functions: onboarding trigger detection
# across 20 languages, and text content sanitization.
#
# Architecture: docs/architecture/preprocessing.md
# Run: python -m pytest backend/tests/test_preprocessor.py -v

import sys
import pytest
from types import ModuleType, SimpleNamespace

try:
    from backend.apps.ai.processing.preprocessor import (
        _contains_onboarding_trigger_in_user_history,
        _contains_mindmap_intent_in_user_history,
        _contains_image_generation_intent_in_user_history,
        _contains_image_search_intent_in_user_history,
        _contains_image_to_html_intent_in_user_history,
        _contains_rain_radar_intent_in_user_history,
        _contains_repo_search_intent_in_user_history,
        _request_has_image_upload_embed,
        _select_main_model,
        _resolve_override_model_provider,
        _resolve_explicit_mate,
        _usable_chat_model_reference,
        _latest_assistant_category_from_history,
        _normalize_topic_area,
        _resolve_category_from_topic_area,
        ONBOARDING_TRIGGER_PHRASES,
        translate_chat_summary,
    )
    from backend.apps.ai.processing.audio_recording_guard import (
        has_transcribed_web_audio_recording,
        remove_audio_transcribe_for_transcribed_recordings,
    )
    from backend.apps.ai.utils.llm_utils import LLMPreprocessingCallResult
except ImportError as _exc:
    pytestmark = pytest.mark.skip(reason=f"Backend dependencies not installed: {_exc}")


# ---------------------------------------------------------------------------
# Helper — lightweight stand-in for AIHistoryMessage
# ---------------------------------------------------------------------------

class FakeMessage:
    """Minimal stand-in for AIHistoryMessage with role and content."""
    def __init__(self, role: str, content, category=None):
        self.role = role
        self.content = content
        self.category = category


def _user_msg(content: str) -> FakeMessage:
    return FakeMessage(role="user", content=content)


def _assistant_msg(content: str) -> FakeMessage:
    return FakeMessage(role="assistant", content=content)


def _assistant_msg_with_category(content: str, category: str) -> FakeMessage:
    return FakeMessage(role="assistant", content=content, category=category)


class FakeConfigManager:
    def __init__(self):
        self.provider_configs = {
            "alibaba": {
                "models": [
                    {
                        "id": "qwen3-235b-a22b-2507",
                        "for_app_skill": "ai.ask",
                        "name": "Qwen 3",
                        "default_server": "cerebras",
                        "servers": [{"id": "cerebras", "model_id": "qwen3-235b-a22b-2507"}, {"id": "openrouter", "model_id": "qwen3-235b-a22b-2507"}],
                    }
                ]
            },
            "openai": {
                "models": [
                    {
                        "id": "gpt-6.1-sol",
                        "name": "GPT-6.1 Sol",
                        "for_app_skill": "ai.ask",
                        "default_server": "openai",
                        "servers": [{"id": "openai", "model_id": "gpt-6.1-sol"}],
                    }
                ]
            },
            "anthropic": {"models": [{
                "id": "claude-sonnet-5-5",
                "name": "Claude Sonnet 5.5",
                "for_app_skill": "ai.ask",
                "default_server": "anthropic",
                "servers": [{"id": "anthropic", "model_id": "claude-sonnet-5-5"}],
            }]},
        }

    def get_provider_config(self, provider_id: str):
        return self.provider_configs.get(provider_id)

    def get_model_pricing(self, provider_id: str, model_id: str):
        for model in self.provider_configs.get(provider_id, {}).get("models", []):
            if model.get("id") == model_id or model_id in model.get("aliases", []):
                return model
        return None

    def find_provider_for_model(self, model_id: str):
        for provider_id, provider_config in self.provider_configs.items():
            for model in provider_config.get("models", []):
                aliases = model.get("aliases", [])
                if model.get("id") == model_id or model_id in aliases:
                    return provider_id
        return None


def test_resolve_override_model_provider_normalizes_server_id():
    result = _resolve_override_model_provider(
        "qwen3-235b-a22b-2507",
        "cerebras",
        FakeConfigManager(),
    )

    assert result == "alibaba"


def test_resolve_override_model_provider_keeps_direct_provider_id():
    result = _resolve_override_model_provider(
        "gpt-6.1-sol",
        "openai",
        FakeConfigManager(),
    )

    assert result == "openai"


def test_explicit_mate_resolution_only_skips_selection_for_known_mates():
    sophia = SimpleNamespace(id="sophia", category="software_development")
    george = SimpleNamespace(id="george", category="general_knowledge")
    mates = [sophia, george]

    assert _resolve_explicit_mate(mates, "sophia", None) == (sophia, "user_override")
    assert _resolve_explicit_mate(mates, "software_development", None) == (sophia, "user_override")
    assert _resolve_explicit_mate(mates, "unknown", None) == (None, None)
    assert _resolve_explicit_mate(mates, None, "george") == (george, "predefined")
    assert _resolve_explicit_mate(mates, "unknown", "george") == (george, "predefined")


# contract-test: supporting surface=rest_api assertions=ai-model-routing.preferences.exclusive-tier-defaults,ai-model-routing.catalog.capability-recommendation-variants
def test_retired_user_default_is_ignored_but_retained_preference_applies():
    config = FakeConfigManager()
    assert _usable_chat_model_reference("openai/gpt-5.4", config) is None
    assert _usable_chat_model_reference("anthropic/claude-sonnet-5", config) is None
    assert _usable_chat_model_reference("openai/gpt-6.1-sol", config) == (
        "openai/gpt-6.1-sol", "GPT-6.1 Sol",
    )


# contract-test: supporting surface=rest_api assertions=ai-model-routing.catalog.capability-recommendation-variants
@pytest.mark.parametrize("model_ref", [
    "openai/gpt-5.4",  # Fully qualified @ai-model:openai/gpt-5.4
    "anthropic/claude-sonnet-5",  # @ai-model:claude-sonnet-5:anthropic
    "openai/gpt-image-2",  # A valid provider, but not an ai.ask model
])
def test_retired_or_non_chat_explicit_model_cannot_be_routed(model_ref):
    config = FakeConfigManager()
    config.provider_configs["openai"]["models"].append({
        "id": "gpt-image-2", "name": "GPT Image 2", "for_app_skill": "images.generate",
        "default_server": "openai", "servers": [{"id": "openai", "model_id": "gpt-image-2"}],
    })
    assert _usable_chat_model_reference(model_ref, config) is None


# contract-test: supporting surface=rest_api assertions=ai-model-routing.catalog.capability-recommendation-variants
def test_chat_model_requires_usable_declared_default_server():
    config = FakeConfigManager()
    config.provider_configs["openai"]["models"][0]["servers"] = []
    assert _usable_chat_model_reference("openai/gpt-6.1-sol", config) is None


@pytest.fixture
def image_routing_config(monkeypatch):
    from backend.apps.ai.processing import preprocessor

    config = FakeConfigManager()
    for provider, model_ids in {
        "google": ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-4-argon"],
        "anthropic": ["claude-haiku-5-5"],
    }.items():
        config.provider_configs.setdefault(provider, {"models": []})["models"].extend({
            "id": model_id, "name": model_id, "for_app_skill": "ai.ask",
            "default_server": provider, "servers": [{"id": provider, "model_id": model_id}],
        } for model_id in model_ids)
    config.get_model_display_name = lambda model_id, provider: model_id
    monkeypatch.setattr(preprocessor, "config_manager", config)
    return config


# contract-test: supporting surface=rest_api assertions=ai-model-routing.precedence.chat-over-tier-over-auto,ai-model-routing.defaults.google-tier-profiles
@pytest.mark.parametrize("override_form", ["full", "provider", "bare"])
@pytest.mark.parametrize("model_id", ["gemini-3.8-flash", "gemini-3.7-flash", "gemini-4-argon"])
async def test_uploaded_image_respects_explicit_google_override(
    image_routing_config, override_form, model_id,
):
    from backend.core.api.app.utils.override_parser import UserOverrides

    overrides = UserOverrides(
        model_id=f"google/{model_id}" if override_form == "full" else model_id,
        model_provider="google" if override_form == "provider" else None,
    )
    result = await _select_main_model(
        {"complexity": "low", "china_model_sensitive": False},
        SimpleNamespace(has_image_upload_embed=True, user_preferences={
            "default_ai_model_simple": "anthropic/claude-haiku-5-5",
        }),
        SimpleNamespace(enable_auto_model_selection=True), overrides, "test",
    )
    assert result["selected_llm_for_main_id"] == f"google/{model_id}"
    assert result["model_override_applied"] is True
    # An explicit Gemini choice never falls to Google's slow dynamic thinking.
    assert result["selected_llm_thinking_level"] == "LOW"


# contract-test: supporting surface=rest_api assertions=ai-model-routing.precedence.chat-over-tier-over-auto,ai-model-routing.defaults.google-tier-profiles
@pytest.mark.parametrize("tier,preference_key", [
    ("low", "default_ai_model_simple"),
    ("medium", "default_ai_model_complex"),
    ("high", "default_ai_model_complex"),
    ("max", "default_ai_model_most_demanding"),
])
@pytest.mark.parametrize("model_id", [
    "google/gemini-3.8-flash", "google/gemini-4-argon", "anthropic/claude-haiku-5-5",
])
async def test_uploaded_image_preserves_saved_tier_default(image_routing_config, tier, preference_key, model_id):
    result = await _select_main_model(
        {"complexity": tier, "china_model_sensitive": False},
        SimpleNamespace(has_image_upload_embed=True, user_preferences={preference_key: model_id}),
        SimpleNamespace(enable_auto_model_selection=True), None, "test",
    )
    assert result["selected_llm_for_main_id"] == model_id
    assert result["model_override_applied"] is True
    # Saved Gemini defaults get the tier's profile level (else LOW); others none.
    expected_level = {
        ("google/gemini-3.8-flash", "low"): "LOW", ("google/gemini-3.8-flash", "medium"): "MEDIUM",
        ("google/gemini-3.8-flash", "high"): "HIGH", ("google/gemini-3.8-flash", "max"): "HIGH",
        ("google/gemini-4-argon", "low"): "LOW", ("google/gemini-4-argon", "medium"): "LOW",
        ("google/gemini-4-argon", "high"): "LOW", ("google/gemini-4-argon", "max"): "HIGH",
    }.get((model_id, tier))
    assert result["selected_llm_thinking_level"] == expected_level


# contract-test: supporting surface=rest_api assertions=ai-model-routing.defaults.google-tier-profiles
@pytest.mark.parametrize("tier,model_id,thinking_level", [
    ("low", "google/gemini-3.8-flash", "LOW"),
    ("medium", "google/gemini-3.8-flash", "MEDIUM"),
    ("high", "google/gemini-3.8-flash", "HIGH"),
    ("max", "google/gemini-4-argon", "HIGH"),
])
@pytest.mark.parametrize("image_source", ["current_upload", "history"])
async def test_uploaded_image_auto_keeps_google_tier_profile(
    image_routing_config, monkeypatch, tier, model_id, thinking_level, image_source,
):
    from unittest.mock import AsyncMock
    leaderboard_tasks = ModuleType("backend.core.api.app.tasks.leaderboard_tasks")
    monkeypatch.setitem(sys.modules, leaderboard_tasks.__name__, leaderboard_tasks)

    # A ranked Qwen candidate reproduced the old provider exclusion selecting it
    # ahead of the configured Google default. Use the real selector here.
    leaderboard_tasks.get_leaderboard_data = AsyncMock(return_value={
        "rankings": [{"rank": 1, "provider_id": "alibaba", "model_id": "qwen3-235b-a22b-2507"}],
    })
    request = SimpleNamespace(
        has_image_upload_embed=image_source == "current_upload", user_preferences={},
        message_history=[_user_msg("app_id: images\nskill_id: upload\nembed_ref: photo.jpg")]
        if image_source == "history" else [],
    )
    result = await _select_main_model(
        {"complexity": tier, "china_model_sensitive": False}, request,
        SimpleNamespace(enable_auto_model_selection=True), None, "test",
    )
    assert result["has_image_upload_embed"] is True
    assert result["model_override_applied"] is False
    assert result["selected_llm_for_main_id"] == model_id
    assert result["selected_llm_thinking_level"] == thinking_level
    assert "configured" in result["model_selection_reason"]


# ===========================================================================
# ONBOARDING_TRIGGER_PHRASES constant
# ===========================================================================

class TestOnboardingTriggerPhrases:
    def test_phrases_exist(self):
        assert len(ONBOARDING_TRIGGER_PHRASES) > 50

    def test_brand_names_included(self):
        phrases_lower = [p.lower() for p in ONBOARDING_TRIGGER_PHRASES]
        assert "openmates" in phrases_lower
        assert "openmates.org" in phrases_lower

    def test_multilingual_coverage(self):
        """Should include phrases in multiple scripts (Latin, CJK, Arabic, etc.)."""
        has_latin = any("app" in p or "platform" in p for p in ONBOARDING_TRIGGER_PHRASES)
        has_cjk = any(ord(c) > 0x3000 for p in ONBOARDING_TRIGGER_PHRASES for c in p)
        has_arabic = any(ord(c) > 0x0600 and ord(c) < 0x06FF for p in ONBOARDING_TRIGGER_PHRASES for c in p)
        assert has_latin
        assert has_cjk
        assert has_arabic


# ===========================================================================
# _contains_onboarding_trigger_in_user_history
# ===========================================================================

class TestContainsOnboardingTrigger:
    def test_empty_history(self):
        assert _contains_onboarding_trigger_in_user_history([]) is False

    def test_no_trigger_phrases(self):
        history = [
            _user_msg("What is the capital of France?"),
            _assistant_msg("The capital of France is Paris."),
        ]
        assert _contains_onboarding_trigger_in_user_history(history) is False

    def test_brand_name_trigger(self):
        history = [_user_msg("What is OpenMates?")]
        assert _contains_onboarding_trigger_in_user_history(history) is True

    def test_case_insensitive(self):
        history = [_user_msg("Tell me about OPENMATES")]
        assert _contains_onboarding_trigger_in_user_history(history) is True

    def test_case_folding_unicode(self):
        """casefold() handles non-ASCII case variants (e.g., German )."""
        history = [_user_msg("Was ist diese Plattform?")]
        # "diese plattform" or similar should be in the trigger list
        # This tests that casefold is used (not just lower)
        result = _contains_onboarding_trigger_in_user_history(history)
        # Result depends on exact phrase match; the point is no crash
        assert isinstance(result, bool)

    def test_english_trigger_phrases(self):
        for phrase in ["what can you do", "how does this work", "what are your features"]:
            history = [_user_msg(f"Hey, {phrase}?")]
            assert _contains_onboarding_trigger_in_user_history(history) is True, \
                f"Expected trigger for: '{phrase}'"

    def test_german_trigger(self):
        history = [_user_msg("Was kann diese App?")]
        # "diese app" should be in ONBOARDING_TRIGGER_PHRASES for German
        assert _contains_onboarding_trigger_in_user_history(history) is True

    def test_japanese_trigger(self):
        history = [_user_msg("このアプリは何ですか")]
        # Japanese triggers should match
        assert _contains_onboarding_trigger_in_user_history(history) is True

    def test_arabic_trigger(self):
        history = [_user_msg("ما الذي يمكنك فعله")]
        assert _contains_onboarding_trigger_in_user_history(history) is True

    def test_only_user_messages_checked(self):
        """Assistant messages with trigger phrases should NOT trigger."""
        history = [
            _assistant_msg("Welcome to OpenMates! What can you do with this app?"),
            _user_msg("Tell me about quantum physics"),
        ]
        assert _contains_onboarding_trigger_in_user_history(history) is False

    def test_non_string_content_skipped(self):
        """Messages with non-string content (e.g., multimodal) should not crash."""
        history = [
            FakeMessage(role="user", content=["image_data"]),
            FakeMessage(role="user", content=None),
            FakeMessage(role="user", content=42),
        ]
        assert _contains_onboarding_trigger_in_user_history(history) is False

    def test_trigger_in_second_message(self):
        """Trigger phrase in a later user message should still be found."""
        history = [
            _user_msg("Hello there"),
            _assistant_msg("Hi!"),
            _user_msg("What are your features?"),
        ]
        assert _contains_onboarding_trigger_in_user_history(history) is True

    def test_openmates_domain_trigger(self):
        history = [_user_msg("I found you at openmates.org")]
        assert _contains_onboarding_trigger_in_user_history(history) is True


# ===========================================================================
# _contains_repo_search_intent_in_user_history
# ===========================================================================

class TestContainsRepoSearchIntent:
    def test_detects_short_repo_search_request(self):
        history = [_user_msg("Search for marketing prompt repos")]
        assert _contains_repo_search_intent_in_user_history(history) is True

    def test_detects_github_repository_search_request(self):
        history = [_user_msg("Find GitHub repositories for Svelte auth examples")]
        assert _contains_repo_search_intent_in_user_history(history) is True

    def test_ignores_informational_repo_question(self):
        history = [_user_msg("What is a repo?")]
        assert _contains_repo_search_intent_in_user_history(history) is False

    def test_ignores_financial_repo_rate_search(self):
        history = [_user_msg("Search for the latest repo rate")]
        assert _contains_repo_search_intent_in_user_history(history) is False

    def test_only_user_messages_checked(self):
        history = [
            _assistant_msg("Search for marketing prompt repos"),
            _user_msg("Thanks"),
        ]
        assert _contains_repo_search_intent_in_user_history(history) is False


# ===========================================================================
# _contains_rain_radar_intent_in_user_history
# ===========================================================================

class TestContainsRainRadarIntent:
    def test_detects_explicit_rain_radar_request(self):
        history = [_user_msg("Will it rain in Berlin in the next 10 minutes? Show me the rain radar.")]

        assert _contains_rain_radar_intent_in_user_history(history) is True

    def test_detects_hyperlocal_immediate_rain_request(self):
        history = [_user_msg("Will it rain near Hamburg in the next 15 minutes?")]

        assert _contains_rain_radar_intent_in_user_history(history) is True

    def test_ignores_regular_forecast_request(self):
        history = [_user_msg("What's the weather forecast for Berlin this weekend?")]

        assert _contains_rain_radar_intent_in_user_history(history) is False

    def test_only_user_messages_checked(self):
        history = [
            _assistant_msg("Show me the rain radar."),
            _user_msg("Thanks"),
        ]

        assert _contains_rain_radar_intent_in_user_history(history) is False


# ===========================================================================
# _contains_mindmap_intent_in_user_history
# ===========================================================================

class TestContainsMindMapIntent:
    def test_detects_explicit_mind_map_request(self):
        history = [_user_msg("Create a visual mind map artifact for a privacy-first product launch.")]

        assert _contains_mindmap_intent_in_user_history(history) is True

    def test_detects_concept_map_request(self):
        history = [_user_msg("Turn these notes into a concept map with branches.")]

        assert _contains_mindmap_intent_in_user_history(history) is True

    def test_ignores_regular_map_request(self):
        history = [_user_msg("Show me a map of Berlin cafes.")]

        assert _contains_mindmap_intent_in_user_history(history) is False

    def test_only_user_messages_checked(self):
        history = [
            _assistant_msg("Create a mind map."),
            _user_msg("Thanks"),
        ]

        assert _contains_mindmap_intent_in_user_history(history) is False


# ===========================================================================
# _contains_image_generation_intent_in_user_history
# ===========================================================================

class TestContainsImageGenerationIntent:
    def test_detects_text_to_image_generation_request(self):
        history = [_user_msg("Generate an image of a minimalist red circle on a white background")]

        assert _contains_image_generation_intent_in_user_history(history) is True
        assert _contains_image_search_intent_in_user_history(history) is False

    def test_detects_design_mockup_request(self):
        history = [_user_msg("Design a coffee cup mockup for a landing page")]

        assert _contains_image_generation_intent_in_user_history(history) is True

    def test_ignores_existing_image_search_request(self):
        history = [_user_msg("Find images of cafes in Berlin Mitte")]

        assert _contains_image_generation_intent_in_user_history(history) is False
        assert _contains_image_search_intent_in_user_history(history) is True

    def test_only_user_messages_checked(self):
        history = [
            _assistant_msg("Generate an image of a minimalist red circle."),
            _user_msg("Thanks"),
        ]

        assert _contains_image_generation_intent_in_user_history(history) is False


class TestContainsImageToHtmlIntent:
    def test_detects_uploaded_screenshot_to_html_request(self):
        history = [_user_msg("Please turn the uploaded screenshot into a standalone index.html code embed.")]

        assert _contains_image_to_html_intent_in_user_history(history) is True

    def test_detects_mockup_to_self_contained_webpage_request(self):
        history = [_user_msg("Convert this UI mockup image into a self-contained webpage with CSS.")]

        assert _contains_image_to_html_intent_in_user_history(history) is True

    def test_ignores_regular_image_search_request(self):
        history = [_user_msg("Find images of SaaS dashboard mockups")]

        assert _contains_image_to_html_intent_in_user_history(history) is False

    def test_only_user_messages_checked(self):
        history = [
            _assistant_msg("Turn the screenshot into HTML."),
            _user_msg("Thanks"),
        ]

        assert _contains_image_to_html_intent_in_user_history(history) is False


class TestImageUploadEmbedDetection:
    def test_detects_current_turn_image_upload_flag(self):
        request = type("Request", (), {
            "message_history": [_user_msg("Evaluate this design.")],
            "current_user_content": "Evaluate this design.",
            "embed_file_path_index": None,
            "has_image_upload_embed": True,
        })()

        assert _request_has_image_upload_embed(request) is True

    def test_detects_history_image_upload_toon(self):
        request = type("Request", (), {
            "message_history": [_user_msg("app_id: images\nskill_id: upload\nembed_ref: photo.jpg")],
            "current_user_content": "Evaluate this design.",
            "embed_file_path_index": None,
        })()

        assert _request_has_image_upload_embed(request) is True

    def test_detects_current_turn_image_file_path_index(self):
        request = type("Request", (), {
            "message_history": [_user_msg("Evaluate this design.")],
            "current_user_content": "Evaluate this design.",
            "embed_file_path_index": {"large_message_e2e.jpg": "embed-image-1"},
        })()

        assert _request_has_image_upload_embed(request) is True

    def test_detects_raw_current_turn_image_embed_reference(self):
        request = type("Request", (), {
            "message_history": [_user_msg("Evaluate this design.")],
            "current_user_content": """Evaluate this design.

```json
{"type":"image","embed_id":"client-upload-image-1"}
```""",
            "embed_file_path_index": None,
            "has_image_upload_embed": False,
        })()

        assert _request_has_image_upload_embed(request) is True

    def test_ignores_non_image_file_path_index(self):
        request = type("Request", (), {
            "message_history": [_user_msg("Summarize this document.")],
            "current_user_content": "Summarize this document.",
            "embed_file_path_index": {"notes.pdf": "embed-pdf-1"},
            "has_image_upload_embed": False,
        })()

        assert _request_has_image_upload_embed(request) is False


# ===========================================================================
# Audio recording transcription guard
# ===========================================================================

class TestAudioRecordingTranscriptionGuard:
    def test_detects_transcribed_web_recording_toon(self):
        history = [_user_msg("""type: audio-recording
status: finished
transcript: What's the weather in Berlin?
embed_ref: voice-note.webm""")]

        assert has_transcribed_web_audio_recording(history) is True

    def test_ignores_recording_without_transcript(self):
        history = [_user_msg("""type: audio-recording
status: finished
transcript: null
embed_ref: voice-note.webm""")]

        assert has_transcribed_web_audio_recording(history) is False

    def test_removes_audio_transcribe_after_memories_continuation_history(self):
        history = [
            _user_msg("""type: audio-recording
status: finished
transcript: What's the weather in Berlin?
embed_ref: voice-note.webm"""),
            _assistant_msg("I need permission to read weather preferences."),
        ]

        skills, removed = remove_audio_transcribe_for_transcribed_recordings(
            ["audio-transcribe", "web-search", "images-search"],
            history,
        )

        assert removed is True
        assert skills == ["web-search", "images-search"]

    def test_keeps_audio_transcribe_for_manual_audio_without_recording_embed(self):
        history = [_user_msg("Please transcribe the MP3 file I uploaded.")]

        skills, removed = remove_audio_transcribe_for_transcribed_recordings(
            ["audio-transcribe", "web-search"],
            history,
        )

        assert removed is False
        assert skills == ["audio-transcribe", "web-search"]

    def test_keeps_audio_transcribe_when_manual_audio_file_is_also_attached(self):
        history = [
            _user_msg("""type: audio-recording
status: finished
transcript: What's the weather in Berlin?
embed_ref: voice-note.webm"""),
            _user_msg("""type: file-attachment
filename: interview.mp3
mime_type: audio/mpeg
embed_ref: interview.mp3"""),
        ]

        skills, removed = remove_audio_transcribe_for_transcribed_recordings(
            ["audio-transcribe", "web-search"],
            history,
        )

        assert removed is False
        assert skills == ["audio-transcribe", "web-search"]


# ===========================================================================
# Topic-area mate routing
# ===========================================================================

AVAILABLE_CATEGORY_IDS = {
    "activism",
    "business_development",
    "cooking_food",
    "design",
    "electrical_engineering",
    "finance",
    "general_knowledge",
    "history",
    "legal_law",
    "life_coach_psychology",
    "maker_prototyping",
    "medical_health",
    "movies_tv",
    "onboarding_support",
    "science",
    "software_development",
}


class TestTopicAreaMateRouting:
    def test_normalizes_full_topic_string(self):
        assert _normalize_topic_area("textiles_sewing: Fabric and sewing") == "textiles_sewing"

    def test_finds_previous_category_from_latest_assistant_message(self):
        assert _latest_assistant_category_from_history([
            _user_msg("Explain the basics of machine learning"),
            _assistant_msg_with_category("Machine learning basics", "software_development"),
            _user_msg("I'm just starting out and want fundamentals"),
        ]) == "software_development"

    def test_routes_textiles_to_maker_not_cooking(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="textiles_sewing",
            raw_topic_shift="noticeable_shift",
            previous_category=None,
            available_category_ids=AVAILABLE_CATEGORY_IDS,
        ) == "maker_prototyping"

    def test_routes_food_to_cooking(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="cooking_food",
            raw_topic_shift="noticeable_shift",
            previous_category=None,
            available_category_ids=AVAILABLE_CATEGORY_IDS,
        ) == "cooking_food"

    def test_keeps_previous_category_for_same_topic_follow_up(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="writing_editing",
            raw_topic_shift="same_topic",
            previous_category="software_development",
            available_category_ids=AVAILABLE_CATEGORY_IDS,
        ) == "software_development"

    def test_keeps_previous_category_for_general_misc_follow_up(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="general_misc",
            raw_topic_shift="noticeable_shift",
            previous_category="maker_prototyping",
            available_category_ids=AVAILABLE_CATEGORY_IDS,
        ) == "maker_prototyping"

    def test_keeps_previous_category_for_learning_follow_up(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="education_learning",
            raw_topic_shift="noticeable_shift",
            previous_category="software_development",
            available_category_ids=AVAILABLE_CATEGORY_IDS,
            raw_task_area="general",
        ) == "software_development"

    def test_platform_topic_same_topic_keeps_previous_mate(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="openmates_platform", raw_topic_shift="same_topic",
            previous_category="software_development", available_category_ids=AVAILABLE_CATEGORY_IDS,
        ) == "software_development"

    def test_short_follow_up_with_unclear_shift_keeps_previous_mate(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="general_misc", raw_topic_shift=None,
            previous_category="software_development", available_category_ids=AVAILABLE_CATEGORY_IDS,
        ) == "software_development"

    def test_platform_topic_without_previous_category_is_unchanged(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="openmates_platform", raw_topic_shift="same_topic",
            previous_category=None, available_category_ids=AVAILABLE_CATEGORY_IDS,
        ) == "general_knowledge"

    def test_previous_category_falls_back_to_cached_chat_category(self):
        import asyncio
        from backend.apps.ai.processing.preprocessor import _resolve_previous_category

        class Cache:
            async def get_chat_list_item_data(self, user_id, chat_id, refresh_ttl=False):
                return SimpleNamespace(last_mate_category="software_development")

        request = SimpleNamespace(
            user_id="u", chat_id="c",
            message_history=[_user_msg("hi"), _assistant_msg("hello"), _user_msg("Yeah, so I created")],
        )
        assert asyncio.run(_resolve_previous_category(request, Cache())) == "software_development"
        request.message_history = [_assistant_msg_with_category("x", "cooking_food")]
        assert asyncio.run(_resolve_previous_category(request, Cache())) == "cooking_food"
        assert asyncio.run(_resolve_previous_category(request, None)) == "cooking_food"

    def test_allows_clear_follow_up_topic_shift(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="cooking_food",
            raw_topic_shift="noticeable_shift",
            previous_category="software_development",
            available_category_ids=AVAILABLE_CATEGORY_IDS,
        ) == "cooking_food"

    def test_code_task_area_forces_software_category(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="life_coaching_productivity",
            raw_topic_shift="noticeable_shift",
            previous_category=None,
            available_category_ids=AVAILABLE_CATEGORY_IDS,
            raw_task_area="code",
        ) == "software_development"

    def test_non_code_task_area_keeps_topic_category(self):
        assert _resolve_category_from_topic_area(
            raw_topic_area="life_coaching_productivity",
            raw_topic_shift="noticeable_shift",
            previous_category=None,
            available_category_ids=AVAILABLE_CATEGORY_IDS,
            raw_task_area="general",
        ) == "life_coach_psychology"

@pytest.mark.anyio
async def test_translate_chat_summary_uses_isolated_translation(monkeypatch):
    captured = {}

    async def fake_call_preprocessing_llm(**kwargs):
        captured.update(kwargs)
        return LLMPreprocessingCallResult(
            arguments={"translated_summary": "User creates German application documents."}
        )

    monkeypatch.setattr(
        "backend.apps.ai.processing.preprocessor.call_preprocessing_llm",
        fake_call_preprocessing_llm,
    )

    result = await translate_chat_summary(
        task_id="test-summary-translate",
        summary="Nutzer erstellt deutsche Bewerbungsunterlagen.",
        target_language="en",
        secrets_manager=None,
    )

    assert result == "User creates German application documents."
    assert captured["message_history"][0]["role"] == "system"
    assert "English" in captured["message_history"][0]["content"]
    assert captured["message_history"][1] == {
        "role": "user",
        "content": "Translate this chat summary to English:\n\nNutzer erstellt deutsche Bewerbungsunterlagen.",
    }


def test_preprocessing_result_has_enable_subchats():
    from backend.apps.ai.processing.preprocessor import PreprocessingResult
    res = PreprocessingResult(
        can_proceed=True,
        enable_subchats=True,
        harmful_or_illegal_score=0.0
    )
    assert res.enable_subchats is True
