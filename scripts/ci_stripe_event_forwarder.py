#!/usr/bin/env python3
"""Deliver sandbox Stripe events to the isolated stack without public exposure.

The isolated CI stack cannot receive Stripe webhooks (no public address, by
rule). This process runs on the CI runner, reads the genuine events of the
Stripe *test-mode* account over an outbound HTTPS connection and posts each one
to the local API's own ``/v1/payments/webhook`` signed with the sandbox webhook
secret, exactly like a webhook delivery. The API still verifies the signature
and parses the event with its production code; nothing is bypassed.

Secrets arrive only through the environment (``STRIPE_KEY`` and
``STRIPE_WEBHOOK_SECRET``) and are never printed or logged.
"""

from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Callable

EVENTS_URL = "https://api.stripe.com/v1/events"
WEBHOOK_URL = "http://localhost:8000/v1/payments/webhook"
POLL_SECONDS = 2.0
# Events the payment webhook acts on; other types are never forwarded.
FORWARDED_TYPES = frozenset(
    {
        "payment_intent.succeeded",
        "payment_intent.payment_failed",
        "checkout.session.completed",
        "checkout.session.async_payment_succeeded",
        "checkout.session.async_payment_failed",
        "charge.refunded",
        "charge.dispute.created",
        "refund.updated",
    }
)


def sign_stripe_payload(secret: str, body: bytes, timestamp: int) -> str:
    """Return a ``Stripe-Signature`` header value for ``body``."""
    signed = f"{timestamp}.".encode() + body
    digest = hmac.new(secret.encode(), signed, hashlib.sha256).hexdigest()
    return f"t={timestamp},v1={digest}"


def select_new_events(listing: dict, seen: set[str]) -> list[dict]:
    """Oldest-first events of a forwarded type that were not delivered yet."""
    events = [
        event
        for event in listing.get("data", [])
        if event.get("id") not in seen and event.get("type") in FORWARDED_TYPES
    ]
    return sorted(events, key=lambda event: event.get("created", 0))


def fetch_events(key: str, since: int) -> dict:
    """List test-mode events created at or after ``since``."""
    query = urllib.parse.urlencode({"created[gte]": since, "limit": 100})
    token = base64.b64encode(f"{key}:".encode()).decode()
    request = urllib.request.Request(
        f"{EVENTS_URL}?{query}", headers={"Authorization": f"Basic {token}"}
    )
    with urllib.request.urlopen(request, timeout=20) as response:
        return json.loads(response.read())


def deliver(secret: str, event: dict, now: Callable[[], float] = time.time) -> int:
    """Post one event to the local webhook and return the HTTP status."""
    body = json.dumps(event, separators=(",", ":")).encode()
    header = sign_stripe_payload(secret, body, int(now()))
    request = urllib.request.Request(
        WEBHOOK_URL,
        data=body,
        headers={"Stripe-Signature": header, "Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status
    except urllib.error.HTTPError as error:
        return error.code


def main() -> int:
    key = os.environ.get("STRIPE_KEY", "")
    secret = os.environ.get("STRIPE_WEBHOOK_SECRET", "")
    if not key.startswith(("sk_test_", "rk_test_")) or not secret:
        print("forwarder_refused: test-mode credentials are missing or not test-mode")
        return 2
    since = int(time.time()) - 5
    seen: set[str] = set()
    print("forwarder_started", flush=True)
    while True:
        try:
            listing = fetch_events(key, since)
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as error:
            print(f"forwarder_poll_failed: {type(error).__name__}", flush=True)
            time.sleep(POLL_SECONDS)
            continue
        for event in select_new_events(listing, seen):
            status = deliver(secret, event)
            seen.add(event["id"])
            print(f"forwarded {event['type']} {event['id']} -> {status}", flush=True)
        time.sleep(POLL_SECONDS)


if __name__ == "__main__":
    sys.exit(main())
