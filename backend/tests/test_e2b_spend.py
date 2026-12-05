# contract-test-file: infrastructure
"""Test supplier admission before starting an E2B runtime."""

import pytest

from backend.core.api.app.services.provider_spend import ProviderSpendError


def test_e2b_budget_rejection_happens_before_the_provider_sdk(monkeypatch):
    from backend.shared.providers import e2b_spend

    def reserve(_client, operation, **hold):
        assert operation == "reserve"
        assert hold["key_id"] == "e2b"
        assert hold["upper_bound_microusd"] == 2_500
        return {"admitted": False}

    def sandbox(*_args, **_kwargs):
        pytest.fail("No paid sandbox may start after a refused reservation")

    monkeypatch.setenv("OPENMATES_PROVIDER_SPEND_MANAGED_KEYS", "e2b")
    monkeypatch.setenv("OPENMATES_E2B_MICROUSD_PER_SECOND_LIMIT", "125")
    monkeypatch.setattr(e2b_spend, "execute_sync", reserve)
    with pytest.raises(ProviderSpendError, match="admission declined"):
        e2b_spend.guarded_e2b_call(sandbox, timeout=20)


@pytest.mark.asyncio
async def test_managed_e2b_resume_sends_one_bounded_request(monkeypatch):
    from backend.shared.providers import e2b_spend

    async def reserve(_ledger, operation, **hold):
        assert operation == "reserve"
        assert hold["upper_bound_microusd"] == 2_500
        return {"admitted": True}

    async def sandbox(sandbox_id, **kwargs):
        assert sandbox_id == "sandbox-running"
        assert kwargs == {"timeout": 20, "retries": 0, "request_timeout": 30}
        return "resumed"

    monkeypatch.setenv("OPENMATES_PROVIDER_SPEND_MANAGED_KEYS", "e2b")
    monkeypatch.setenv("OPENMATES_E2B_MICROUSD_PER_SECOND_LIMIT", "125")
    monkeypatch.setattr(e2b_spend.ProviderSpendLedger, "execute", reserve)
    assert await e2b_spend.guarded_async_e2b_call(sandbox, "sandbox-running", timeout=20) == "resumed"
