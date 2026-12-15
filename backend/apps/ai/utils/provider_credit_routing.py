"""Choose configured credit-backed routes and account for direct model attempts."""

from __future__ import annotations

import logging
import os
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from decimal import ROUND_CEILING, Decimal
from typing import Any, Mapping
from uuid import UUID

import httpx

from backend.apps.ai.processing.model_routing import automatic_model_allowed_servers
from backend.core.api.app.services.provider_spend import ProviderSpendError, ProviderSpendLedger, spend_managed, utc_timestamp
from backend.shared.python_utils.billing_utils import BillingError, calculate_cache_aware_supplier_cost

logger = logging.getLogger(__name__)
_DIRECT_PROVIDERS = {"anthropic": "anthropic", "google_ai_studio": "google"}
_RESERVATION_DURATION = timedelta(minutes=10)


def credit_routing_enabled() -> bool:
    """Allow an operator to activate automatic use of configured credit pools."""
    return os.environ.get("OPENMATES_PROVIDER_CREDIT_ROUTING") == "1"


async def _ledger(operation: str, **data: Any) -> dict[str, Any]:
    async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
        return await ProviderSpendLedger(client).execute(operation, **data)


async def eligible_credit_models(
    *, routes: Mapping[str, Mapping[str, str]], role: str, preferences: Mapping[str, Any] | None,
    config_manager: Any,
) -> dict[str, str]:
    """Return eligible logical model IDs and direct hosts, ordered by pool expiry."""
    if not credit_routing_enabled() or not routes:
        return {}
    try:
        snapshot = await _ledger("list")
    except ProviderSpendError:
        logger.warning("Automatic provider credit selection could not read its ledger")
        return {}
    now = datetime.now(timezone.utc)
    finish = now + _RESERVATION_DURATION
    pools = {pool["id"]: pool for pool in snapshot["pools"]}
    candidates = []
    for key in snapshot["keys"]:
        host = key["id"]
        model = routes.get(host, {}).get(role)
        if not model or host not in _DIRECT_PROVIDERS or not spend_managed(host):
            continue
        provider, _, _ = model.partition("/")
        if provider != _DIRECT_PROVIDERS[host] or host not in automatic_model_allowed_servers(
            model, preferences, config_manager.get_provider_config(provider),
        ):
            continue
        key_expiry = key.get("expires_at")
        if key_expiry and datetime.fromisoformat(key_expiry) <= finish:
            continue
        pool = pools[key["pool_id"]]
        expires = datetime.fromisoformat(pool["expires_at"])
        if pool["remaining_microusd"] <= 0 or expires <= finish:
            continue
        budget = pool.get("budget_microusd")
        if budget is not None and pool["tracked_commitment_microusd"] >= budget:
            continue
        candidates.append((expires, host, model))
    return {model: host for _, host, model in sorted(candidates)}


def _ceil_microusd(usd: str) -> int:
    return int((Decimal(usd) * 1_000_000).to_integral_value(rounding=ROUND_CEILING))


def _upper_bound_cost(
    host: str, pricing: Mapping[str, Any], region: str | None, max_tokens: int | None,
) -> int:
    """Quote a worst-case context and output within a catalogued native model."""
    profile = (pricing.get("supplier_cost_profiles") or {}).get(host, {})
    costs = {**pricing.get("costs", {}), **profile.get("costs", {})}
    input_tokens = costs.get("input_per_million_token", {}).get("max_context")
    output_tokens = pricing.get("features", {}).get("max_output_tokens")
    # Claude catalogs without an explicit output property use their full
    # context bound. It includes every generated token, including thinking.
    if host == "anthropic":
        # Anthropic's max_tokens includes both visible and thinking output.
        configured_output_cap = max_tokens if max_tokens is not None else 16_384
        output_tokens = min(output_tokens, configured_output_cap) if type(output_tokens) is int else configured_output_cap
    if type(input_tokens) is not int or type(output_tokens) is not int or min(input_tokens, output_tokens) <= 0:
        raise ProviderSpendError("Provider spend guard has no finite model token limits")
    bands = profile.get("context_bands", {})
    tiers = profile.get("service_tiers", {})
    candidates = []
    for band in ("standard", *bands):
        for tier in ("standard", *tiers):
            for cache_mode in ("none", "read", "write", "write_1h"):
                if cache_mode == "read" and not any(k in costs for k in (
                    "cache_read_per_million_token", "cached_input_per_million_token",
                )):
                    continue
                if cache_mode == "write" and "cache_write_per_million_token" not in costs:
                    continue
                if cache_mode == "write_1h" and (
                    "cache_write_1h_per_million_token" not in costs
                    or host not in pricing.get("cache_pricing", {}).get("cache_write_1h_hosts", [host])
                ):
                    continue
                uncached = input_tokens if cache_mode == "none" else 0
                reads = input_tokens if cache_mode == "read" else 0
                writes = input_tokens if cache_mode.startswith("write") else 0
                long_writes = writes if cache_mode == "write_1h" else 0
                cost = calculate_cache_aware_supplier_cost(
                    usage={
                        "input_tokens": input_tokens, "uncached_input_tokens": uncached,
                        "output_tokens": output_tokens, "cache_read_input_tokens": reads,
                        "cache_creation_input_tokens": writes, "cache_creation_1h_input_tokens": long_writes,
                        "cache_creation_5m_input_tokens": writes - long_writes,
                    },
                    model_pricing_details=pricing, inference_host=host, region=region,
                    context_band=band, service_tier=tier,
                )
                if not cost["upper_bound_complete"]:
                    raise ProviderSpendError("Provider spend guard has no complete supplier tariff")
                candidates.append(_ceil_microusd(cost["cost_upper_bound_usd"]))
    return max(1, *candidates)


@dataclass(frozen=True)
class SupplierReservation:
    """Retain the provider cost snapshot for one admitted native attempt."""

    attempt_id: str
    host: str
    pricing: Mapping[str, Any]
    region: str | None

    async def settle(self, usage: Mapping[str, Any]) -> None:
        """Charge reported supplier usage or leave the original hold intact."""
        try:
            accounted = dict(usage)
            if self.host == "google_ai_studio" and accounted["cache_read_input_tokens"] is None:
                # The guarded request disables explicit cache creation and
                # all inclusive prompt tokens can be priced at the higher
                # ordinary input rate when implicit reads are undisclosed.
                accounted["cache_read_input_tokens"] = 0
            if self.host == "google_ai_studio" and accounted["cache_creation_input_tokens"] is None:
                accounted["cache_creation_input_tokens"] = 0
            result = calculate_cache_aware_supplier_cost(
                usage=accounted, model_pricing_details=self.pricing, inference_host=self.host,
                region=self.region, service_tier=usage.get("service_tier"),
            )
            if result["upper_bound_complete"]:
                await _ledger("settle", attempt_id=self.attempt_id,
                              actual_microusd=_ceil_microusd(result["cost_upper_bound_usd"]))
        except (BillingError, ProviderSpendError):
            logger.warning("Provider spend settlement could not reconcile the attempt; hold retained")


async def reserve_supplier_attempt(
    *, attempt_id: str, host: str, pricing: Mapping[str, Any] | None,
    region: str | None, credit_only: bool, max_tokens: int | None = None,
) -> SupplierReservation | None:
    """Deny unpriced or underfunded managed traffic before supplier dispatch."""
    if not credit_only and not spend_managed(host):
        return None
    if host not in _DIRECT_PROVIDERS or not pricing:
        raise ProviderSpendError("Managed provider has no supported direct supplier tariff")
    upper = _upper_bound_cost(host, pricing, region, max_tokens)
    operation_id = str(UUID(attempt_id))
    result = await _ledger(
        "reserve", attempt_id=operation_id, key_id=host, upper_bound_microusd=upper,
        finish_by=utc_timestamp(datetime.now(timezone.utc) + _RESERVATION_DURATION),
        credit_only=credit_only,
    )
    if result.get("admitted") is not True:
        raise ProviderSpendError("Provider credit or budget admission declined")
    return SupplierReservation(operation_id, host, pricing, region)
