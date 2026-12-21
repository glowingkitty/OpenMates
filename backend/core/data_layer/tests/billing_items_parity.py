"""Compare ordinary billing-record mutations without moving any credits."""

import os
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import GATEWAY_URL, admin_token, first_difference, make_clients


def main() -> None:
    collection = "billing_order_contexts"
    legacy_path = f"/items/{collection}"
    rust_path = f"/internal/v1/billing-items/{collection}"
    entries = [(uuid4(), f"fixture-{uuid4().hex}") for _ in range(2)]
    value = {
        "owner_kind": "user",
        "owner_hash": uuid4().hex + uuid4().hex,
        "owner_id": str(uuid4()),
        "actor_user_id": str(uuid4()),
        "encrypted_buyer_address": "fixture:opaque:address",
        "address_vault_key_id": "fixture-address-key",
        "encrypted_payer_email": "fixture:opaque:email",
        "payer_email_vault_key_id": "fixture-email-key",
        "credits_amount": 40,
        "currency": "EUR",
        "provider": "stripe",
        "created_at": "2026-03-01T10:00:00.000Z",
    }
    change = {"encrypted_email_encryption_key": "fixture:opaque:invoice-key"}
    legacy, reader = make_clients(admin_token())
    with (
        legacy,
        reader,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN']}"},
            trust_env=False,
            timeout=30,
        ) as writer,
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"]) as db,
    ):
        assert reader.post(rust_path, json=value).status_code == 401
        assert writer.get(rust_path).status_code == 405
        assert writer.patch("/internal/v1/billing-items/server_admins", json=value).status_code == 403
        assert writer.post(legacy_path, json=value).status_code == 401

        revisions = []
        for (entry_id, order_id), mutation, path in zip(entries, (legacy, writer), (legacy_path, rust_path),
                                                       strict=True):
            entry = {"id": str(entry_id), "order_id": order_id, **value}
            created = mutation.post(path, json=entry)
            assert created.status_code == 200
            duplicate = mutation.post(path, json={**entry, "id": str(uuid4())})
            assert duplicate.status_code == 400
            assert duplicate.json()["errors"][0]["extensions"] == {
                "code": "RECORD_NOT_UNIQUE", "collection": collection, "field": "order_id",
            }
            # Switch writers on the same row and keep the provider order and ciphertext intact.
            reverse, reverse_path = (writer, rust_path) if mutation is legacy else (legacy, legacy_path)
            assert reverse.patch(f"{reverse_path}/{entry_id}", json=change).status_code == 200
            legacy_result = legacy.get(f"{legacy_path}/{entry_id}").json()["data"]
            assert legacy_result == reader.get(f"{legacy_path}/{entry_id}").json()["data"]
            assert all(legacy_result[field] == encrypted for field, encrypted in change.items())
            assert legacy_result["encrypted_buyer_address"] == value["encrypted_buyer_address"]
            assert legacy_result["encrypted_payer_email"] == value["encrypted_payer_email"]
            history = db.execute(
                """
                SELECT a.action, a."user", r.data, r.delta FROM directus_activity AS a
                JOIN directus_revisions AS r ON r.activity = a.id
                WHERE a.collection = 'billing_order_contexts' AND a.item = %s
                ORDER BY a.id
                """,
                (str(entry_id),),
            ).fetchall()
            assert [row[0] for row in history] == ["create", "update"]
            revisions.append([
                (action, actor, {k: v for k, v in data.items() if k not in {"id", "order_id"}},
                 {k: v for k, v in delta.items() if k not in {"id", "order_id"}})
                for action, actor, data, delta in history
            ])
        assert revisions[0][0][1] is not None
        assert (difference := first_difference(*revisions)) is None, difference

    with psycopg.connect(os.environ["OPENMATES_DATA_BILLING_ITEMS_WRITE_DATABASE_URL"]) as write_db:
        privileges = write_db.execute(
            """
            SELECT has_table_privilege(current_user, 'public.directus_users', 'UPDATE'),
                   has_column_privilege(current_user, 'public.directus_users', 'encrypted_credit_balance', 'UPDATE'),
                   has_table_privilege(current_user, 'public.directus_revisions', 'SELECT')
            """
        ).fetchone()
        assert privileges == (False, False, False)

    print("Billing record parity passed (unique provider order, ciphertext, audit and two-way rollback)")


if __name__ == "__main__":
    main()
