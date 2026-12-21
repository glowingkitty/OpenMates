"""Compare personal charge replay lookups without mutating any balance."""

import os
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def main() -> None:
    charge_id, usage = f"fixture-{uuid4().hex}", uuid4()
    request = {
        "protocol_version": 1, "charge_id": charge_id, "hashed_user_id": "a" * 64,
        "app_id": "fixture-app", "skill_id": "fixture-skill", "requested_credits": 11,
    }
    with psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"]) as db:
        db.execute(
            """
            INSERT INTO billing_charge_identities (
                id, charge_id, hashed_user_id, app_id, skill_id, charged_credits, requested_credits,
                encrypted_balance_before, encrypted_balance_after, usage_id, state, created_at, committed_at
            )
            VALUES (%s, %s, %s, 'fixture-app', 'fixture-skill', 9, 11,
                    'fixture-before-ciphertext', 'fixture-after-ciphertext', %s, 'committed', now(), now())
            """,
            (uuid4(), charge_id, request["hashed_user_id"], usage),
        )
    with (
        httpx.Client(
            base_url=DIRECTUS_URL,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
            timeout=30,
            trust_env=False,
        ) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_PERSONAL_CHARGE_READ_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as rust,
    ):
        for change, code, payload in (
            ({}, 200, {"data": {"found": True, "charge_id": charge_id, "charged_credits": 9,
                               "encrypted_balance_after": "fixture-after-ciphertext", "usage_id": str(usage),
                               "state": "committed"}}),
            ({"charge_id": "missing-fixture"}, 200, {"data": {"found": False, "charge_id": "missing-fixture"}}),
            ({"hashed_user_id": "b" * 64}, 409, {"error": {"code": "charge_identity_mismatch"}}),
            ({"requested_credits": 10}, 409, {"error": {"code": "charge_identity_mismatch"}}),
            ({"skill_id": "other-skill"}, 409, {"error": {"code": "charge_identity_mismatch"}}),
            ({"requested_credits": -1}, 400, {"error": {"code": "invalid_requested_credits"}}),
        ):
            body = {**request, **change}
            old = legacy.post("/sub-chat-orchestration-transaction", json={"operation": "get_personal_charge",
                                                                           "data": body})
            new = rust.post("/internal/v1/personal-charge-receipt", json=body)
            assert old.status_code == new.status_code == code, (old.status_code, new.status_code, code)
            assert old.json() == new.json() == payload
        assert rust.post("/internal/v1/personal-charge-receipt", json=request,
                         headers={"Authorization": "Bearer unrelated"}).status_code == 401
    with psycopg.connect(os.environ["OPENMATES_DATA_PERSONAL_CHARGE_READ_DATABASE_URL"]) as scoped:
        grants = scoped.execute(
            "SELECT has_table_privilege(current_user, 'public.billing_charge_identities', 'SELECT,UPDATE')"
        ).fetchone()
        assert grants == (False,)
    print("Personal charge receipt parity passed (idempotency binding, isolation and opaque balance)")


if __name__ == "__main__":
    main()
