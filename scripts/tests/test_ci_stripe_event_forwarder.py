"""Tests for the sandbox Stripe event forwarder used by private-cloud CI."""

import hashlib
import hmac

from scripts import ci_stripe_event_forwarder as forwarder


# contract-test: tooling
def test_signature_matches_stripe_scheme():
    header = forwarder.sign_stripe_payload("whsec_example", b'{"id":"evt_1"}', 1700000000)
    expected = hmac.new(
        b"whsec_example", b'1700000000.{"id":"evt_1"}', hashlib.sha256
    ).hexdigest()
    assert header == f"t=1700000000,v1={expected}"


# contract-test: tooling
def test_selects_only_new_forwarded_events_oldest_first():
    listing = {
        "data": [
            {"id": "evt_new", "type": "payment_intent.succeeded", "created": 20},
            {"id": "evt_old", "type": "checkout.session.completed", "created": 10},
            {"id": "evt_seen", "type": "payment_intent.succeeded", "created": 5},
            {"id": "evt_other", "type": "customer.created", "created": 1},
        ]
    }
    selected = forwarder.select_new_events(listing, {"evt_seen"})
    assert [event["id"] for event in selected] == ["evt_old", "evt_new"]


# contract-test: tooling
def test_main_refuses_without_test_mode_key(monkeypatch):
    monkeypatch.setenv("STRIPE_KEY", "sk_live_example")
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_example")
    assert forwarder.main() == 2
