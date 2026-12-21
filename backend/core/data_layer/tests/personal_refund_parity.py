"""Verify exactly-once personal refunds across the two transaction adapters."""

import hashlib
import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def main() -> None:
    with (
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=DIRECTUS_URL, trust_env=False, timeout=30,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
        ) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL, trust_env=False, timeout=30,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_PERSONAL_REFUND_TOKEN']}"},
        ) as rust,
    ):
        account = uuid4()
        refund_id = str(uuid4())
        db.execute(
            """
            INSERT INTO directus_users (id, email, status, encrypted_credit_balance)
            VALUES (%s, %s, 'active', 'fixture-before')
            """,
            (account, f"fixture-{account.hex}@example.org"),
        )
        body = {
            "protocol_version": 1,
            "refund_id": refund_id,
            "user_id": str(account),
            "hashed_user_id": hashlib.sha256(str(account).encode()).hexdigest(),
            "app_id": "fixture-app",
            "skill_id": "fixture-skill",
            "credits_to_refund": 7,
            "expected_encrypted_balance": "fixture-before",
            "new_encrypted_balance": "fixture-after",
        }

        def directus(payload: dict) -> httpx.Response:
            return legacy.post("/sub-chat-orchestration-transaction", json={
                "operation": "commit_personal_refund", "data": payload,
            })

        def native(payload: dict) -> httpx.Response:
            return rust.post("/internal/v1/personal-refund", json=payload)

        def verify(change: dict, status: int, code: str) -> None:
            payload = {**body, **change}
            old, new = directus(payload), native(payload)
            assert old.status_code == new.status_code == status
            assert old.json() == new.json() == {"error": {"code": code}}

        verify({"protocol_version": 2}, 426, "client_update_required")
        verify({"credits_to_refund": 0}, 400, "invalid_refund_credits")
        verify({"user_id": str(uuid4())}, 404, "billing_user_not_found")
        verify({"expected_encrypted_balance": "fixture-stale"}, 409, "stale_credit_balance")
        assert rust.post("/internal/v1/personal-refund", json=body,
                         headers={"Authorization": "Bearer unrelated"}).status_code == 401

        with ThreadPoolExecutor(max_workers=2) as pool:
            responses = [pool.submit(call, body) for call in (native, directus)]
        receipts = []
        for result in responses:
            response = result.result()
            assert response.status_code == 200
            receipts.append(response.json()["data"])
        expected = {
            "refund_id": refund_id, "state": "committed", "refunded_credits": 7,
            "encrypted_balance_after": "fixture-after",
        }
        assert sorted(receipts, key=lambda receipt: receipt["idempotent"]) == [
            {**expected, "idempotent": False}, {**expected, "idempotent": True},
        ]
        verify({"skill_id": "other-skill"}, 409, "refund_identity_mismatch")
        verify({"hashed_user_id": "c" * 64}, 409, "refund_identity_mismatch")

        second = {
            **body, "refund_id": str(uuid4()), "expected_encrypted_balance": "fixture-after",
            "new_encrypted_balance": "fixture-final",
        }
        committed = native(second)
        assert committed.status_code == 200 and not committed.json()["data"]["idempotent"]
        replay = directus(second)
        assert replay.status_code == 200 and replay.json()["data"]["idempotent"]
        assert db.execute(
            "SELECT encrypted_credit_balance FROM directus_users WHERE id = %s", (account,),
        ).fetchone() == ("fixture-final",)
        assert db.execute(
            """
            SELECT encrypted_balance_before, encrypted_balance_after, refunded_credits
            FROM billing_refund_identities WHERE hashed_user_id = %s ORDER BY committed_at
            """,
            (body["hashed_user_id"],),
        ).fetchall() == [("fixture-before", "fixture-after", 7), ("fixture-after", "fixture-final", 7)]

    with psycopg.connect(os.environ["OPENMATES_DATA_PERSONAL_REFUND_DATABASE_URL"]) as writer:
        assert writer.execute(
            """
            SELECT has_column_privilege('public.directus_users', 'encrypted_credit_balance', 'SELECT,UPDATE'),
                   has_table_privilege('public.billing_refund_identities', 'SELECT,INSERT')
            """
        ).fetchone() == (False, False)
    print("Personal refund parity passed")


if __name__ == "__main__":
    main()
