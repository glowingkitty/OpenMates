"""Verify assistant proposal transitions and rollback on a disposable shared database."""

import os
import uuid

import httpx

from items_gateway_support import GATEWAY_URL, admin_token, make_clients


def main() -> None:
    """Keep the owner and expiry predicates inside the actual proposal mutation."""
    collection = "/items/workflow_assistant_proposals"
    owner_hash = "a" * 64
    proposal_id = str(uuid.uuid4())
    base = {
        "proposal_id": proposal_id,
        "owner_hash": owner_hash,
        "status": "pending",
        "expires_at": 100,
        "encrypted_payload_ref": "fixture-vault-proposal",
    }
    legacy, reader = make_clients(admin_token())

    def transition(client: httpx.Client, owner: str, now: int) -> list[dict]:
        response = client.patch(collection, params={"fields": "record_json"}, json={
            "query": {"filter": {"_and": [
                {"proposal_id": {"_eq": proposal_id}},
                {"hashed_user_id": {"_eq": owner}},
                {"status": {"_eq": "pending"}},
                {"expires_at": {"_gt": now}},
            ]}, "limit": 1},
            "data": {"status": "executing", "record_json": {**base, "status": "executing"}},
        })
        assert response.status_code == 200
        return response.json()["data"]

    def assert_record(client: httpx.Client, item: str, status: str) -> None:
        response = client.get(item, params={"fields": "status,record_json"})
        assert response.status_code == 200
        assert response.json()["data"] == {
            "status": status, "record_json": {**base, "status": status},
        }

    with legacy, reader, httpx.Client(
        base_url=GATEWAY_URL,
        headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ITEMS_WRITE_TOKEN']}"},
        trust_env=False,
        timeout=30,
    ) as writer:
        response = legacy.post(collection, json={
            "proposal_id": proposal_id,
            "hashed_user_id": owner_hash,
            "status": "pending",
            "expires_at": 100,
            "record_json": base,
        })
        assert response.status_code == 200
        item = f"{collection}/{response.json()['data']['id']}"
        assert_record(reader, item, "pending")
        assert transition(writer, "b" * 64, 50) == []
        assert transition(writer, owner_hash, 100) == []
        assert_record(reader, item, "pending")
        assert transition(writer, owner_hash, 50) == [{"record_json": {**base, "status": "executing"}}]
        assert transition(writer, owner_hash, 50) == []
        assert_record(legacy, item, "executing")

        assert writer.delete(item).is_error
        assert_record(reader, item, "executing")
        response = legacy.patch(item, json={
            "status": "approved",
            "record_json": {**base, "status": "approved"},
        })
        assert response.status_code == 200
        assert_record(reader, item, "approved")

    print("Workflow assistant parity passed (owner, expiry, current status and rollback)")


if __name__ == "__main__":
    main()
