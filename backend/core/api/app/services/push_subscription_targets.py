# backend/core/api/app/services/push_subscription_targets.py
#
# Pure helpers for serializing OpenMates push notification targets.
# Browser Web Push and native APNs registrations share one persisted user field,
# so these utilities preserve all devices while remaining readable from tests
# without importing FastAPI route dependencies.

import hashlib
import json
import os
from typing import Any, Optional


MULTI_PUSH_SUBSCRIPTION_TYPE = "multi"


def _retire_processing_activity_registration(target: dict[str, Any]) -> dict[str, Any]:
    """Strip obsolete ActivityKit tokens while retaining completion registration."""
    return {key: value for key, value in target.items()
            if key not in {"activity_start_token", "activity_owner", "activity_input_push_token"}}



def normalize_push_subscription_targets(subscription_json: Optional[str]) -> list[dict[str, Any]]:
    """Return push targets from legacy single-target or v1 multi-target storage."""
    if not subscription_json:
        return []
    try:
        subscription = json.loads(subscription_json)
    except (json.JSONDecodeError, TypeError):
        return []
    if not isinstance(subscription, dict):
        return []

    if subscription.get("type") == MULTI_PUSH_SUBSCRIPTION_TYPE:
        targets = subscription.get("targets")
        if not isinstance(targets, list):
            return []
        return [_retire_processing_activity_registration(target) for target in targets
                if isinstance(target, dict) and push_target_id(target)]

    if push_target_id(subscription):
        target = _retire_processing_activity_registration(subscription)
        if not target.get("type"):
            target["type"] = "web"
        return [target]
    return []


def merge_push_subscription_target(existing_subscription_json: Optional[str], target: dict[str, Any]) -> str:
    """Merge or replace one browser/APNs target without dropping other devices."""
    target_id = push_target_id(target)
    if not target_id:
        raise ValueError("Push subscription target is missing a stable identifier")

    apns_address = _apns_delivery_address(target)
    targets = [
        existing
        for existing in normalize_push_subscription_targets(existing_subscription_json)
        if push_target_id(existing) != target_id
        and (apns_address is None or _apns_delivery_address(existing) != apns_address)
    ]
    targets.append(_retire_processing_activity_registration(target))
    return json.dumps(
        {"type": MULTI_PUSH_SUBSCRIPTION_TYPE, "targets": targets},
        separators=(",", ":"),
    )


def apns_uses_sandbox(target: dict[str, Any]) -> bool:
    """Resolve the provider environment for current and legacy registrations."""
    environment = str(target.get("environment") or "").strip().lower()
    if environment in {"sandbox", "production"}:
        return environment == "sandbox"
    return os.getenv("APNS_USE_SANDBOX", "false").lower() == "true"


def _apns_delivery_address(target: dict[str, Any]) -> tuple[str, str, bool] | None:
    if target.get("type") != "apns":
        return None
    token = str(target.get("token") or "").strip()
    platform = str(target.get("platform") or "apns").strip().lower()
    if not token or platform not in {"apns", "ios", "macos", "watchos"}:
        return None
    # APNs has one app topic for iOS and macOS and a separate topic for watchOS.
    return (token, "watch" if platform == "watchos" else "app", apns_uses_sandbox(target))


def push_delivery_targets(targets: list[Any]) -> list[dict[str, Any]]:
    """Deliver to the latest stored registration for each APNs address."""
    entries = [(target, _apns_delivery_address(target)) for target in targets if isinstance(target, dict)]
    last_by_address = {address: index for index, (_, address) in enumerate(entries) if address is not None}
    return [
        target for index, (target, address) in enumerate(entries)
        if address is None or last_by_address[address] == index
    ]


def remove_push_subscription_targets(existing_subscription_json: Optional[str], target_type: str) -> tuple[str | None, bool]:
    """Remove targets of a type and return serialized storage plus enabled flag."""
    targets = [
        target
        for target in normalize_push_subscription_targets(existing_subscription_json)
        if target.get("type", "web") != target_type
    ]
    if not targets:
        return None, False
    return (
        json.dumps({"type": MULTI_PUSH_SUBSCRIPTION_TYPE, "targets": targets}, separators=(",", ":")),
        True,
    )


def remove_push_subscription_target(
    existing_subscription_json: Optional[str],
    target: dict[str, Any],
) -> tuple[str | None, bool]:
    """Remove one stable target without unregistering a user's other devices."""
    target_id = push_target_id(target)
    if not target_id:
        raise ValueError("Push subscription target is missing a stable identifier")
    targets = [
        existing
        for existing in normalize_push_subscription_targets(existing_subscription_json)
        if push_target_id(existing) != target_id
    ]
    if not targets:
        return None, False
    return (
        json.dumps({"type": MULTI_PUSH_SUBSCRIPTION_TYPE, "targets": targets}, separators=(",", ":")),
        True,
    )


def push_target_id(target: dict[str, Any]) -> Optional[str]:
    target_type = target.get("type", "web")
    if target_type == "apns":
        device_id = str(target.get("device_id") or "").strip()
        if device_id:
            return "apns-device:" + hashlib.sha256(device_id.encode()).hexdigest()
        token = str(target.get("token") or "").strip()
        if token:
            return "apns:" + hashlib.sha256(token.encode()).hexdigest()
        return None
    endpoint = str(target.get("endpoint") or "").strip()
    if endpoint:
        return "web:" + hashlib.sha256(endpoint.encode()).hexdigest()
    return None
