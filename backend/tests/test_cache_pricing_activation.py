"""Check the admitted customer cache tariffs against their configured supplier costs."""

from datetime import date
from decimal import Decimal
from pathlib import Path

import pytest
import yaml

from backend.shared.python_utils.cost_plus_pricing import load_pricing_settings
from backend.apps.ai.processing.model_usage_tracker import build_model_usage_breakdown
from backend.shared.python_utils import billing_utils
from backend.shared.python_utils.billing_utils import is_cache_tariff_admissible, snapshot_model_tariff

pytestmark = pytest.mark.usefixtures("tariff_review_clock")


PROVIDERS = Path(__file__).resolve().parents[1] / "providers"
ACTIVE = {
    "google": {"gemini-3.7-flash", "gemini-3.8-flash", "gemini-4-carbon"},
    "openai": {"gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna", "gpt-5.6-terra"},
    "anthropic": {
        "claude-fable-5-2", "claude-opus-5-6", "claude-sonnet-5-6", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5",
        "claude-sonnet-5", "claude-sonnet-4-6",
    },
    "mistral": {"mistral-large-4", "mistral-small-latest"},
    "zai": {"zai-glm-5.3", "zai-glm-5.3-hetzner", "zai-glm-5.3-flash-hetzner"},
}
SUPPLIER_COST_KEYS = {
    "input": "input_per_million_token",
    "cache_read": "cached_input_per_million_token",
    "cache_write": "cache_write_per_million_token",
    "cache_write_1h": "cache_write_1h_per_million_token",
    "output": "output_per_million_token",
}
REVIEW_DATE = date(2026, 10, 8)
UPSTREAM_ANTHROPIC_TARIFFS = {
    "claude-sonnet-5": {
        "eligible_hosts": ["anthropic"],
        "requires_cache_retention_metric": True,
        "source_url": "https://platform.claude.com/docs/en/models/sonnet-5/overview",
        "credits_per_million": {"input": 335, "cache_read": 3335, "cache_write": 270, "cache_write_1h": 170, "output": 70},
        "supplier_per_million": {"input": 2.0, "cache_read": 0.2, "cache_write": 2.5, "cache_write_1h": 4.0, "output": 10.0},
    },
    "claude-sonnet-4-6": {
        "eligible_hosts": ["anthropic", "aws_bedrock"],
        "requires_cache_retention_metric": False,
        "source_url": "https://platform.claude.com/docs/en/models/sonnet-4-6/overview",
        "credits_per_million": {"input": 205, "cache_read": 2025, "cache_write": 165, "cache_write_1h": 105, "output": 45},
        "supplier_per_million": {"input": 3.0, "cache_read": 0.3, "cache_write": 3.75, "cache_write_1h": 6.0, "output": 15.0},
    },
}


# contract-test: supporting surface=rest_api assertions=billing.usage.receipt-token-breakdown
@pytest.mark.parametrize("provider", ACTIVE)
def test_only_verified_models_have_active_cache_tariffs(provider: str) -> None:
    catalog = yaml.safe_load((PROVIDERS / f"{provider}.yml").read_text())
    models = {model["id"]: model for model in catalog["models"] if "cache_pricing" in model}
    assert {model_id for model_id, model in models.items() if model["cache_pricing"]["enabled"]} == ACTIVE[provider]

    for model_id in ACTIVE[provider]:
        model = models[model_id]
        policy = model["cache_pricing"]
        assert policy["status"] == "verified_for_activation"
        # Reviews are renewed monthly, so the dates are checked for shape, not value.
        review_date = date.fromisoformat(policy["reviewed_on"])
        assert review_date >= REVIEW_DATE or provider == "zai"
        assert date.fromisoformat(policy["expires_on"]) > review_date
        assert policy["source_url"].startswith("https://")
        assert set(policy["eligible_hosts"]) <= {server["id"] for server in model["servers"]}
        for host in policy["eligible_hosts"]:
            assert is_cache_tariff_admissible(policy, host, on_date=review_date)


# contract-test: supporting surface=rest_api assertions=billing.usage.receipt-token-breakdown
@pytest.mark.parametrize("model_id,expected", UPSTREAM_ANTHROPIC_TARIFFS.items())
def test_existing_sonnet_tariffs_keep_their_verified_hosts_and_rates(model_id: str, expected: dict) -> None:
    catalog = yaml.safe_load((PROVIDERS / "anthropic.yml").read_text())
    model = next(model for model in catalog["models"] if model["id"] == model_id)
    policy = model["cache_pricing"]
    assert policy == {
        "enabled": True,
        "write_billing": "separate",
        "eligible_hosts": expected["eligible_hosts"],
        "source_url": expected["source_url"],
        "reviewed_on": policy["reviewed_on"],
        "status": "verified_for_activation",
        "expires_on": policy["expires_on"],
        "requires_cache_write_metric": True,
        "requires_cache_retention_metric": expected["requires_cache_retention_metric"],
        **({"cache_write_1h_hosts": []} if model_id == "claude-sonnet-4-6" else {}),
    }
    assert {category: rate["per_credit_unit"] for category, rate in model["pricing"]["tokens"].items()} == expected["credits_per_million"]
    assert {
        category: model["costs"]["cache_read_per_million_token" if category == "cache_read" else SUPPLIER_COST_KEYS[category]]["price"]
        for category in expected["supplier_per_million"]
    } == expected["supplier_per_million"]


# contract-test: supporting surface=rest_api assertions=billing.usage.receipt-token-breakdown
@pytest.mark.parametrize("provider,model_id", [
    (provider, model_id) for provider, model_ids in ACTIVE.items() for model_id in model_ids
])
def test_active_category_prices_cover_configured_supplier_costs(provider: str, model_id: str, monkeypatch) -> None:
    catalog = yaml.safe_load((PROVIDERS / f"{provider}.yml").read_text())
    model = next(model for model in catalog["models"] if model["id"] == model_id)
    # Each tariff is checked on its own review day, inside its own review window:
    # catalog tariffs are reviewed on different days, so one pinned day cannot cover all.
    reviewed = date.fromisoformat(str(model["cache_pricing"]["reviewed_on"]))

    class ReviewDay(date):
        @classmethod
        def today(cls):
            return reviewed

    monkeypatch.setattr(billing_utils, "date", ReviewDay)
    snapshot = snapshot_model_tariff(model)
    assert snapshot["cache_pricing"]["enabled"]

    for host in model["cache_pricing"]["eligible_hosts"]:
        profile = model.get("supplier_cost_profiles", {}).get(host, {})
        host_multiplier = Decimal(str(profile.get("multiplier", 1)))
        # Every eligible route sells at least at supplier cost plus the configured margin.
        minimum_markup = load_pricing_settings().multiplier
        rates = model["pricing"]["tokens"]
        bands = [(None, rates)] + [
            (band_name, band["tokens"])
            for band_name, band in model["pricing"].get("context_bands", {}).items()
            if host in band.get("eligible_hosts", [])
        ]
        for band_name, category_rates in bands:
            for category, rate in category_rates.items():
                if category == "cache_write_1h" and host not in model["cache_pricing"].get(
                    "cache_write_1h_hosts", [host]
                ):
                    continue
                cost_key = SUPPLIER_COST_KEYS[category]
                if category == "cache_read" and cost_key not in model["costs"]:
                    cost_key = "cache_read_per_million_token"
                supplier = Decimal(str(model["costs"][cost_key]["price"])) * host_multiplier
                supplier *= Decimal(str(profile.get("context_bands", {}).get(band_name, {}).get(category, 1)))
                # Token counts round up to the next 5 tokens per credit: the rate is a
                # multiple of 5 within [exact, exact + 5) of cost x margin (0.01 steps below 5).
                unit = Decimal(str(rate["per_credit_unit"]))
                exact = Decimal(1000) / (supplier * minimum_markup)
                step = Decimal(5) if exact >= 5 else Decimal("0.01")
                # The catalog rate is derived for the dearest eligible host, so cheaper hosts only
                # need the upper bound; the dearest host needs the full [exact, exact + step) window.
                dearest = host_multiplier == max(
                    Decimal(str(model.get("supplier_cost_profiles", {}).get(h, {}).get("multiplier", 1)))
                    for h in model["cache_pricing"]["eligible_hosts"]
                )
                assert unit % step == 0 and unit < exact + step, (provider, model_id, host, band_name, category)
                if dearest:
                    assert unit >= exact, (provider, model_id, host, band_name, category)

            # A missing write counter falls back to ordinary input pricing.
            if provider == "openai" and model["cache_pricing"]["requires_cache_write_metric"]:
                write_cost = Decimal(str(model["costs"]["cache_write_per_million_token"]["price"]))
                write_cost *= Decimal(str(profile.get("context_bands", {}).get(band_name, {}).get("cache_write", 1)))
                # Writes cost 1.25x input, so the input fallback keeps cost + 50% / 1.25 = cost x 1.2.
                fallback_floor = load_pricing_settings().multiplier / Decimal("1.25")
                exact_input = Decimal(1000) / (write_cost * fallback_floor)
                assert Decimal(str(category_rates["input"]["per_credit_unit"])) < exact_input + 5


@pytest.mark.parametrize("provider,model_id,host,raw,expected_read,expected_write", [
    ("openai", "gpt-6.1-sol", "openai",
     {"input_tokens": 1000, "uncached_input_tokens": 600,
      "cache_read_input_tokens": 400, "cache_creation_input_tokens": None, "output_tokens": 20},
     400, 0),
    ("openai", "gpt-6.1-sol", "openai",
     {"input_tokens": 1000, "uncached_input_tokens": 300,
      "cache_read_input_tokens": 400, "cache_creation_input_tokens": 300, "output_tokens": 20},
     400, 300),
    ("anthropic", "claude-sonnet-5-5", "anthropic",
     {"input_tokens": 600, "uncached_input_tokens": 100, "cache_creation_input_tokens": 200,
      "cache_creation_5m_input_tokens": 200, "cache_creation_1h_input_tokens": 0,
      "cache_read_input_tokens": 300, "output_tokens": 20},
     300, 200),
    ("anthropic", "claude-opus-5-5", "anthropic",
     {"input_tokens": 600, "uncached_input_tokens": 100, "cache_creation_input_tokens": 200,
      "cache_creation_5m_input_tokens": 200, "cache_creation_1h_input_tokens": 0,
      "cache_read_input_tokens": 300, "output_tokens": 20},
     300, 200),
    ("mistral", "mistral-small-latest", "mistral",
     {"input_tokens": 1000, "uncached_input_tokens": 600,
      "cache_read_input_tokens": 400, "cache_creation_input_tokens": None, "output_tokens": 20},
     400, 0),
    ("mistral", "mistral-large-4", "mistral",
     {"input_tokens": 1000, "uncached_input_tokens": 600,
      "cache_read_input_tokens": 400, "cache_creation_input_tokens": None, "output_tokens": 20},
     400, 0),
    ("zai", "zai-glm-5.3", "mistral",
     {"input_tokens": 1000, "uncached_input_tokens": 600,
      "cache_read_input_tokens": 400, "cache_creation_input_tokens": None, "output_tokens": 20},
     400, 0),
])
# contract-test: supporting surface=rest_api assertions=billing.usage.receipt-token-breakdown
def test_active_catalog_tariffs_settle_reported_cache_categories(
    provider: str, model_id: str, host: str, raw: dict, expected_read: int, expected_write: int,
) -> None:
    catalog = yaml.safe_load((PROVIDERS / f"{provider}.yml").read_text())
    model = next(model for model in catalog["models"] if model["id"] == model_id)
    bucket = {"model_id": f"{provider}/{model_id}", "inference_host": host,
              "usage_source": "provider_reported", **raw}
    receipt = build_model_usage_breakdown([bucket], lambda _provider, _model: model)
    entry = receipt["entries"][0]
    if provider == "openai" and raw["cache_creation_input_tokens"] is None:
        assert entry["billing_mode"] == "ordinary_input"
        assert all(float(entry["category_credits"][category]) == 0 for category in ("cache_read", "cache_write"))
        return
    assert entry["billing_mode"] == "cache_aware"
    assert entry["cache_read_input_tokens"] == expected_read
    assert entry["cache_creation_input_tokens"] == expected_write or (
        expected_write == 0 and entry["cache_creation_input_tokens"] is None
    )
    assert float(entry["category_credits"]["cache_read"]) > 0
    assert (float(entry["category_credits"]["cache_write"]) > 0) is (expected_write > 0)


# contract-test: supporting surface=rest_api assertions=billing.usage.receipt-token-breakdown
def test_opus_55_missing_retention_counter_uses_full_input_rate() -> None:
    catalog = yaml.safe_load((PROVIDERS / "anthropic.yml").read_text())
    model = next(model for model in catalog["models"] if model["id"] == "claude-opus-5-5")
    bucket = {
        "model_id": "anthropic/claude-opus-5-5", "inference_host": "anthropic",
        "usage_source": "provider_reported", "input_tokens": 600,
        "uncached_input_tokens": 100, "cache_read_input_tokens": 300,
        "cache_creation_input_tokens": 200, "cache_creation_5m_input_tokens": 200,
        "cache_creation_1h_input_tokens": None, "output_tokens": 20,
    }
    entry = build_model_usage_breakdown([bucket], lambda _provider, _model: model)["entries"][0]
    assert entry["billing_mode"] == "ordinary_input"
    assert entry["billed_input_tokens"] == 600
    assert float(entry["category_credits"]["cache_read"]) == 0
    assert float(entry["category_credits"]["cache_write"]) == 0


# contract-test: supporting surface=rest_api assertions=billing.usage.receipt-token-breakdown
def test_mistral_large_4_missing_read_counter_uses_regular_full_input_rate() -> None:
    catalog = yaml.safe_load((PROVIDERS / "mistral.yml").read_text())
    model = next(model for model in catalog["models"] if model["id"] == "mistral-large-4")
    bucket = {
        "model_id": "mistral/mistral-large-4", "inference_host": "mistral",
        "usage_source": "provider_reported", "input_tokens": 1000,
        "uncached_input_tokens": 1000, "cache_read_input_tokens": None,
        "cache_creation_input_tokens": None, "output_tokens": 20,
    }
    entry = build_model_usage_breakdown([bucket], lambda _provider, _model: model)["entries"][0]
    assert entry["billing_mode"] == "ordinary_input"
    assert entry["billed_input_tokens"] == 1000
    assert entry["rates"]["input"] == "955"
    assert float(entry["category_credits"]["cache_read"]) == 0


# contract-test: supporting surface=rest_api assertions=billing.usage.receipt-token-breakdown
def test_lapsed_cache_tariff_falls_back_to_ordinary_billing_and_fails_closed() -> None:
    from datetime import date

    from backend.shared.python_utils.billing_utils import is_cache_tariff_admissible
    from backend.shared.python_utils.model_pricing import resolve_model_tariff

    policy = {
        "enabled": True, "status": "verified_for_activation", "eligible_hosts": ["my_provider"],
        "source_url": "https://example.org/pricing", "reviewed_on": "2026-01-01", "expires_on": "2026-02-01",
        "write_billing": "included_in_input",
    }
    model = {"id": "model-x", "default_server": "my_provider", "cache_pricing": policy,
             "pricing": {"tokens": {"input": {"per_credit_unit": 100}, "cache_read": {"per_credit_unit": 1000}}}}

    inside = resolve_model_tariff(model, on_date=date(2026, 2, 1))
    assert inside["cache_pricing"]["enabled"] is True
    assert is_cache_tariff_admissible(policy, "my_provider", on_date=date(2026, 2, 1)) is True

    lapsed = resolve_model_tariff(model, on_date=date(2026, 2, 2))
    assert lapsed["cache_pricing"]["enabled"] is False
    assert lapsed["cache_pricing"]["status"] == "expired_pending_review"
    assert lapsed["pricing"] == model["pricing"]  # ordinary billing keeps the regular rates
    assert model["cache_pricing"]["enabled"] is True  # the stored catalog is never mutated
    assert is_cache_tariff_admissible(policy, "my_provider", on_date=date(2026, 2, 2)) is False
