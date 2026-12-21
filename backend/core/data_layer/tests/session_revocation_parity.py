"""Exercise durable refresh revocation with real Directus-issued sessions."""

import os
import secrets
import uuid

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL, admin_token, make_clients


def main() -> None:
    """Prove same-database rollback, account isolation and credential denial."""
    cms, reader = make_clients(admin_token())
    with (
        cms,
        reader,
        httpx.Client(base_url=DIRECTUS_URL, timeout=30, trust_env=False) as auth,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_SESSION_REVOCATION_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as writer,
    ):
        password = secrets.token_urlsafe(24)

        def create_account() -> tuple[str, str]:
            email = f"fixture-{uuid.uuid4().hex}@example.org"
            response = cms.post("/users", json={"email": email, "password": password, "status": "active"})
            assert response.status_code == 200
            return email, response.json()["data"]["id"]

        def issue(email: str) -> str:
            response = auth.post("/auth/login", json={"email": email, "password": password, "mode": "json"})
            assert response.status_code == 200
            return response.json()["data"]["refresh_token"]

        def refresh_status(token: str) -> int:
            return auth.post("/auth/refresh", json={"refresh_token": token, "mode": "json"}).status_code

        email, account_id = create_account()
        peer_email, _ = create_account()
        first, second, third = (issue(email) for _ in range(3))
        peer_first, peer_second = (issue(peer_email) for _ in range(2))
        base = "/internal/v1/session-revocation"

        assert reader.post(f"{base}/credential", json={"refresh_token": first}).status_code == 401
        assert writer.post(f"{base}/credential", json={"refresh_token": first}).status_code == 204
        assert writer.post(f"{base}/credential", json={"refresh_token": first}).status_code == 204
        assert refresh_status(first) == 401

        result = writer.post(f"{base}/account", json={"user_id": account_id})
        assert result.status_code == 200 and result.json() == {"data": {"revoked": 2}}
        assert refresh_status(second) == 401 and refresh_status(third) == 401

        # Directus still sees the same sessions after rolling back the revoker.
        assert auth.post("/auth/logout", json={"refresh_token": peer_first, "mode": "json"}).status_code == 204
        assert writer.post(f"{base}/credential", json={"refresh_token": peer_first}).status_code == 204
        assert refresh_status(peer_first) == 401
        assert refresh_status(peer_second) == 200

    with psycopg.connect(os.environ["OPENMATES_DATA_SESSION_REVOCATION_DATABASE_URL"]) as writer_db:
        try:
            writer_db.execute("SELECT token FROM directus_sessions LIMIT 1")
        except psycopg.errors.InsufficientPrivilege:
            writer_db.rollback()
        else:
            raise AssertionError("The session revoker can enumerate refresh credentials")

    print("Session revocation parity passed (individual and account revocation, isolation and rollback)")


if __name__ == "__main__":
    main()
