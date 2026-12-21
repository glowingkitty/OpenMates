"""Verify that account administrator flags follow the durable grant ledger."""

import hashlib
import os
import secrets
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import GATEWAY_URL, admin_token, first_difference, make_clients


def main() -> None:
    legacy, reader = make_clients(admin_token())
    with (
        legacy,
        reader,
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_SERVER_ADMIN_PROJECTION_TOKEN']}"},
            timeout=30, trust_env=False,
        ) as writer,
    ):
        created = legacy.post("/users", json={
            "email": f"fixture-{uuid4().hex}@example.org", "password": secrets.token_urlsafe(24), "status": "active",
        })
        assert created.status_code == 200
        account = created.json()["data"]["id"]
        owner_hash = hashlib.sha256(account.encode()).hexdigest()
        item = f"/users/{account}"
        path = "/internal/v1/server-admin-projection"
        grant = {"user_id": account, "is_admin": True}
        revoke = {"user_id": account, "is_admin": False}

        assert reader.post(path, json=grant).status_code == 401
        assert writer.post(path, json=grant).status_code == 409
        db.execute(
            "INSERT INTO server_admins(id, hashed_user_id, is_active, granted_at) VALUES (%s, %s, true, %s)",
            (uuid4(), owner_hash, "2026-03-01T10:00:00.000Z"),
        )
        assert writer.post(path, json=grant).status_code == 204
        assert legacy.get(item, params={"fields": "is_admin"}).json()["data"] == {"is_admin": True}
        assert legacy.patch(item, json={"is_admin": True}).status_code == 200
        assert writer.post(path, json=revoke).status_code == 409

        db.execute("UPDATE server_admins SET is_active = false WHERE hashed_user_id = %s", (owner_hash,))
        assert writer.post(path, json=revoke).status_code == 204
        assert legacy.get(item, params={"fields": "is_admin"}).json()["data"] == {"is_admin": False}
        assert legacy.patch(item, json={"is_admin": False}).status_code == 200

        rows = db.execute(
            """
            SELECT a."user", r.data, r.delta FROM directus_activity AS a
            JOIN directus_revisions AS r ON r.activity = a.id
            WHERE a.collection = 'directus_users' AND a.item = %s AND a.action = 'update'
            ORDER BY a.id
            """,
            (account,),
        ).fetchall()
        assert len(rows) == 4
        for offset, expected in ((0, True), (2, False)):
            native, directus = rows[offset:offset+2]
            assert native[0] and native[0] == directus[0]
            assert native[1]["password"] == directus[1]["password"] == "**********"
            assert native[2] == directus[2] == {"is_admin": expected}
            assert (difference := first_difference(native[1], directus[1])) is None, difference

    with psycopg.connect(os.environ["OPENMATES_DATA_SERVER_ADMIN_PROJECTION_DATABASE_URL"]) as writer_db:
        privileges = writer_db.execute(
            """
            SELECT has_column_privilege(current_user, 'public.directus_users', 'is_admin', 'UPDATE'),
                has_function_privilege(current_user, 'public.openmates_append_account_revision(uuid,text[])',
                                       'EXECUTE')
            """
        ).fetchone()
        assert privileges == (False, False)
    print("Administrator flag projection parity passed (grant fences, masked revisions and rollback)")


if __name__ == "__main__":
    main()
