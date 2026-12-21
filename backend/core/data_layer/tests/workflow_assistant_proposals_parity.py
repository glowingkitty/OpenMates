"""Verify assistant proposal transitions and rollback on a disposable shared database."""

import json
import os
import uuid

import httpx
import psycopg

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

    def assert_record(client: httpx.Client, item: str, status: str) -> dict:
        response = client.get(item)
        assert response.status_code == 200
        row = response.json()["data"]
        assert row["status"] == status
        assert row["record_json"] == {**base, "status": status}
        return row

    with legacy, reader, psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db, httpx.Client(
        base_url=GATEWAY_URL,
        headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ITEMS_WRITE_TOKEN']}"},
        trust_env=False,
        timeout=30,
    ) as writer:
        def revision_history(item: str) -> list:
            return db.execute(
                """
                SELECT a.action, a."user", r.data, r.delta FROM directus_activity AS a
                LEFT JOIN directus_revisions AS r ON r.activity = a.id
                WHERE a.collection = 'workflow_assistant_proposals' AND a.item = %s
                ORDER BY a.id
                """,
                (item.rsplit("/", 1)[-1],),
            ).fetchall()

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
        executing = assert_record(legacy, item, "executing")

        assert writer.delete(item).is_error
        assert_record(reader, item, "executing")
        (audit_actor,) = db.execute("SELECT actor FROM openmates_data_audit_identity WHERE singleton").fetchone()
        db.execute("UPDATE openmates_data_audit_identity SET actor = NULL WHERE singleton")
        try:
            response = writer.patch(item, json={"status": "approved"})
            assert response.status_code == 500
            assert assert_record(reader, item, "executing") == executing
        finally:
            db.execute("UPDATE openmates_data_audit_identity SET actor = %s WHERE singleton", (audit_actor,))

        response = legacy.patch(item, json={
            "status": "approved",
            "record_json": {**base, "status": "approved"},
        })
        assert response.status_code == 200
        approved = assert_record(reader, item, "approved")
        created, claimed, completed = revision_history(item)
        assert [entry[0] for entry in (created, claimed, completed)] == ["create", "update", "update"]
        assert created[1] and created[1] == claimed[1] == completed[1]
        assert claimed[2] == executing and completed[2] == approved
        for entry, status in ((claimed, "executing"), (completed, "approved")):
            encoded = json.dumps({**base, "status": status}, separators=(",", ":"), ensure_ascii=False)
            assert entry[3] == {"status": status, "record_json": encoded}

    print("Workflow assistant parity passed (audit history, owner, expiry, current status and rollback)")


if __name__ == "__main__":
    main()
