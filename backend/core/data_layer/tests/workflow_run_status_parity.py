"""Compare owner-scoped workflow run status writes through the same database."""

import os
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Json

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def main() -> None:
    owner = "user_sha256:" + "a" * 64
    workflow = str(uuid4())
    record = {"updated_at": 80, "version": 4, "encrypted_title_ref": "vault://workflows/fixture-title"}
    legacy_path = "/workflow-authoring-transaction/run-status"
    rust_path = "/internal/v1/workflow-run-status"
    with (
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=DIRECTUS_URL,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
            timeout=30,
            trust_env=False,
        ) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_WORKFLOW_RUN_STATUS_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as rust,
    ):
        row_id = uuid4()
        db.execute(
            """
            INSERT INTO workflows(id, workflow_id, hashed_user_id, status, record_json, updated_at, version)
            VALUES (%s, %s, %s, 'active', %s, 80, 4)
            """,
            (row_id, workflow, owner, Json(record)),
        )

        def snapshot():
            return db.execute(
                "SELECT version, last_run_id, last_run_status, updated_at, record_json FROM workflows WHERE id = %s",
                (row_id,),
            ).fetchone()

        initial = snapshot()
        body = {"owner_hash": owner, "workflow_id": workflow, "run_id": "fixture-run",
                "status": "succeeded", "updated_at": 40}
        assert rust.post(rust_path, json=body, headers={"Authorization": "Bearer unrelated"}).status_code == 401
        for invalid, status, code in (
            ({"owner_hash": "user_sha256:" + "b" * 64}, 404, "workflow_not_found"),
            ({"owner_hash": "x"}, 400, "invalid_owner"),
            ({"updated_at": -1}, 400, "invalid_request"),
        ):
            expected = legacy.post(legacy_path, json={**body, **invalid})
            actual = rust.post(rust_path, json={**body, **invalid})
            assert expected.status_code == actual.status_code == status
            assert expected.json() == actual.json() == {"error": {"code": code}}
        assert snapshot() == initial

        expected = legacy.post(legacy_path, json=body)
        legacy_row = snapshot()
        actual = rust.post(rust_path, json=body)
        assert expected.status_code == actual.status_code == 200
        assert expected.json() == actual.json() == {"data": {"updated": True}}
        assert snapshot() == legacy_row == (
            4, "fixture-run", "succeeded", 80,
            {**record, "last_run_id": "fixture-run", "last_run_status": "succeeded"},
        )
        assert rust.post(rust_path, json={**body, "updated_at": 120}).status_code == 200
        assert legacy.post(legacy_path, json={**body, "status": "failed", "updated_at": 100}).status_code == 200
        assert snapshot() == (
            4, "fixture-run", "failed", 120,
            {**record, "last_run_id": "fixture-run", "last_run_status": "failed", "updated_at": 120},
        )
        db.execute("UPDATE workflows SET status = 'deleted' WHERE id = %s", (row_id,))
        assert legacy.post(legacy_path, json=body).status_code == rust.post(rust_path, json=body).status_code == 404
        assert snapshot()[2] == "failed"

    with psycopg.connect(os.environ["OPENMATES_DATA_WORKFLOW_RUN_STATUS_DATABASE_URL"]) as writer_db:
        privileges = writer_db.execute(
            "SELECT has_table_privilege(current_user, 'public.workflows', 'SELECT,UPDATE')"
        ).fetchone()
        assert privileges == (False,)

    print("Workflow run status parity passed")


if __name__ == "__main__":
    main()
