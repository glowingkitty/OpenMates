"""The independently permissioned writer for ordinary billing records."""

import os
from functools import lru_cache

import httpx

from backend.core.api.app.services.data_layer_client import LoopBoundClient, create_client, create_sync_client

_BACKEND = "OPENMATES_BILLING_ITEMS_BACKEND"
_TOKEN_ENV = "OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN"
_COLLECTIONS = frozenset({
    "apple_iap_transactions", "billing_order_contexts", "billing_profiles", "creator_income",
    "credit_notes", "credit_purchase_settlements", "gift_cards", "invoice_ciphertext_versions", "invoices", "pending_bank_transfers", "redeemed_gift_cards",
    "referral_attributions", "referral_campaigns", "referral_profiles", "referral_rewards",
})


def selects(collection: str) -> bool:
    """Keep billing records out of the everyday write workload."""
    backend = os.getenv(_BACKEND, "directus")
    if collection not in _COLLECTIONS or backend == "directus":
        return False
    if backend != "rust":
        raise ValueError(f"Invalid value for {_BACKEND}")
    return True


def relative_path(items_path: str) -> str:
    """Keep the original collection, item ID and query after a private prefix."""
    return f"/internal/v1/billing-items/{items_path.removeprefix('/items/')}"


@lru_cache(maxsize=1)
def async_writer() -> LoopBoundClient | None:
    return create_client(_BACKEND, _TOKEN_ENV)


@lru_cache(maxsize=1)
def sync_writer() -> httpx.Client | None:
    return create_sync_client(_BACKEND, _TOKEN_ENV)
