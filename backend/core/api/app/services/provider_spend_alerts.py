"""Shared operational notifications for supplier accounts and credentials."""

from __future__ import annotations

import logging
from dataclasses import dataclass
from datetime import datetime, timedelta
from decimal import Decimal
from typing import TYPE_CHECKING, Any, Mapping

import httpx

from backend.core.api.app.services.provider_balance_sources import openrouter_balance
from backend.core.api.app.services.provider_spend import ProviderSpendError, ProviderSpendLedger

if TYPE_CHECKING:
    from backend.core.api.app.services.cache import CacheService
    from backend.core.api.app.services.directus import DirectusService
    from backend.core.api.app.services.email_template import EmailTemplateService
    from backend.core.api.app.utils.secrets_manager import SecretsManager

logger = logging.getLogger(__name__)
_CREDIT_THRESHOLDS = (50, 80, 95)
_EXPIRY_DAYS = (7, 3, 1)
_MIN_ANOMALY_MICROUSD = 1_000_000


@dataclass(frozen=True)
class ProviderSpendAlert:
    """An operator email event deduplicated by source, period, and stage."""

    source: str
    period: str
    stage: str
    title: str
    body: str


def _expiry_alert(
    *, name: str, expiry: str, now: datetime, kind: str, action: str,
) -> ProviderSpendAlert | None:
    expiry_time = datetime.fromisoformat(expiry)
    days = (expiry_time.date() - now.date()).days
    if days not in _EXPIRY_DAYS:
        return None
    return ProviderSpendAlert(
        name, expiry_time.isoformat(), f"{kind}-expiry-{days}",
        f"{name} {kind} expires in {days} days",
        f"{name} {kind} expires at {expiry_time:%Y-%m-%d %H:%M UTC}. {action}",
    )


def due_alerts(snapshot: Mapping[str, Any], now: datetime) -> list[ProviderSpendAlert]:
    """Evaluate provider credit thresholds and expiry on the daily UTC schedule."""
    alerts = []
    for pool in snapshot["pools"]:
        name = pool["id"]
        period = datetime.fromisoformat(pool["expires_at"]).isoformat()
        remaining = pool["remaining_microusd"]
        grant = pool["grant_microusd"]
        if not pool["expired"] and grant > 0:
            for threshold in _CREDIT_THRESHOLDS:
                if (grant - remaining) * 100 >= grant * threshold:
                    dollars = Decimal(max(remaining, 0)) / 1_000_000
                    alerts.append(ProviderSpendAlert(
                        name, period, f"credits-{threshold}",
                        f"{name} reached {threshold}% of its provider credits",
                        f"Estimated available balance is ${dollars:.2f}. Check the provider's billing console.",
                    ))
        budget = pool.get("budget_microusd")
        commitment = pool.get("tracked_commitment_microusd", 0)
        if budget and not pool["expired"]:
            for threshold in _CREDIT_THRESHOLDS:
                if commitment * 100 >= budget * threshold:
                    alerts.append(ProviderSpendAlert(
                        name, period, f"budget-{threshold}",
                        f"{name} reached {threshold}% of its supplier budget",
                        f"Settled and reserved spend totals {_usd(commitment)} of the {_usd(budget)} budget.",
                    ))
        expiry = _expiry_alert(
            name=name, expiry=period, now=now, kind="credits",
            action="Check the provider's billing console for the next grant.",
        )
        if expiry:
            alerts.append(expiry)
    for key in snapshot["keys"]:
        if key["expires_at"]:
            expiry = _expiry_alert(
                name=key["id"], expiry=key["expires_at"], now=now, kind="credential",
                action="Create a replacement in the provider console, update the server secret, and record its expiry.",
            )
            if expiry:
                alerts.append(expiry)
    return alerts


def _usd(value: int) -> str:
    return f"${Decimal(value) / 1_000_000:.2f}"


def spend_history_alerts(history: Mapping[str, Any], now: datetime) -> list[ProviderSpendAlert]:
    """Evaluate settled spend spikes and summarize the preceding week on Monday."""
    today = now.date()
    yesterday = (today - timedelta(days=1)).isoformat()
    first_week_day = (today - timedelta(days=7)).isoformat()
    by_pool: dict[str, list[dict[str, Any]]] = {}
    for entry in history["daily"]:
        by_pool.setdefault(entry["pool_id"], []).append(entry)
    alerts = []
    weekly_lines = []
    for pool_id, entries in sorted(by_pool.items()):
        prior = sum(entry["settled_microusd"] for entry in entries if entry["day"] < yesterday)
        recent = next((entry["settled_microusd"] for entry in entries if entry["day"] == yesterday), 0)
        # A first observed day has no baseline. Compare seven prior calendar
        # days once the ledger has observed settled spend in that window.
        if prior > 0 and recent >= _MIN_ANOMALY_MICROUSD and recent * 7 >= prior * 2:
            alerts.append(ProviderSpendAlert(
                pool_id, yesterday, "daily-anomaly", f"{pool_id} supplier spend rose",
                f"Tracked spend was {_usd(recent)} on {yesterday}, at least double its previous seven-day average.",
            ))
        if today.weekday() == 0:
            week = [entry for entry in entries if entry["day"] >= first_week_day]
            settled = sum(entry["settled_microusd"] for entry in week)
            held = sum(entry["held_microusd"] for entry in week)
            if settled or held:
                weekly_lines.append(f"{pool_id} {_usd(settled)} settled and {_usd(held)} unresolved.")
    if weekly_lines:
        alerts.append(ProviderSpendAlert(
            "weekly", yesterday, "weekly-cost", "Weekly supplier costs",
            f"Tracked supplier costs from {first_week_day} to {yesterday}. " + " ".join(weekly_lines),
        ))
    return alerts


async def collect_provider_spend_alerts(
    now: datetime, secrets: SecretsManager | None = None,
) -> list[ProviderSpendAlert]:
    """Refresh documented balance sources and evaluate operational alerts."""
    from backend.core.api.app.utils.secrets_manager import SecretsManager

    temporary_secrets = None
    try:
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            ledger = ProviderSpendLedger(client)
            snapshot = await ledger.execute("list")
            for pool in snapshot["pools"]:
                if pool.get("balance_source") != "openrouter" or pool["expired"]:
                    continue
                try:
                    if secrets is None:
                        if temporary_secrets is None:
                            temporary_secrets = SecretsManager()
                            await temporary_secrets.initialize()
                        secrets = temporary_secrets
                    key = await secrets.get_secret(
                        "kv/data/providers/openrouter", "management_key", log_missing=False,
                    )
                    if not key:
                        logger.warning("Provider balance refresh needs its configured management key")
                        continue
                    balance = await openrouter_balance(client, key)
                    observed = min(balance, pool["grant_microusd"])
                    pool.update(await ledger.execute(
                        "reconcile_pool", pool_id=pool["id"], remaining_microusd=observed,
                        expected_commitment_microusd=pool["tracked_commitment_microusd"],
                        expected_period_end=pool["expires_at"],
                        expected_balance_microusd=pool["remaining_microusd"],
                    ))
                except ProviderSpendError:
                    logger.warning("Could not reconcile the provider balance; keeping the last recorded estimate")
            alerts = due_alerts(snapshot, now)
            if snapshot["pools"]:
                history = await ledger.execute("spend_history")
                alerts.extend(spend_history_alerts(history, now))
            return alerts
    finally:
        if temporary_secrets is not None:
            await temporary_secrets.aclose()


async def deliver_provider_spend_alerts(
    *, directus: DirectusService, cache: CacheService, email: EmailTemplateService,
    recipient: str, environment: str, alerts: list[ProviderSpendAlert],
) -> None:
    """Deliver due events through the existing deduplicated email service."""
    from backend.core.api.app.services.email_delivery_guard import send_email_once

    label = environment.replace("_", " ").upper()
    for alert in alerts:
        sent, status = await send_email_once(
            directus=directus,
            email_template_service=email,
            email_type="provider-spend",
            campaign_key=f"{environment}/{alert.source}/{alert.period}",
            recipient_kind="operator",
            recipient_id=environment,
            recipient_email=recipient,
            template="provider_spend_alert",
            context={"environment_label": label, "title": alert.title, "body": alert.body},
            subject=f"[{label}] {alert.title}",
            stage=alert.stage,
            retry_cache=cache,
        )
        if not sent:
            logger.info("Provider spend notification delivery status: %s", status)
