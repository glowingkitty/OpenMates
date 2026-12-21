"""Verify authorized Project Task replay, removals and retained key boundaries."""

import hashlib
import json
import os
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def fixture_hash() -> str:
    return hashlib.sha256(uuid4().bytes).hexdigest()


def main() -> None:
    owner, other_owner, team, project, other_project = [fixture_hash() for _ in range(5)]
    with (
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=DIRECTUS_URL, trust_env=False, timeout=30,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
        ) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL, trust_env=False, timeout=30,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_PROJECT_TASK_SYNC_SNAPSHOT_TOKEN']}"},
        ) as rust,
    ):
        def create_task(user: str, workspace: str | None, linked: str) -> str:
            task = str(uuid4())
            db.execute(
                """
                INSERT INTO user_tasks
                    (id, task_id, hashed_user_id, hashed_team_id, status, assignee_type,
                     linked_project_hashes, version, created_at, updated_at, encrypted_title)
                VALUES (%s, %s, %s, %s, 'todo', 'unassigned', %s::json, 1, 100, 100, 'fixture-opaque-title')
                """,
                (uuid4(), task, user, workspace, json.dumps([linked])),
            )
            return task

        personal = create_task(owner, None, project)
        team_task = create_task(owner, team, project)
        outside = create_task(other_owner, None, project)
        create_task(owner, None, other_project)
        for task, wrapper_type, linked, key, expiry in [
            (personal, "project", project, "fixture-current-wrapper", None),
            (personal, "project", other_project, "fixture-other-wrapper", None),
            (team_task, "project", project, "fixture-expired-wrapper", 1),
            (personal, "master", None, "fixture-master-wrapper", None),
        ]:
            db.execute(
                """
                INSERT INTO user_task_key_wrappers
                    (id, hashed_task_id, hashed_user_id, key_type, hashed_project_id,
                     encrypted_task_key, created_at, expires_at, wrapper_version)
                VALUES (%s, %s, %s, %s, %s, %s, 100, %s, 1)
                """,
                (uuid4(), hashlib.sha256(task.encode()).hexdigest(), owner, wrapper_type, linked, key, expiry),
            )

        def verify(scope: str, cursor: str | None = None) -> dict:
            body = {"scope": scope, "project_hash": project, "cursor": cursor}
            old = legacy.post("/project-task-sync", json=body)
            new = rust.post("/internal/v1/project-task-sync", json=body)
            assert old.status_code == new.status_code == 200
            assert old.json() == new.json()
            return new.json()["data"]

        scope = f"personal:{owner}"
        initial = verify(scope)
        assert initial["reset"]
        assert [row["task_id"] for row in initial["tasks"]] == [personal]
        assert [row["encrypted_task_key"] for row in initial["tasks"][0]["key_wrappers"]] == [
            "fixture-current-wrapper",
        ]
        team_records = verify(f"team:{team}")["tasks"]
        assert [row["task_id"] for row in team_records] == [team_task]
        assert team_records[0]["key_wrappers"] == []
        assert [row["task_id"] for row in verify(f"personal:{other_owner}")["tasks"]] == [outside]

        cursor = initial["cursor"]
        assert verify(scope, cursor) == {"cursor": cursor, "reset": False, "tasks": [], "removed_task_ids": []}
        db.execute(
            """
            UPDATE user_tasks SET status = 'done', linked_project_hashes = '[]'::json, version = 2
            WHERE task_id = %s
            """,
            (personal,),
        )
        removed = verify(scope, cursor)
        assert not removed["reset"] and removed["removed_task_ids"] == [personal]
        db.execute(
            "UPDATE project_task_sync_changes SET created_at = now() - interval '8 days' WHERE scope = %s",
            (scope,),
        )
        assert verify(scope, cursor)["reset"]
        assert rust.post(
            "/internal/v1/project-task-sync", json={"scope": scope, "project_hash": project},
            headers={"Authorization": "Bearer unrelated"},
        ).status_code == 401
    print("Project Task snapshot parity passed")


if __name__ == "__main__":
    main()
