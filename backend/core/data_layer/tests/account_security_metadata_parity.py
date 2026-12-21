"""Compare mixed security and profile writes against the pinned account API."""

import json
import os
import secrets
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import GATEWAY_URL, admin_token, first_difference, make_clients


def main() -> None:
    legacy, read_only = make_clients(admin_token())
    with (
        legacy,
        read_only,
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=GATEWAY_URL, trust_env=False, timeout=30,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_TOKEN']}"},
        ) as writer,
    ):
        created = legacy.post("/users", json={
            "email": f"fixture-{uuid4().hex}@example.org", "password": secrets.token_urlsafe(24),
        })
        assert created.status_code == 200
        account = created.json()["data"]["id"]
        old_path = f"/users/{account}"
        new_path = f"/internal/v1/account-security-metadata/{account}"
        lookup = secrets.token_hex(32)
        patch = {
            "lookup_hashes": [lookup],
            "credential_lookup_hashes": {"recovery": lookup, "passkey_fixture": secrets.token_hex(32)},
            "connected_devices": json.dumps({"fixture-device": {"loc": "fixture", "recent": 100}}),
            "encrypted_notification_email": "fixture-opaque-contact",
            "encrypted_tfa_secret": "fixture-opaque-otp",
            "tfa_backup_codes_hashes": json.dumps(["fixture-verifier"]),
            "language": "de",
        }

        assert read_only.patch(new_path, json=patch).status_code == 401
        for field in ("status", "role", "password", "token", "tfa_secret", "encrypted_credit_balance"):
            assert writer.patch(new_path, json={field: None}).status_code == 403
        assert writer.patch(new_path, json=patch).status_code == 204
        assert legacy.patch(old_path, json=patch).status_code == 200
        first, second = db.execute(
            """
            SELECT a."user", r.data, r.delta FROM directus_activity AS a
            JOIN directus_revisions AS r ON r.activity = a.id
            WHERE a.collection = 'directus_users' AND a.item = %s AND a.action = 'update'
            ORDER BY a.id
            """,
            (account,),
        ).fetchall()
        assert first[0] and first[0] == second[0]
        assert first[1]["password"] == second[1]["password"] == "**********"
        assert (difference := first_difference(first[1], second[1])) is None, difference
        assert (difference := first_difference(first[2], second[2])) is None, difference
        assert first[1]["credential_lookup_hashes"] == patch["credential_lookup_hashes"]
        assert first[1]["encrypted_tfa_secret"] == patch["encrypted_tfa_secret"]

    with psycopg.connect(os.environ["OPENMATES_DATA_ACCOUNT_SECURITY_METADATA_DATABASE_URL"]) as writer_db:
        privileges = writer_db.execute(
            """
            SELECT has_column_privilege('public.directus_users', 'lookup_hashes', 'SELECT,UPDATE'),
                has_function_privilege(
                    'public.openmates_append_account_revision(uuid,text[])', 'EXECUTE'
                )
            """
        ).fetchone()
        assert privileges == (False, False)
        assert not writer_db.execute(
            "SELECT has_function_privilege('public.openmates_append_account_revision(uuid,text[],jsonb)','EXECUTE')",
        ).fetchone()[0]
    print("Account security metadata parity passed")


if __name__ == "__main__":
    main()
