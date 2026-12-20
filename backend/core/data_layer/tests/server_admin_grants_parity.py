"""Verify grant and revoke compatibility on the isolated Directus/Rust database."""

import hashlib
import os
import uuid
from datetime import datetime, timezone

import httpx

from items_gateway_support import GATEWAY_URL, admin_token, make_clients


def instant(value: str) -> datetime:
    """Compare UTC fixture instants across equivalent ISO timestamp spellings."""
    parsed = datetime.fromisoformat(value)
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def main() -> None:
    """Compare persisted grants through both readers and prove the private write boundary."""
    collection = "/items/server_admins"
    base = "/internal/v1/server-admin-grants"
    owner_hash = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
    peer_hash = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
    granted_at = "2026-01-02T03:04:05.000Z"
    revoked_at = "2026-01-02T03:05:06.000Z"
    old, reader = make_clients(admin_token())

    def row(client: httpx.Client, scope: str = owner_hash) -> dict:
        response = client.get(collection, params={"filter[hashed_user_id][_eq]": scope})
        assert response.status_code == 200
        rows = response.json().get("data")
        assert isinstance(rows, list) and len(rows) == 1
        return rows[0]

    with old, reader, httpx.Client(
        base_url=GATEWAY_URL,
        headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_SERVER_ADMIN_TOKEN']}"},
        trust_env=False,
        timeout=30,
    ) as writer:
        grant = {"owner_hash": owner_hash, "granted_at": granted_at}
        assert reader.post(f"{base}/grant", json=grant).status_code == 401
        assert writer.post(f"{base}/grant", json=grant).status_code == 204
        stored = row(old)
        assert stored == row(reader)
        assert stored["is_active"] is True and instant(stored["granted_at"]) == instant(granted_at)
        assert writer.post(f"{base}/grant", json=grant).status_code == 422
        assert row(old) == stored

        assert old.post(collection, json={
            "hashed_user_id": peer_hash, "granted_at": granted_at, "is_active": True,
        }).status_code == 200
        peer = row(old, peer_hash)
        assert writer.post(f"{base}/revoke", json={
            "id": peer["id"], "owner_hash": owner_hash, "revoked_at": revoked_at,
        }).status_code == 404
        assert row(reader, peer_hash) == peer

        assert writer.post(f"{base}/revoke", json={
            "id": peer["id"], "owner_hash": peer_hash, "revoked_at": revoked_at,
        }).status_code == 204
        legacy_revoked = row(old, peer_hash)
        assert legacy_revoked == row(reader, peer_hash)
        assert legacy_revoked["is_active"] is False
        assert instant(legacy_revoked["revoked_at"]) == instant(revoked_at)
        assert old.patch(f"{collection}/{stored['id']}", json={
            "is_active": False, "revoked_at": revoked_at,
        }).status_code == 200
        rust_revoked = row(reader)
        assert rust_revoked == row(old)
        assert rust_revoked["is_active"] is False
        assert instant(rust_revoked["revoked_at"]) == instant(revoked_at)

    print("Server admin grant parity passed (both switch directions, duplicate and foreign-grant fencing)")


if __name__ == "__main__":
    main()
