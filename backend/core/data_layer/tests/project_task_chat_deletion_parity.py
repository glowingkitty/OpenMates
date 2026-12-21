"""Compare scoped Task chat deletion, replay and the shared durable fence."""

import hashlib
import os
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def fixture_hash() -> str:
    return hashlib.sha256(uuid4().bytes).hexdigest()


def main() -> None:
    user, team, another_user, lookup, event = [fixture_hash() for _ in range(5)]
    with (
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=DIRECTUS_URL, trust_env=False, timeout=30,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
        ) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL, trust_env=False, timeout=30,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_PROJECT_TASK_CHAT_DELETION_TOKEN']}"},
        ) as rust,
    ):
        def create_task(owner: str, workspace: str | None) -> str:
            task = str(uuid4())
            db.execute(
                """
                INSERT INTO user_tasks
                    (id, task_id, hashed_user_id, hashed_team_id, status, assignee_type,
                     external_chat_provider, external_chat_lookup_hash, encrypted_external_chat_id,
                     encrypted_external_chat_title, queue_state, ai_execution_state,
                     version, created_at, updated_at, encrypted_title)
                VALUES (%s, %s, %s, %s, 'in_progress', 'external_ai',
                        'codex', %s, 'fixture-link', 'fixture-link-title', 'none',
                        'running', 7, 100, 100, 'fixture-task-title')
                """,
                (uuid4(), task, owner, workspace, lookup),
            )
            return task

        def state(task: str) -> tuple:
            return db.execute(
                """
                SELECT status, external_chat_provider, external_chat_lookup_hash,
                       encrypted_external_chat_id, encrypted_external_chat_title,
                       queue_state, ai_execution_state, version, encrypted_title
                FROM user_tasks WHERE task_id = %s
                """,
                (task,),
            ).fetchone()

        personal_task = create_task(user, None)
        team_task = create_task(user, team)
        outside_task = create_task(another_user, None)
        outside_state = state(outside_task)
        legacy_path = "/project-task-sync/external-chat-deleted"
        rust_path = "/internal/v1/project-task-sync/external-chat-deleted"
        request = {"provider": "codex", "lookup_hash": lookup, "event_id": event}
        personal = {**request, "scope": f"personal:{user}"}
        workspace = {**request, "scope": f"team:{team}"}

        assert rust.post(rust_path, json=personal, headers={"Authorization": "Bearer unrelated"}).status_code == 401
        assert legacy.post(legacy_path, json={**personal, "scope": "invalid"}).status_code == 400
        assert rust.post(rust_path, json={**personal, "scope": "invalid"}).status_code == 400
        old = legacy.post(legacy_path, json=personal)
        assert state(team_task)[1] == "codex"
        new = rust.post(rust_path, json=workspace)
        assert old.status_code == new.status_code == 200
        assert old.json() == new.json() == {"data": {"unlinked_tasks": 1, "event_id": event}}
        assert state(personal_task) == state(team_task) == (
            "todo", None, None, None, None, "none", None, 8, "fixture-task-title",
        )
        assert state(outside_task) == outside_state

        assert rust.post(rust_path, json=personal).json() == {"data": {"unlinked_tasks": 0, "event_id": event}}
        assert legacy.post(legacy_path, json=workspace).json() == {"data": {"unlinked_tasks": 0, "event_id": event}}
        try:
            create_task(user, team)
        except psycopg.errors.CheckViolation as exc:
            assert exc.diag.message_primary == "TASK_CHAT_DELETED"
        else:
            raise AssertionError("Reattaching a deleted chat must fail")

    with psycopg.connect(os.environ["OPENMATES_DATA_PROJECT_TASK_CHAT_DELETION_DATABASE_URL"]) as writer:
        assert writer.execute(
            """
            SELECT has_table_privilege('public.user_tasks', 'SELECT,UPDATE'),
                   has_table_privilege('public.task_external_chat_deletions', 'SELECT,INSERT')
            """
        ).fetchone() == (False, False)
    print("Project Task chat deletion parity passed")


if __name__ == "__main__":
    main()
