"""Verify session rotation, policy claims and rollback against the pinned CMS."""

import asyncio
import os
import secrets
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import jwt
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL, admin_token


def main() -> None:
    signing_key = os.environ["DIRECTUS_SECRET"]
    with (
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(base_url=DIRECTUS_URL, trust_env=False, timeout=30) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL, trust_env=False, timeout=30,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ACCOUNT_SESSION_REFRESH_TOKEN']}"},
        ) as rust,
    ):
        admin = {"Authorization": f"Bearer {admin_token()}"}
        parent, child, policy, account_policy = (uuid4() for _ in range(4))
        db.execute(
            "INSERT INTO directus_roles (id, name) VALUES (%s, 'fixture-parent')",
            (parent,),
        )
        db.execute(
            "INSERT INTO directus_roles (id, name, parent) VALUES (%s, 'fixture-child', %s)",
            (child, parent),
        )
        db.execute(
            """
            INSERT INTO directus_policies (id, name, app_access, admin_access, ip_access)
            VALUES (%s, 'fixture-network', true, true, '10.0.0.0/8'),
                   (%s, 'fixture-local', true, false, '127.*.0.1')
            """,
            (policy, account_policy),
        )
        db.execute(
            "INSERT INTO directus_access (id, role, policy) VALUES (%s, %s, %s)",
            (uuid4(), parent, policy),
        )
        password = secrets.token_urlsafe(24)
        email = f"fixture-{uuid4().hex}@example.org"
        created = legacy.post(
            "/users", headers=admin, json={
                "email": email, "password": password, "status": "active", "role": str(child),
            },
        )
        assert created.status_code == 200
        account = created.json()["data"]["id"]
        db.execute(
            'INSERT INTO directus_access (id, "user", policy) VALUES (%s, %s, %s)',
            (uuid4(), account, account_policy),
        )

        def login() -> str:
            response = legacy.post("/auth/login", json={"email": email, "password": password, "mode": "json"})
            assert response.status_code == 200
            return response.json()["data"]["refresh_token"]

        def directus(credential: str) -> httpx.Response:
            return legacy.post(
                "/auth/refresh", json={"refresh_token": credential, "mode": "cookie"},
                headers={"Cookie": f"directus_refresh_token={credential}"},
            )

        def native(credential: str) -> httpx.Response:
            return rust.post("/internal/v1/account-session-refresh", json={"refresh_token": credential})

        existing, independent = login(), login()
        assert directus(secrets.token_urlsafe(48)).status_code == 401
        assert native(secrets.token_urlsafe(48)).status_code == 401
        assert rust.post(
            "/internal/v1/account-session-refresh", json={"refresh_token": existing},
            headers={"Authorization": "Bearer unrelated"},
        ).status_code == 401
        first = directus(existing)
        assert first.status_code == 200
        claims = jwt.decode(first.json()["data"]["access_token"], signing_key, algorithms=["HS256"], issuer="directus")
        for field in ("iat", "exp", "iss"):
            claims.pop(field)
        assert claims == {"id": account, "role": str(child), "app_access": True, "admin_access": False}
        successor = first.cookies["directus_refresh_token"]

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(native, (successor, successor)))
        assert sorted(response.status_code for response in results) == [200, 401]
        receipt = next(response.json() for response in results if response.status_code == 200)
        replacement = receipt.pop("refresh_token")
        assert len(replacement) == 64 and replacement != successor
        assert receipt == claims
        assert db.execute(
            """
            SELECT count(*) FROM directus_sessions
            WHERE token = %s AND expires BETWEEN now() + interval '719 hours' AND now() + interval '721 hours'
            """,
            (replacement,),
        ).fetchone() == (1,)
        assert directus(replacement).status_code == 200
        assert directus(successor).status_code == 401
        assert native(independent).status_code == 200

        expired, suspended, suspended_legacy = login(), login(), login()
        db.execute("UPDATE directus_sessions SET expires = now() - interval '1 second' WHERE token = %s", (expired,))
        assert native(expired).status_code == directus(expired).status_code == 401
        db.execute("UPDATE directus_users SET status = 'suspended' WHERE id = %s", (account,))
        assert native(suspended).status_code == directus(suspended_legacy).status_code == 401
        assert db.execute("SELECT count(*) FROM directus_sessions WHERE token = %s", (suspended,)).fetchone() == (0,)

        if os.environ.get("OM_PARITY_REFRESH_API_CLIENT") == "1":
            from backend.core.api.app.services.directus.user.user_authentication import refresh_token

            os.environ["OPENMATES_ACCOUNT_SESSION_REFRESH_BACKEND"] = "rust"
            original = legacy.post("/auth/login", json={
                "email": os.environ["DATABASE_ADMIN_EMAIL"],
                "password": os.environ["DATABASE_ADMIN_PASSWORD"],
                "mode": "json",
            })
            assert original.status_code == 200
            success, pair, _ = asyncio.run(refresh_token(object(), original.json()["data"]["refresh_token"]))
            assert success and pair is not None
            access = legacy.get("/users/me", params={"fields": "id"},
                                headers={"Authorization": f"Bearer {pair['data']['access_token']}"})
            assert access.status_code == 200 and access.json()["data"]["id"]
            assert directus(pair["cookies"]["directus_refresh_token"]).status_code == 200

    with psycopg.connect(os.environ["OPENMATES_DATA_ACCOUNT_SESSION_REFRESH_DATABASE_URL"]) as writer:
        assert writer.execute(
            """
            SELECT has_table_privilege('public.directus_sessions', 'SELECT,UPDATE'),
                   has_column_privilege('public.directus_users', 'password', 'SELECT')
            """
        ).fetchone() == (False, False)
    print("Account session refresh parity passed")


if __name__ == "__main__":
    main()
