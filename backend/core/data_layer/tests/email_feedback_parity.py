"""Exercise the mail feedback version and permanent-state fences on real Postgres."""

import hashlib
import os
import uuid
from concurrent.futures import ThreadPoolExecutor

import httpx

from items_gateway_support import GATEWAY_URL, admin_token, make_clients


COLLECTION = "/items/email_delivery_suppressions"
LEGACY_PATH = "/email-delivery-feedback/"
RUST_PATH = "/internal/v1/email-delivery-feedback"


def fixture() -> dict:
    recipient_hash = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
    return {
        "id": str(uuid.uuid5(uuid.NAMESPACE_URL, f"email-feedback:ci:{recipient_hash}")),
        "recipient_hash": recipient_hash,
        "environment": "ci",
        "status": "clear",
        "reason_code": "delivered",
        "last_event_at": "2026-02-01T10:00:00.000Z",
        "last_event_hash": "1" * 64,
        "suppressed_until": None,
        "recent_failures": [],
        "version": 1,
    }


def request(row: dict) -> dict:
    return {"id": row["id"], "expected_version": row["version"] - 1, "data": row}


def main() -> None:
    """Prove both rollback directions, exact row equality and permission fences."""
    first, second = fixture(), fixture()
    old, reader = make_clients(admin_token())
    with (
        old,
        reader,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_EMAIL_FEEDBACK_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as writer,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ITEMS_WRITE_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as creator,
    ):
        assert old.post(COLLECTION, json=first).status_code == 200
        assert creator.post(COLLECTION, json=second).status_code == 200
        transition = {
            "status": "temporary",
            "reason_code": "mailbox_full",
            "last_event_at": "2026-02-01T11:00:00.125Z",
            "last_event_hash": "2" * 64,
            "suppressed_until": "2026-02-01T17:00:00.125Z",
            "recent_failures": [{"hash": "3" * 64, "at": "2026-02-01T11:00:00.125Z"}],
            "version": 2,
        }
        first_update, second_update = {**first, **transition}, {**second, **transition}
        assert reader.post(RUST_PATH, json=request(second_update)).status_code == 403
        assert creator.post(RUST_PATH, json=request(second_update)).status_code == 403
        assert creator.patch(f"{COLLECTION}/{second['id']}", json={"status": "permanent"}).is_error
        reference = old.post(LEGACY_PATH, json=request(first_update))
        migrated = writer.post(RUST_PATH, json=request(second_update))
        assert reference.status_code == migrated.status_code == 200
        left, right = reference.json()["data"], migrated.json()["data"]
        assert {**left, "id": second["id"], "recipient_hash": second["recipient_hash"]} == right
        assert writer.post(RUST_PATH, json=request(second_update)).status_code == 409

        invalid = {**second_update, "recipient_hash": first["recipient_hash"], "version": 3}
        responses = (old.post(LEGACY_PATH, json=request(invalid)), writer.post(RUST_PATH, json=request(invalid)))
        assert all(response.status_code == 400 for response in responses)
        assert responses[0].json() == responses[1].json() == {"error": {"code": "invalid_identity"}}

        permanent = {
            **second_update,
            "status": "permanent",
            "reason_code": "recipient_invalid",
            "last_event_at": "2026-02-01T12:00:00.000Z",
            "suppressed_until": None,
            "version": 3,
        }
        # Both routes share one optimistic version, inside the actual write.
        with ThreadPoolExecutor(max_workers=2) as pool:
            old_claim = pool.submit(old.post, LEGACY_PATH, json=request(permanent))
            rust_claim = pool.submit(writer.post, RUST_PATH, json=request(permanent))
        assert sorted((old_claim.result().status_code, rust_claim.result().status_code)) == [200, 409]
        stale = {**permanent, "status": "clear", "reason_code": "delivered", "version": 4}
        assert old.post(LEGACY_PATH, json=request(stale)).status_code == 409
        assert writer.post(RUST_PATH, json=request(stale)).status_code == 409
        params = {"fields": "status,version"}
        path = f"{COLLECTION}/{second['id']}"
        assert reader.get(path, params=params).json()["data"] == old.get(path, params=params).json()["data"] == {
            "status": "permanent", "version": 3,
        }
    print("Delivery feedback parity passed (identity, compare-and-swap, permanent suppression and rollback)")


if __name__ == "__main__":
    main()
