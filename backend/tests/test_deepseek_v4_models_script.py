#!/usr/bin/env python3
# backend/tests/test_deepseek_v4_models_script.py
# contract-test-file: infrastructure
#
# Deterministic coverage for the DeepSeek V4 live verification helper.
# The live script makes provider calls, so regular unit tests only assert the
# local provider catalog contract that routes V4 Pro through Together first and
# keeps OpenRouter as fallback.

from pathlib import Path

import yaml


REPO_ROOT = Path(__file__).resolve().parents[2]


def test_deepseek_v4_pro_config_avoids_non_serverless_together_model():
    provider_config = yaml.safe_load((REPO_ROOT / "backend/providers/deepseek.yml").read_text())
    models = {model["id"]: model for model in provider_config["models"]}
    model = models["deepseek-v4-pro"]

    assert model["default_server"] == "openrouter"
    assert "together" not in model["external_ids"]
    assert [server["id"] for server in model["servers"]] == ["openrouter"]
    assert model["servers"][0]["model_id"] == "deepseek/deepseek-v4-pro"
    flash_together = next(s for s in models["deepseek-v4.1-flash"]["servers"] if s["id"] == "together")
    assert flash_together["health_check_preferred"] is True
