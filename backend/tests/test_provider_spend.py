# contract-test-file: infrastructure
"""Test the operator-facing provider spend client and notification schedule."""

from datetime import datetime, timezone
from decimal import Decimal

import httpx
import pytest

from backend.core.api.app.services.provider_spend import ProviderSpendError, ProviderSpendLedger, microusd
from backend.core.api.app.services.provider_spend_alerts import due_alerts, spend_history_alerts

NOW = datetime(2026, 12, 2, 12, tzinfo=timezone.utc)


def test_balance_thresholds_and_expiry_share_notification_event_shape():
    events = due_alerts({
        "pools": [{
            "id": "test-provider", "grant_microusd": 100_000_000, "remaining_microusd": 5_000_000,
            "expires_at": "2026-12-09T12:00:00.000Z", "expired": False,
        }],
        "keys": [{
            "id": "test-provider-key", "expires_at": "2026-12-03T08:00:00.000Z",
        }],
    }, NOW)

    assert [event.stage for event in events] == [
        "credits-50", "credits-80", "credits-95", "credits-expiry-7", "credential-expiry-1",
    ]
    assert "$5.00" in events[0].body
    assert events[0].period == events[3].period
    assert events[-1].source == "test-provider-key"


def test_money_preserves_supplier_microdollars():
    assert microusd(Decimal("0.000001")) == 1
    assert microusd(Decimal("200")) == 200_000_000
    for invalid in ("-1", "nan", "0.0000001", "Infinity"):
        with pytest.raises(ValueError):
            microusd(Decimal(invalid))


@pytest.mark.asyncio
async def test_transaction_error_is_redacted_and_does_not_retry(monkeypatch):
    monkeypatch.setenv("INTERNAL_API_SHARED_TOKEN", "test-token")
    calls = []

    def respond(request: httpx.Request) -> httpx.Response:
        calls.append(request)
        return httpx.Response(503, json={"error": {"code": "private transport detail"}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        with pytest.raises(ProviderSpendError, match="transaction_failed"):
            await ProviderSpendLedger(client).execute("reserve")

    assert len(calls) == 1
    assert calls[0].headers["X-Internal-Service-Token"] == "test-token"
    assert calls[0].url.path == "/provider-spend-transaction/"


def test_cost_anomaly_and_weekly_summary_use_the_same_event_shape():
    monday = datetime(2026, 12, 7, 6, tzinfo=timezone.utc)
    daily = [
        {"pool_id": "test-provider", "day": "2026-12-04", "settled_microusd": 1_000_000, "held_microusd": 0},
        {"pool_id": "test-provider", "day": "2026-12-06", "settled_microusd": 2_000_000, "held_microusd": 4_000_000},
    ]
    events = spend_history_alerts({"daily": daily}, monday)
    assert [event.stage for event in events] == ["daily-anomaly", "weekly-cost"]
    assert "$3.00 settled and $4.00 unresolved" in events[1].body
    assert spend_history_alerts({"daily": daily[1:]}, NOW) == []


@pytest.mark.asyncio
async def test_credit_models_order_by_expiry_and_filter_empty_or_excluded_pools(monkeypatch):
    from datetime import timedelta
    from types import SimpleNamespace

    from backend.apps.ai.utils import provider_credit_routing as routing

    now = datetime.now(timezone.utc)
    catalog = {
        "anthropic": {"models": [{"id": "haiku", "servers": [{"id": "anthropic"}]}]},
        "google": {"models": [{"id": "flash-lite", "servers": [{"id": "google_ai_studio"}]}]},
    }
    snapshot = {
        "pools": [
            {"id": "anthropic-team", "remaining_microusd": 100, "expires_at": (now + timedelta(days=2)).isoformat()},
            {"id": "gemini-project", "remaining_microusd": 100, "expires_at": (now + timedelta(days=1)).isoformat()},
        ],
        "keys": [
            {"id": "anthropic", "pool_id": "anthropic-team"},
            {"id": "google_ai_studio", "pool_id": "gemini-project"},
        ],
    }

    async def ledger(operation, **_data):
        assert operation == "list"
        return snapshot

    monkeypatch.setenv("OPENMATES_PROVIDER_CREDIT_ROUTING", "1")
    monkeypatch.setenv("OPENMATES_PROVIDER_SPEND_MANAGED_KEYS", "anthropic,google_ai_studio")
    monkeypatch.setattr(routing, "_ledger", ledger)
    routes = {
        "anthropic": {"low": "anthropic/haiku"},
        "google_ai_studio": {"low": "google/flash-lite"},
    }
    args = {"routes": routes, "role": "low", "config_manager": SimpleNamespace(get_provider_config=catalog.get)}
    assert list(await routing.eligible_credit_models(**args, preferences={})) == ["google/flash-lite", "anthropic/haiku"]
    snapshot["pools"][1]["remaining_microusd"] = 0
    assert list(await routing.eligible_credit_models(**args, preferences={})) == ["anthropic/haiku"]
    assert await routing.eligible_credit_models(**args, preferences={"disabled_ai_providers": ["anthropic"]}) == {}


@pytest.mark.asyncio
async def test_documented_balance_api_reports_remaining_prepaid_amount():
    from backend.core.api.app.services.provider_balance_sources import openrouter_balance

    def respond(request: httpx.Request) -> httpx.Response:
        assert request.url == "https://openrouter.ai/api/v1/credits"
        assert request.headers["Authorization"] == "Bearer fixture-key"
        return httpx.Response(200, json={"data": {"total_credits": 100.10, "total_usage": 96.125}})

    async with httpx.AsyncClient(transport=httpx.MockTransport(respond)) as client:
        assert await openrouter_balance(client, "fixture-key") == 3_975_000

