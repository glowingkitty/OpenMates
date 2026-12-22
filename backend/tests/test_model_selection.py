# backend/tests/test_model_selection.py
# contract-test-file: infrastructure
#
# Unit tests for the AI model selection system:
# - ModelSelector: Intelligent model selection based on leaderboard rankings
# - Override parser: User @ai-model:xxx syntax parsing
#
# Note: China sensitivity detection is now handled by the preprocessing LLM
# via the `china_model_sensitive` field, not by keyword matching.
#
# Run with: /OpenMates/.venv/bin/python3 -m pytest -s backend/tests/test_model_selection.py

import pytest
from unittest.mock import Mock
from typing import Dict, Any
from pathlib import Path
import yaml


# ═══════════════════════════════════════════════════════════════════════════════
# Test Data Fixtures
# ═══════════════════════════════════════════════════════════════════════════════

@pytest.fixture
def mock_leaderboard_data() -> Dict[str, Any]:
    """
    Mock leaderboard data simulating real LMArena rankings.
    Includes US, FR, and CN models to test country filtering.
    """
    return {
        "metadata": {
            "generated_at": "2026-01-30T00:00:00Z",
            "category": "general",
            "sources": {
                "lmarena": {"valid": True, "models_fetched": 100},
                "openrouter": {"valid": True, "models_fetched": 50}
            }
        },
        "rankings": [
            {
                "rank": 1,
                "model_id": "gemini-3.7-flash",
                "name": "Gemini 3.7 Flash",
                "provider_id": "google",
                "country_origin": "US",
                "composite_score": 97.8,
                "lmarena_elo": 1487
            },
            {
                "rank": 2,
                "model_id": "claude-opus-5-5",
                "name": "Claude Opus 5.5",
                "provider_id": "anthropic",
                "country_origin": "US",
                "composite_score": 94.3,
                "lmarena_elo": 1466
            },
            {
                "rank": 3,
                "model_id": "gemini-3.5-flash-lite",
                "name": "Gemini 3.5 Flash-Lite",
                "provider_id": "google",
                "country_origin": "US",
                "composite_score": 94.0,
                "lmarena_elo": 1468
            },
            {
                "rank": 4,
                "model_id": "qwen3-max",
                "name": "Qwen3 Max",
                "provider_id": "alibaba",
                "country_origin": "CN",  # Chinese model
                "composite_score": 93.0,
                "lmarena_elo": 1460
            },
            {
                "rank": 5,
                "model_id": "claude-sonnet-5-5",
                "name": "Claude Sonnet 5.5",
                "provider_id": "anthropic",
                "country_origin": "US",
                "composite_score": 91.7,
                "lmarena_elo": 1450
            },
            {
                "rank": 6,
                "model_id": "gpt-6.1-sol",
                "name": "GPT-6.1 Sol",
                "provider_id": "openai",
                "country_origin": "US",
                "composite_score": 90.0,
                "lmarena_elo": 1440
            },
            {
                "rank": 7,
                "model_id": "mistral-large",
                "name": "Mistral Large",
                "provider_id": "mistral",
                "country_origin": "FR",
                "composite_score": 85.0,
                "lmarena_elo": 1410
            },
            {
                "rank": 8,
                "model_id": "claude-haiku-5-5",
                "name": "Claude Haiku 5.5",
                "provider_id": "anthropic",
                "country_origin": "US",
                "composite_score": 83.8,
                "lmarena_elo": 1403
            },
            {
                "rank": 9,
                "model_id": "deepseek-v3",
                "name": "DeepSeek V3",
                "provider_id": "deepseek",
                "country_origin": "CN",  # Chinese model
                "composite_score": 82.0,
                "lmarena_elo": 1395
            },
        ],
        "unranked": []
    }


# ═══════════════════════════════════════════════════════════════════════════════
# ModelSelector Tests
# ═══════════════════════════════════════════════════════════════════════════════

class TestModelSelector:
    """Tests for the ModelSelector class."""

    def test_anthropic_and_openai_selection_sets_use_retained_models(self):
        from backend.apps.ai.utils.model_selector import (
            DEFAULT_FALLBACK_MODEL,
            DEFAULT_FALLBACK_MODEL_ALT,
            ECONOMICAL_MODELS,
            PREMIUM_MODELS,
        )

        assert DEFAULT_FALLBACK_MODEL == "inception/mercury-3"
        assert DEFAULT_FALLBACK_MODEL_ALT == "google/gemini-3.8-flash"
        assert {model for model in ECONOMICAL_MODELS if model.startswith("claude-")} == {"claude-haiku-5-5"}
        assert {model for model in PREMIUM_MODELS if model.startswith("claude-")} == {
            "claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5", "claude-sonnet-5-5",
        }
        assert {model for model in ECONOMICAL_MODELS | PREMIUM_MODELS if model.startswith(("gpt-", "gpt-oss-"))} == {
            "gpt-6.1-sol", "gpt-6-astra", "gpt-6-luna", "gpt-5.6-terra", "gpt-oss-120b",
        }

    def test_gemini_3_8_is_available_for_automatic_and_explicit_selection(self):
        """Gemini 3.8 is catalogued for both automatic and explicit selection."""
        provider_path = Path(__file__).parents[1] / "providers" / "google.yml"
        provider_config = yaml.safe_load(provider_path.read_text())
        model = next(
            model for model in provider_config["models"]
            if model["id"] == "gemini-3.8-flash"
        )

        assert model["for_app_skill"] == "ai.ask"
        assert model["allow_auto_select"] is True
        assert model["tier"] == "premium"
        assert model["pricing"]["tokens"]["input"] == {"per_credit_unit": 445}
        assert model["pricing"]["tokens"]["output"] == {"per_credit_unit": 90}

    def test_select_models_basic(self, mock_leaderboard_data):
        """Test basic model selection returns top-ranked models."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(task_area="general", complexity="complex")

        # Should return top-ranked models
        assert result.primary_model_id is not None
        assert result.selection_reason != ""

    def test_select_models_complex_task_prefers_premium(self, mock_leaderboard_data, monkeypatch):
        """Complex tasks should prefer premium/top-ranked models."""
        from backend.apps.ai.utils import model_selector

        monkeypatch.setattr(
            model_selector,
            "_auto_select_cache",
            {
                model["model_id"]: True
                for model in mock_leaderboard_data["rankings"]
            },
        )

        selector = model_selector.ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(task_area="general", complexity="complex")

        assert result.primary_model_id == "google/gemini-3.8-flash"

    def test_select_models_simple_task_prefers_economical(self, mock_leaderboard_data, monkeypatch):
        """Simple tasks should prefer economical models."""
        from backend.apps.ai.utils import model_selector

        monkeypatch.setattr(
            model_selector,
            "_auto_select_cache",
            {
                model["model_id"]: True
                for model in mock_leaderboard_data["rankings"]
            },
        )

        selector = model_selector.ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(task_area="general", complexity="simple")

        assert result.primary_model_id == "inception/mercury-3"

    @pytest.mark.parametrize("tier,model", [
        ("low", "inception/mercury-3"),
        ("medium", "google/gemini-3.8-flash"),
        ("high", "google/gemini-3.8-flash"),
        ("max", "google/gemini-4-argon"),
        ("most_demanding", "google/gemini-4-argon"),
    ])
    def test_select_models_four_tiers_use_configured_defaults(self, mock_leaderboard_data, monkeypatch, tier, model):
        """Pinned profiles work even before the new model appears in rankings."""
        from backend.apps.ai.utils import model_selector

        monkeypatch.setattr(
            model_selector,
            "_auto_select_cache",
            {
                model["model_id"]: True
                for model in mock_leaderboard_data["rankings"]
            },
        )

        selector = model_selector.ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(task_area="general", complexity=tier)

        assert result.primary_model_id == model

    def test_select_models_excludes_cn_when_china_related(self, mock_leaderboard_data):
        """When china_related=True, CN models should be excluded."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(
            task_area="general",
            complexity="complex",
            china_related=True
        )

        # Should NOT select qwen3-max or deepseek-v3 (CN models)
        assert result.primary_model_id not in ["qwen3-max", "deepseek-v3"]
        assert result.secondary_model_id not in ["qwen3-max", "deepseek-v3"]
        assert result.filtered_cn_models is True
        assert "CN models excluded" in result.selection_reason

    def test_select_models_includes_cn_when_not_china_related(self, mock_leaderboard_data):
        """When china_related=False, CN models should be included in rankings."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(
            task_area="general",
            complexity="complex",
            china_related=False
        )

        assert result.filtered_cn_models is False

    def test_select_models_user_unhappy_prefers_premium(self, mock_leaderboard_data):
        """When user is unhappy, should upgrade to premium model."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(
            task_area="general",
            complexity="simple",  # Even for simple task
            user_unhappy=True  # User unhappy should upgrade
        )

        # Should prefer premium despite simple task
        assert "premium" in result.selection_reason.lower() or "unhappy" in result.selection_reason.lower()

    def test_select_models_returns_configured_default_when_no_data(self):
        """Leaderboard outages do not replace the configured automatic default."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        selector = ModelSelector(leaderboard_data=None)
        result = selector.select_models(task_area="general", complexity="complex")

        assert result.primary_model_id == "google/gemini-3.8-flash"
        assert "configured medium default" in result.selection_reason.lower()

    def test_get_model_ids_list_no_duplicates(self, mock_leaderboard_data):
        """get_model_ids_list should return unique models in order."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(task_area="general", complexity="complex")
        models_list = selector.get_model_ids_list(result)

        # Should have no duplicates
        assert len(models_list) == len(set(models_list))
        # First should be primary
        assert models_list[0] == result.primary_model_id

    def test_select_models_with_available_models_filter(self, mock_leaderboard_data):
        """Should filter to only available models when specified."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
        # Model IDs can be bare or provider-prefixed; include both forms
        available = ["mercury-3", "inception/mercury-3", "claude-sonnet-5-5"]

        result = selector.select_models(
            task_area="general",
            complexity="complex",
            available_model_ids=available
        )

        # Should only select from available models
        assert result.primary_model_id in available

    def test_select_models_excludes_provider_ids(self, mock_leaderboard_data, monkeypatch):
        """Should exclude all models from blocked providers."""
        from backend.apps.ai.utils import model_selector

        monkeypatch.setattr(
            model_selector,
            "_auto_select_cache",
            {
                model["model_id"]: True
                for model in mock_leaderboard_data["rankings"]
            },
        )

        selector = model_selector.ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(
            task_area="general",
            complexity="complex",
            excluded_provider_ids={"google"},
        )

        assert not result.primary_model_id.startswith("google/")
        assert result.secondary_model_id is None or not result.secondary_model_id.startswith("google/")
        assert "google" in result.selection_reason.lower()

# ═══════════════════════════════════════════════════════════════════════════════
# Override Parser Tests
# ═══════════════════════════════════════════════════════════════════════════════

class TestOverrideParser:
    """Tests for user override syntax parsing."""

    def test_parse_model_override(self):
        """Should parse @ai-model:xxx syntax."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("What is AI? @ai-model:claude-opus-4-5")

        assert result.model_id == "claude-opus-4-5"
        assert result.has_overrides is True
        assert result.cleaned_message == "What is AI?"

    def test_parse_model_with_provider_override(self):
        """Should parse @ai-model:xxx:provider syntax."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("Explain quantum computing @ai-model:gpt-5.4:openrouter")

        assert result.model_id == "gpt-5.4"
        assert result.model_provider == "openrouter"
        assert result.has_overrides is True

    def test_parse_mate_override(self):
        """Should parse @mate:xxx syntax."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("Help me code @mate:coder")

        assert result.mate_id == "coder"
        assert result.has_overrides is True
        assert result.cleaned_message == "Help me code"

    def test_parse_skill_override(self):
        """Should parse @skill:app:skill_id syntax."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("Search for React docs @skill:web:search")

        assert len(result.skills) == 1
        assert result.skills[0] == ("web", "search")
        assert result.has_overrides is True

    def test_parse_tasks_skill_override_from_current_content(self):
        """Current-turn content can carry Tasks skill overrides outside history."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("Create tasks @skill:tasks:create")

        assert result.skills == [("tasks", "create")]
        assert result.cleaned_message == "Create tasks"
        assert result.has_overrides is True

    def test_parse_focus_override(self):
        """Should parse @focus:app:focus_id syntax."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("Plan my project @focus:code:plan-project")

        assert len(result.focus_modes) == 1
        assert result.focus_modes[0] == ("code", "plan-project")
        assert result.has_overrides is True

    def test_parse_multiple_overrides(self):
        """Should parse multiple overrides in one message."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("Do something @ai-model:gpt-5.4 @mate:researcher @skill:web:search")

        assert result.model_id == "gpt-5.4"
        assert result.mate_id == "researcher"
        assert len(result.skills) == 1
        assert result.has_overrides is True

    def test_no_overrides(self):
        """Should handle messages without overrides."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("What is the weather today?")

        assert result.model_id is None
        assert result.mate_id is None
        assert result.has_overrides is False
        assert result.cleaned_message == "What is the weather today?"

    def test_case_insensitive_matching(self):
        """Override patterns should be case-insensitive."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("Test @AI-MODEL:claude-opus-4-5")

        assert result.model_id == "claude-opus-4-5"
        assert result.has_overrides is True

    def test_parse_overrides_from_messages(self):
        """Should extract overrides from last user message in history."""
        from backend.core.api.app.utils.override_parser import parse_overrides_from_messages

        messages = [
            {"role": "user", "content": "Hello"},
            {"role": "assistant", "content": "Hi there!"},
            {"role": "user", "content": "Explain this @ai-model:gpt-5.4"}
        ]

        overrides, cleaned_messages = parse_overrides_from_messages(messages)

        assert overrides.model_id == "gpt-5.4"
        assert overrides.has_overrides is True
        # Last user message should be cleaned
        assert cleaned_messages[-1]["content"] == "Explain this"

    def test_empty_message(self):
        """Should handle empty message."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("")

        assert result.model_id is None
        assert result.has_overrides is False
        assert result.cleaned_message == ""


# ═══════════════════════════════════════════════════════════════════════════════
# Integration Tests (ModelSelector + china_related flag)
# ═══════════════════════════════════════════════════════════════════════════════

class TestModelSelectionIntegration:
    """Integration tests for model selection with china_related flag.
    
    Note: The china_related flag is now determined by the preprocessing LLM
    via the `china_model_sensitive` field, not by keyword matching.
    These tests verify that ModelSelector correctly handles the flag.
    """

    def test_selection_with_china_sensitive_flag_true(self, mock_leaderboard_data):
        """When china_model_sensitive=True from LLM, CN models should be excluded."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        # Simulate: LLM returned china_model_sensitive=True
        china_related = True

        selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(
            task_area="general",
            complexity="complex",
            china_related=china_related
        )

        # Should NOT select CN models
        assert result.primary_model_id not in ["qwen3-max", "deepseek-v3"]
        assert result.filtered_cn_models is True

    def test_selection_with_china_sensitive_flag_false(self, mock_leaderboard_data):
        """When china_model_sensitive=False from LLM, CN models are eligible."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        # Simulate: LLM returned china_model_sensitive=False
        china_related = False

        selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
        result = selector.select_models(
            task_area="code",
            complexity="simple",
            china_related=china_related
        )

        # CN models are eligible (but may not be selected based on ranking)
        assert result.filtered_cn_models is False

    def test_user_override_bypasses_selection(self, mock_leaderboard_data):
        """User override should bypass automatic model selection."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        # User specifies a model directly
        message = "Explain quantum physics @ai-model:mistral-large"
        overrides = parse_overrides(message)

        # When override is present, we use the specified model directly
        # (this is handled in preprocessor.py, not in ModelSelector)
        assert overrides.model_id == "mistral-large"
        assert overrides.has_overrides is True

        # In real code, preprocessor would skip ModelSelector and use overrides.model_id


# ═══════════════════════════════════════════════════════════════════════════════
# Edge Cases and Error Handling
# ═══════════════════════════════════════════════════════════════════════════════

class TestEdgeCases:
    """Test edge cases and error handling."""

    def test_model_selector_with_empty_rankings(self):
        """Empty rankings still use the configured automatic default."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        empty_data = {"rankings": [], "unranked": []}
        selector = ModelSelector(leaderboard_data=empty_data)
        result = selector.select_models(task_area="general", complexity="complex")

        assert result.primary_model_id == "google/gemini-3.8-flash"

    def test_model_selector_with_all_cn_models_filtered(self):
        """When all ranked models are CN and china_related=True."""
        from backend.apps.ai.utils.model_selector import ModelSelector

        # All models are CN
        cn_only_data = {
            "rankings": [
                {"rank": 1, "model_id": "qwen3-max", "country_origin": "CN", "composite_score": 95},
                {"rank": 2, "model_id": "deepseek-v3", "country_origin": "CN", "composite_score": 90},
            ]
        }

        selector = ModelSelector(leaderboard_data=cn_only_data)
        result = selector.select_models(
            task_area="general",
            complexity="complex",
            china_related=True  # Filter out CN
        )

        # The configured US model remains eligible after ranked CN models are filtered.
        assert result.primary_model_id == "google/gemini-3.8-flash"

    def test_override_parser_with_special_characters(self):
        """Should handle special characters in message."""
        from backend.core.api.app.utils.override_parser import parse_overrides

        result = parse_overrides("What about this? 🤔 @ai-model:gpt-5.4")

        assert result.model_id == "gpt-5.4"
        assert "🤔" in result.cleaned_message


def test_static_auto_select_warmup_reads_once_and_clear_reloads(tmp_path, monkeypatch):
    from backend.apps.ai.utils import model_selector

    provider = tmp_path / "google.yml"
    provider.write_text("models:\n  - id: gemini-3.8-flash\n    allow_auto_select: true\n")
    monkeypatch.setattr(model_selector, "PROVIDERS_DIR", tmp_path)
    monkeypatch.setattr(model_selector, "LLM_PROVIDER_FILES", ["google.yml"])
    monkeypatch.setattr(model_selector, "_auto_select_cache", None)
    select = Mock(side_effect=AssertionError("Provider selection ran during static warmup"))
    monkeypatch.setattr(model_selector.ModelSelector, "select_models", select)
    loads = []
    original = model_selector.yaml.safe_load

    def counted_load(stream):
        loads.append(stream.name)
        return original(stream)

    monkeypatch.setattr(model_selector.yaml, "safe_load", counted_load)
    model_selector.warm_auto_select_settings()
    model_selector.warm_auto_select_settings()
    select.assert_not_called()
    assert model_selector._load_auto_select_settings() == {"gemini-3.8-flash": True}
    assert len(loads) == 1
    provider.write_text("models:\n  - id: gemini-3.8-flash\n    allow_auto_select: false\n")
    assert model_selector._load_auto_select_settings()["gemini-3.8-flash"] is True
    model_selector.clear_auto_select_cache()
    assert model_selector._load_auto_select_settings()["gemini-3.8-flash"] is False
    assert len(loads) == 2


@pytest.mark.parametrize("tier,expected", [
    ("low", ["inception/mercury-3", "google/gemini-3.8-flash"]),
    ("medium", ["google/gemini-3.8-flash", "inception/mercury-3"]),
    ("high", ["google/gemini-3.8-flash", "inception/mercury-3"]),
    ("max", ["google/gemini-4-argon", "google/gemini-3.8-flash", "inception/mercury-3"]),
])
# contract-test: supporting surface=rest_api assertions=ai-model-routing.recovery.affordable-current-models
def test_automatic_recovery_ignores_older_and_premium_rankings(mock_leaderboard_data, tier, expected):
    from backend.apps.ai.utils.model_selector import ModelSelector
    selector = ModelSelector(leaderboard_data=mock_leaderboard_data)
    assert selector.get_model_ids_list(selector.select_models(complexity=tier)) == expected


@pytest.mark.parametrize("available", [[], ["gemini-3.7-flash"], ["anthropic/claude-sonnet-5-5"]])
# contract-test: supporting surface=rest_api assertions=ai-model-routing.recovery.affordable-current-models
def test_unapproved_or_empty_availability_cannot_escape_policy(available):
    from backend.apps.ai.utils.model_selector import ModelSelector
    with pytest.raises(ValueError, match="No permitted"):
        ModelSelector().select_models(complexity="medium", available_model_ids=available)


# contract-test: supporting surface=rest_api assertions=ai-model-routing.recovery.affordable-current-models
def test_text_fallback_respects_capability_and_provider_exclusions():
    from backend.apps.ai.utils.model_selector import ModelSelector
    selector = ModelSelector()
    result = selector.select_models(complexity="medium", required_input_type="image")
    assert selector.get_model_ids_list(result) == ["google/gemini-3.8-flash"]
    result = selector.select_models(complexity="medium", excluded_provider_ids={"google"})
    assert selector.get_model_ids_list(result) == ["inception/mercury-3"]
    with pytest.raises(ValueError, match="No permitted"):
        selector.select_models(complexity="medium", required_input_type="image", excluded_provider_ids={"google"})
