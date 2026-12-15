"""Documented provider balance reads for the shared spend monitoring job."""

from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

from backend.core.api.app.services.provider_spend import ProviderSpendError, microusd

# OpenRouter's management API reports the total credits purchased and used.
# https://openrouter.ai/docs/api/api-reference/credits/get-remaining-credits
_OPENROUTER_BALANCE = "https://openrouter.ai/api/v1/credits"


async def openrouter_balance(client: httpx.AsyncClient, management_key: str) -> int:
    """Read the available USD balance without enabling any inference route."""
    try:
        response = await client.get(
            _OPENROUTER_BALANCE, headers={"Authorization": f"Bearer {management_key}"},
            follow_redirects=False,
        )
        response.raise_for_status()
        data: dict[str, Any] = response.json(parse_float=Decimal)["data"]
        total = Decimal(str(data["total_credits"]))
        used = Decimal(str(data["total_usage"]))
        if not total.is_finite() or not used.is_finite() or min(total, used) < 0:
            raise ValueError("Invalid balance")
        return microusd(max(Decimal(0), total - used).quantize(Decimal("0.000001"), rounding="ROUND_DOWN"))
    except (httpx.HTTPError, InvalidOperation, ValueError, KeyError, TypeError) as exc:
        raise ProviderSpendError("Provider balance read failed") from exc
