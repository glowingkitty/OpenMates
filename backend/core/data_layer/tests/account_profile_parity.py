"""Exercise ordinary account updates, audit snapshots and scoped credentials."""

import os
import uuid

import httpx
import psycopg

from items_gateway_support import GATEWAY_URL, admin_token, first_difference, make_clients


def main() -> None:
    """Write the same profile through both data layers and compare the durable result."""
    cms, reader = make_clients(admin_token())
    with (
        cms,
        reader,
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"]) as db,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ACCOUNT_PROFILE_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as writer,
    ):
        created = cms.post("/users", json={
            "email": f"fixture-{uuid.uuid4().hex}@example.org",
            "password": "Synthetic_Password_192!",
            "status": "active",
        })
        assert created.status_code == 200
        account_id = created.json()["data"]["id"]
        item = f"/users/{account_id}"
        private_item = f"/internal/v1/account-profiles/{account_id}"
        expected = {
            "language": "en-US",
            "darkmode": True,
            "timezone": "Europe/Berlin",
            "encrypted_username": "vault:v1:fixture-opaque-bytes",
            "last_online_timestamp": "2026-02-01T10:00:00.000Z",
        }

        assert reader.patch(private_item, json=expected).status_code == 401
        assert writer.patch(private_item, json={**expected, "role": None}).status_code == 403
        assert writer.patch(private_item, json={**expected, "encrypted_credit_balance": "fixture"}).status_code == 403
        assert writer.patch(private_item, json={**expected, "auto_delete_usage_after_days": 30}).status_code == 403
        assert writer.patch(private_item, json={**expected, "unknown_profile_field": True}).status_code == 403
        params = {"fields": ",".join(expected)}
        before = cms.get(item, params=params).json()["data"]
        assert before == reader.get(item, params=params).json()["data"]
        assert before["encrypted_username"] is None

        assert writer.patch(private_item, json=expected).status_code == 204
        assert cms.get(item, params=params).json()["data"] == expected
        assert cms.patch(item, json=expected).status_code == 200
        assert reader.get(item, params=params).json()["data"] == expected

        revisions = db.execute(
            """
            SELECT a."user", r.data, r.delta FROM directus_activity AS a
            JOIN directus_revisions AS r ON r.activity = a.id
            WHERE a.collection = 'directus_users' AND a.item = %s AND a.action = 'update'
            ORDER BY a.id
            """,
            (account_id,),
        ).fetchall()
        rust, directus = revisions
        assert rust[0] and rust[0] == directus[0]
        assert rust[1]["password"] == directus[1]["password"] == "**********"
        assert rust[2] == directus[2] == expected
        assert (difference := first_difference(rust[1], directus[1])) is None, difference

        assert writer.patch(f"/internal/v1/account-profiles/{uuid.uuid4()}", json=expected).status_code == 404

    with psycopg.connect(os.environ["OPENMATES_DATA_ACCOUNT_PROFILE_DATABASE_URL"]) as writer_db:
        try:
            writer_db.execute("SELECT password FROM directus_users LIMIT 1")
        except psycopg.errors.InsufficientPrivilege:
            writer_db.rollback()
        else:
            raise AssertionError("The profile writer can read account credentials")

    print("Account profile parity passed (scoped writes, encrypted bytes, masked revisions and rollback)")


if __name__ == "__main__":
    main()
