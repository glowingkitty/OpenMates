"""Manage provider balances and credential expiry from the local API container."""

import argparse
import asyncio
import json
from datetime import datetime
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

from backend.core.api.app.services.provider_spend import (
    ProviderSpendError,
    ProviderSpendLedger,
    microusd,
    utc_timestamp,
)


def money(value: str) -> int:
    """Parse an operator-entered dollar amount."""
    try:
        return microusd(Decimal(value))
    except (InvalidOperation, ValueError) as exc:
        raise argparse.ArgumentTypeError("Enter a nonnegative USD amount with up to six decimal places") from exc


def timestamp(value: str) -> str:
    """Parse an ISO timestamp with an explicit UTC offset."""
    try:
        return utc_timestamp(datetime.fromisoformat(value))
    except ValueError as exc:
        raise argparse.ArgumentTypeError("Enter an ISO datetime with timezone, such as 2027-01-31T23:59:59Z") from exc


def parser() -> argparse.ArgumentParser:
    """Build the host-operator command line."""
    result = argparse.ArgumentParser(description=__doc__)
    commands = result.add_subparsers(dest="operation", required=True)
    commands.add_parser("list", help="Show balances and credential expiry")
    commands.add_parser("spend-history", help="Show completed days of settled and unresolved spend")
    create = commands.add_parser("create-pool", help="Record a provider credit pool")
    create.add_argument("pool_id")
    create.add_argument("--grant", dest="grant_microusd", type=money, required=True, metavar="USD")
    create.add_argument("--remaining", dest="remaining_microusd", type=money, required=True, metavar="USD")
    create.add_argument("--expires-at", type=timestamp, required=True)
    create.add_argument("--monthly-grant", dest="monthly_grant_microusd", type=money, metavar="USD")
    create.add_argument("--budget", dest="budget_microusd", type=money, metavar="USD")
    create.add_argument("--balance-source", choices=("openrouter",), help="Fetch the balance via the provider's management API")
    create.add_argument("--allow-paid", action="store_true")
    reconcile = commands.add_parser("reconcile-pool", help="Record a new provider-observed remaining balance")
    reconcile.add_argument("pool_id")
    reconcile.add_argument("remaining_microusd", type=money, metavar="USD")
    paid = commands.add_parser("set-paid", help="Explicitly allow or forbid paid usage")
    paid.add_argument("pool_id")
    paid.add_argument("policy", choices=("allow", "forbid"))
    budget = commands.add_parser("set-budget", help="Set a pool's spend cap or remove it")
    budget.add_argument("pool_id")
    budget.add_argument("budget_microusd", type=lambda value: None if value == "unlimited" else money(value), metavar="USD|unlimited")
    bind = commands.add_parser("bind-key", help="Record a provider credential slot and its optional expiry")
    bind.add_argument("key_id")
    bind.add_argument("pool_id")
    bind.add_argument("--expires-at", type=timestamp)
    return result


async def run(operation: str, parameters: dict[str, Any]) -> dict[str, Any]:
    """Execute an operator command against the local server's ledger."""
    async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
        return await ProviderSpendLedger(client).execute(operation, **parameters)


def main() -> None:
    """Print a redacted JSON result suitable for host automation."""
    arguments = parser()
    parameters = vars(arguments.parse_args())
    operation = parameters.pop("operation").replace("-", "_")
    if operation == "set_paid":
        parameters["allow_paid"] = parameters.pop("policy") == "allow"
    try:
        result = asyncio.run(run(operation, parameters))
    except ProviderSpendError as exc:
        arguments.exit(1, f"{exc}\n")
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
