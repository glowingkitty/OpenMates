"""Compare monotonic conversation-version updates on the original rows."""

import os
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def main() -> None:
    chat, message = uuid4(), uuid4()
    owner, peer = "a" * 64, "b" * 64
    with (
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=DIRECTUS_URL,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
            timeout=30, trust_env=False,
        ) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_CHAT_MESSAGE_VERSION_TOKEN']}"},
            timeout=30, trust_env=False,
        ) as rust,
    ):
        db.execute("SET session_replication_role = 'replica'")
        db.execute(
            """
            INSERT INTO chats (id, hashed_user_id, messages_v, last_edited_overall_timestamp,
                               last_message_timestamp, updated_at)
            VALUES (%s, %s, 11, 40, 35, 2100000000)
            """,
            (chat, owner),
        )
        db.execute(
            """
            INSERT INTO messages (id, chat_id, hashed_user_id, role, client_message_id, encrypted_content)
            VALUES (%s, %s, %s, 'user', 'fixture-message', 'fixture-ciphertext')
            """,
            (message, str(chat), owner),
        )
        body = {"protocol_version": 1, "chat_id": str(chat), "hashed_user_id": owner,
                "message_id": "fixture-message", "messages_v": 3, "timestamp": 20}

        def verify(change, result, status=200):
            payload = {**body, **change}
            old = legacy.post("/chat-recovery-transaction", json={
                "operation": "advance_user_message_version", "data": payload,
            })
            new = rust.post("/internal/v1/chat-message-version", json=payload)
            assert old.status_code == new.status_code == status, (old.status_code, new.status_code)
            assert old.json() == new.json() == result

        verify({}, {"data": {"status": "updated", "messages_v": 11}})
        verify({"hashed_user_id": peer, "messages_v": 100}, {"data": {"status": "forbidden"}})
        verify({"message_id": "missing", "messages_v": 100}, {"data": {"status": "not_persisted"}})
        verify({"messages_v": -1}, {"error": {"code": "invalid_messages_v"}}, 400)
        assert rust.post("/internal/v1/chat-message-version", json=body,
                         headers={"Authorization": "Bearer unrelated"}).status_code == 401

        assert rust.post("/internal/v1/chat-message-version", json={**body, "messages_v": 24, "timestamp": 75}).json() == {
            "data": {"status": "updated", "messages_v": 24},
        }
        verify({"messages_v": 20, "timestamp": 60}, {"data": {"status": "updated", "messages_v": 24}})
        assert db.execute(
            """
            SELECT messages_v, last_edited_overall_timestamp, last_message_timestamp, updated_at
            FROM chats WHERE id = %s
            """,
            (chat,),
        ).fetchone() == (24, 75, 75, 2_100_000_000)
        assert db.execute(
            "SELECT encrypted_content FROM messages WHERE id = %s", (message,),
        ).fetchone() == ("fixture-ciphertext",)

    with psycopg.connect(os.environ["OPENMATES_DATA_CHAT_MESSAGE_VERSION_DATABASE_URL"]) as writer:
        assert writer.execute(
            """
            SELECT has_table_privilege('public.chats', 'UPDATE'),
                   has_schema_privilege('public', 'CREATE')
            """
        ).fetchone() == (False, False)
    print("Chat message-version parity passed (ownership, monotonic version/timestamps and rollback)")


if __name__ == "__main__":
    main()
