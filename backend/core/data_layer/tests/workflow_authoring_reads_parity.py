"""Exercise the authoring receipt and undo readers against the same Postgres rows."""

import os
import uuid
from unittest.mock import patch

import httpx
import psycopg
from psycopg.types.json import Json

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL
from backend.core.api.app.services.workflow_authoring_transaction import _receipt_reader, request_authoring


def main() -> None:
    """Compare the private read envelopes and owner checks with the Directus extension."""
    identifier = str(uuid.uuid4())
    owner = "user_sha256:" + "a" * 64
    peer = "user_sha256:" + "b" * 64
    digest = "sha256:" + "c" * 64
    payload = {"operation_id": identifier, "owner_hash": owner, "request_hash": digest}
    with psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"]) as db:
        db.execute(
            """
            INSERT INTO workflow_authoring_operations
                (id, operation_id, hashed_user_id, request_hash, outcomes_json, created_at)
            VALUES (%s, %s, %s, %s, %s, 2)
            """,
            (uuid.uuid4(), identifier, owner, digest, Json([{"encrypted_after_ref": "vault://workflows/fixture"}])),
        )
        for hashed_user, revision in ((owner, 3), (peer, 1), (owner, 2)):
            db.execute(
                """
                INSERT INTO workflow_input_mutations (id, session_id, operation_id, hashed_user_id, type, target_type,
                                                       target_id, encrypted_after_ref, created_at)
                VALUES (%s, 'fixture-session', %s, %s, 'update_workflow', 'workflow',
                        'fixture-workflow', 'vault://workflows/fixture', %s)
                """,
                (uuid.uuid4(), identifier, hashed_user, revision),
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
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_WORKFLOW_AUTHORING_READ_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as reader,
    ):
        for kind, body, expected_status in (
            ("receipt", payload, 200),
            ("operation", payload, 200),
            ("receipt", {**payload, "request_hash": "sha256:" + "d" * 64}, 409),
            ("receipt", {**payload, "owner_hash": peer}, 409),
            ("operation", {**payload, "owner_hash": peer}, 200),
            ("operation", {**payload, "operation_id": "missing-operation"}, 200),
            ("operation", {**payload, "owner_hash": "invalid"}, 400),
        ):
            expected = legacy.post(f"/workflow-authoring-transaction/{kind}", json=body)
            result = reader.post(f"/internal/v1/workflow-authoring/{kind}", json=body)
            assert expected.status_code == result.status_code == expected_status
            assert expected.json() == result.json()
            if kind == "operation" and body == payload:
                mutations = result.json()["data"]["mutations"]
                assert [row["created_at"] for row in mutations] == [2, 3]
                assert all(row["hashed_user_id"] == owner for row in mutations)
            if body.get("owner_hash") == peer and kind == "operation":
                assert result.json()["data"] == {"found": False}
        assert reader.post(
            "/internal/v1/workflow-authoring/receipt",
            headers={"Authorization": "Bearer unrelated-workload-token"},
            json=payload,
        ).status_code == 401
        assert reader.post("/internal/v1/workflow-authoring/run-status", json=payload).status_code == 404
        migrated_body = None
        with patch.dict(os.environ, {
            "OPENMATES_WORKFLOW_AUTHORING_READ_BACKEND": "rust",
            "OPENMATES_DATA_URL": GATEWAY_URL,
            "INTERNAL_API_SHARED_TOKEN": "",
        }):
            try:
                migrated_body = request_authoring(legacy, DIRECTUS_URL, "POST", "/operation", payload).json()
            finally:
                if (client := _receipt_reader()) is not None:
                    client.close()
                _receipt_reader.cache_clear()
        with patch.dict(os.environ, {"OPENMATES_WORKFLOW_AUTHORING_READ_BACKEND": "directus"}):
            try:
                assert request_authoring(legacy, DIRECTUS_URL, "POST", "/operation", payload).json() == migrated_body
            finally:
                _receipt_reader.cache_clear()

    print("Workflow authoring read parity passed (scoped receipts, undo records and rollback)")


if __name__ == "__main__":
    main()
