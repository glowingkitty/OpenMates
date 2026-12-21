"""Verify that native queue reads preserve Personal, Team and Direct chat access."""

import os
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Json

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def main() -> None:
    owner, viewer, outsider, team = (char * 64 for char in "abcd")
    personal, shared, direct, task, job = (uuid4() for _ in range(5))
    with psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"]) as db:
        db.execute("SET LOCAL session_replication_role = 'replica'")
        db.execute("INSERT INTO teams (id, hashed_team_id, status) VALUES (%s, %s, 'active')", (uuid4(), team))
        for actor, role in ((owner, "member"), (viewer, "viewer"), (outsider, "member")):
            db.execute(
                """
                INSERT INTO team_memberships(id, hashed_team_id, hashed_user_id, status, role)
                VALUES (%s, %s, %s, 'active', %s)
                """,
                (uuid4(), team, actor, role),
            )
        db.execute(
            "INSERT INTO chats (id, hashed_user_id, messages_v) VALUES (%s, %s, 8)",
            (personal, owner),
        )
        db.execute(
            "INSERT INTO chats (id, hashed_team_id, chat_visibility, messages_v) VALUES (%s, %s, 'team', 17)",
            (shared, team),
        )
        db.execute(
            """
            INSERT INTO chats (id, hashed_team_id, chat_visibility, participant_user_hashes,
                               participant_key_envelopes, messages_v)
            VALUES (%s, %s, 'direct', %s, %s, 21)
            """,
            (
                direct, team, Json([owner, viewer]),
                Json({
                    owner: {"key_id": "fixture-v1", "encrypted_chat_key": "OMDM1." + "a" * 16},
                    viewer: {"key_id": "fixture-v2", "pq_key_id": "b" * 64,
                             "encrypted_chat_key_v2": "OMDM2." + "b" * 16, "pq_confirmed": True},
                }),
            ),
        )
        for chat, actor, name, revision, created in (
            (personal, owner, "fixture-first", 3, 5), (personal, owner, "fixture-next", 4, 6),
            (personal, outsider, "fixture-private", 1, 4), (shared, owner, "fixture-team", 1, 5),
            (direct, viewer, "fixture-direct", 1, 5),
        ):
            db.execute(
                """
                INSERT INTO messages (id, chat_id, hashed_user_id, client_message_id,
                                      role, queue_dispatch_status, queue_dispatch_mode, queue_revision, created_at)
                VALUES (%s, %s, %s, %s, 'user', 'queued', 'follow_up', %s, %s)
                """,
                (uuid4(), chat, actor, name, revision, created),
            )
        db.execute(
            """
            INSERT INTO chat_completion_recovery_jobs (id, chat_id, hashed_user_id, inference_task_id,
                                                       assistant_message_id, state, sealed_payload_digest)
            VALUES (%s, %s, %s, %s, 'fixture-assistant', 'AVAILABLE', 'fixture-digest')
            """,
            (job, direct, owner, task),
        )
    with (
        httpx.Client(
            base_url=DIRECTUS_URL,
            headers={"X-Internal-Service-Token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
            timeout=30, trust_env=False,
        ) as legacy,
        httpx.Client(
            base_url=GATEWAY_URL,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_CHAT_QUEUE_READ_TOKEN']}"},
            timeout=30, trust_env=False,
        ) as rust,
    ):
        base = {"protocol_version": 1, "chat_id": str(personal), "hashed_user_id": owner}

        def verify(operation, inputs, code):
            old = legacy.post("/chat-recovery-transaction", json={"operation": operation, "data": inputs})
            new = rust.post(f"/internal/v1/chat-queue-reads/{operation}", json=inputs)
            assert old.status_code == new.status_code == code, (operation, old.status_code, new.status_code)
            assert old.json() == new.json(), operation
            return new.json()

        pending = "list_pending_queued_messages"
        row = verify(pending, {**base, "limit": 1}, 200)["data"]
        assert row["truncated"] and row["messages_v"] == 8
        assert [item["message_id"] for item in row["messages"]] == ["fixture-first"]
        assert verify(pending, {**base, "hashed_user_id": outsider, "limit": 1}, 200) == {
            "data": {"status": "forbidden"},
        }
        team_scope = {**base, "chat_id": str(shared), "hashed_team_id": team}
        assert verify(pending, {**team_scope, "limit": 1}, 200)["data"]["messages"][0]["message_id"] == "fixture-team"
        assert verify(pending, {**team_scope, "hashed_user_id": viewer, "limit": 1}, 404) == {
            "error": {"code": "chat_not_found"},
        }
        direct_scope = {**team_scope, "chat_id": str(direct), "hashed_user_id": viewer}
        assert verify(pending, {**direct_scope, "limit": 1}, 200)["data"]["messages"][0]["message_id"] == "fixture-direct"
        assert verify(pending, {**direct_scope, "hashed_user_id": outsider, "limit": 1}, 404) == {
            "error": {"code": "chat_not_found"},
        }
        receipt = verify("get_sealed_job_receipt", {
            **direct_scope, "inference_task_id": str(task), "assistant_message_id": "fixture-assistant",
        }, 200)["data"]
        assert receipt["job_id"] == str(job) and receipt["sealed_payload_digest"] == "fixture-digest"
        revision = verify("get_queued_revision_state", {**base, "message_id": "fixture-first"}, 200)["data"]
        assert revision["queue_revision"] == 3 and revision["recovery_preflight_id"] is None
        assert verify(pending, {**base, "limit": 0}, 400) == {"error": {"code": "invalid_limit"}}
        assert rust.post(f"/internal/v1/chat-queue-reads/{pending}", json={**base, "limit": 1},
                         headers={"Authorization": "Bearer unrelated"}).status_code == 401
    print("Chat queue read parity passed (scope, viewer permissions, revisions and opaque receipts)")


if __name__ == "__main__":
    main()
