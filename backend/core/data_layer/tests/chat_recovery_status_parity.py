"""Compare pending and finished recovery status against the pinned extension."""

import os
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def main() -> None:
    owner, peer = "a" * 64, "b" * 64
    chat, preflight, job = uuid4(), uuid4(), uuid4()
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
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_CHAT_RECOVERY_STATUS_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as rust,
    ):
        db.execute("SET session_replication_role = 'replica'")
        db.execute("INSERT INTO chats (id, hashed_user_id, messages_v) VALUES (%s, %s, 17)", (chat, owner))
        db.execute(
            """
            INSERT INTO chat_turn_preflights (id, chat_id, hashed_user_id, user_message_id, state, prepared_at)
            VALUES (%s, %s, %s, 'fixture-user-message', 'RUNNING', now())
            """,
            (preflight, chat, owner),
        )
        pending = {"protocol_version": 1, "hashed_user_id": owner, "target_chat_id": str(chat)}
        finished = {"protocol_version": 1, "hashed_user_id": owner, "chat_id": str(chat),
                    "user_message_id": "fixture-user-message"}

        def verify(operation, inputs, data, status=200):
            old = legacy.post("/chat-recovery-transaction", json={"operation": operation, "data": inputs})
            new = rust.post(f"/internal/v1/chat-recovery-status/{operation}", json=inputs)
            assert old.status_code == new.status_code == status, (operation, old.status_code, new.status_code)
            assert old.json() == new.json() == data

        verify("get_finished_turn", finished, {"data": {"finished": False}})
        verify("has_pending_chat_outputs", pending, {"data": {"has_pending": True}})
        verify("has_pending_chat_outputs", {**pending, "hashed_user_id": peer},
               {"data": {"has_pending": False}})

        db.execute("UPDATE chat_turn_preflights SET state = 'TERMINAL' WHERE id = %s", (preflight,))
        verify("has_pending_chat_outputs", pending, {"data": {"has_pending": False}})
        db.execute(
            """
            INSERT INTO chat_completion_recovery_jobs (id, hashed_user_id, chat_id, preflight_id, state,
                                                     assistant_message_id)
            VALUES (%s, %s, %s, %s, 'LEASED', 'fixture-assistant-message')
            """,
            (job, owner, chat, preflight),
        )
        verify("has_pending_chat_outputs", pending, {"data": {"has_pending": True}})
        db.execute("UPDATE chat_completion_recovery_jobs SET state = 'TERMINAL' WHERE id = %s", (job,))
        verify("get_finished_turn", finished, {"data": {
            "finished": True, "state": "TERMINAL", "preflight_id": str(preflight),
            "turn_id": None, "inference_task_id": None, "assistant_message_id": "fixture-assistant-message",
            "committed_messages_v": 17, "recovery_job": {"job_id": str(job), "state": "TERMINAL"},
        }})
        verify("get_finished_turn", {**finished, "hashed_user_id": peer}, {"data": {"finished": False}})

        db.execute(
            "INSERT INTO chat_recovery_chat_deletion_fences (id, chat_id, hashed_user_id) VALUES (%s, %s, %s)",
            (chat, chat, owner),
        )
        verify("get_finished_turn", finished, {"data": {"finished": False}})
        verify("get_finished_turn", {**finished, "protocol_version": 2},
               {"error": {"code": "client_update_required"}}, 426)
        verify("has_pending_chat_outputs", {**pending, "target_chat_id": "ABCDEF00-0000-4000-8000-000000000000"},
               {"error": {"code": "invalid_target_chat_id"}}, 400)
        assert rust.post("/internal/v1/chat-recovery-status/get_finished_turn",
                         json=finished, headers={"Authorization": "Bearer unrelated"}).status_code == 401
    print("Chat recovery status parity passed (pending state, owner scope, revision and deletion fences)")


if __name__ == "__main__":
    main()
