"""Reserve supplier spend before creating or extending a hosted E2B sandbox."""

from __future__ import annotations

import os
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta, timezone
from typing import Any, TypeVar
from uuid import uuid4

import httpx

from backend.core.api.app.services.provider_spend import (
    ProviderSpendError,
    ProviderSpendLedger,
    execute_sync,
    spend_managed,
    utc_timestamp,
)

_SDK_DEFAULT_RUNTIME_SECONDS = 300
_CONTROL_PLANE_ALLOWANCE_SECONDS = 60
_Result = TypeVar("_Result")


def _runtime_hold(seconds: int) -> dict[str, Any]:
    """Use the operator's upper rate for the largest enabled sandbox template."""
    rate = os.getenv("OPENMATES_E2B_MICROUSD_PER_SECOND_LIMIT", "")
    if not rate.isascii() or not rate.isdecimal() or len(rate) > 7 or int(rate) <= 0:
        raise ProviderSpendError("Managed E2B needs an explicit per-second supplier rate cap")
    if type(seconds) is not int or seconds <= 0:
        raise ProviderSpendError("Managed E2B needs a bounded sandbox timeout")
    return {
        "key_id": "e2b",
        "attempt_id": str(uuid4()),
        "upper_bound_microusd": seconds * int(rate),
        "finish_by": utc_timestamp(datetime.now(timezone.utc) + timedelta(
            seconds=seconds + _CONTROL_PLANE_ALLOWANCE_SECONDS,
        )),
    }


def _admitted(result: dict[str, Any]) -> None:
    if result.get("admitted") is not True:
        raise ProviderSpendError("E2B credit or budget admission declined")


def guarded_e2b_call(
    call: Callable[..., _Result], *args: Any,
    supplier_runtime_seconds: int | None = None, **kwargs: Any,
) -> _Result:
    """Guard a sync launch, resume or extension and retain its runtime ceiling."""
    if spend_managed("e2b"):
        seconds = supplier_runtime_seconds if supplier_runtime_seconds is not None else kwargs.get("timeout")
        if seconds is None:
            seconds = _SDK_DEFAULT_RUNTIME_SECONDS
            kwargs["timeout"] = seconds
        with httpx.Client(timeout=5.0, trust_env=False) as client:
            _admitted(execute_sync(client, "reserve", **_runtime_hold(seconds)))
        kwargs["retries"] = 0
        kwargs["request_timeout"] = min(kwargs.get("request_timeout") or 30, 30)
    return call(*args, **kwargs)


async def guarded_async_e2b_call(
    call: Callable[..., Awaitable[_Result]], *args: Any,
    supplier_runtime_seconds: int | None = None, **kwargs: Any,
) -> _Result:
    """Guard the async SDK path with the same account and runtime ceiling."""
    if spend_managed("e2b"):
        seconds = supplier_runtime_seconds if supplier_runtime_seconds is not None else kwargs.get("timeout")
        if seconds is None:
            seconds = _SDK_DEFAULT_RUNTIME_SECONDS
            kwargs["timeout"] = seconds
        async with httpx.AsyncClient(timeout=5.0, trust_env=False) as client:
            _admitted(await ProviderSpendLedger(client).execute("reserve", **_runtime_hold(seconds)))
        kwargs["retries"] = 0
        kwargs["request_timeout"] = min(kwargs.get("request_timeout") or 30, 30)
    return await call(*args, **kwargs)
