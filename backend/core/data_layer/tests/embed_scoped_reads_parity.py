"""Compare the five internal encrypted embed continuation operations."""

import os
from uuid import UUID, uuid4

import httpx
import psycopg

from items_gateway_support import DIRECTUS_URL, GATEWAY_URL


def main() -> None:
    chat, peer_chat, owner, peer_owner, embed = (c * 64 for c in "abcde")
    start = UUID(int=0)
    tied = sorted((uuid4(), uuid4()))
    with psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"]) as db:
        db.execute("SET LOCAL session_replication_role = 'replica'")
        for item, name, scope in (
            (tied[0], "fixture-a", chat), (tied[1], "fixture-b", chat), (uuid4(), "fixture-peer", peer_chat),
        ):
            db.execute(
                """
                INSERT INTO embeds (id, embed_id, hashed_embed_id, hashed_chat_id, hashed_user_id,
                                    encrypted_content, created_at, updated_at)
                VALUES (%s, %s, %s, %s, %s, 'fixture:opaque:content', 10, 20)
                """,
                (item, name, embed, scope, owner if scope == chat else peer_owner),
            )
        for kind, user, scope, cipher in (
            ("chat", owner, chat, "chat-selected"),
            ("chat", peer_owner, peer_chat, "chat-peer"),
            ("master", owner, None, "master-selected"),
            ("master", peer_owner, None, "master-peer"),
        ):
            db.execute(
                """
                INSERT INTO embed_keys (id, hashed_embed_id, key_type, hashed_chat_id, encrypted_embed_key,
                                        hashed_user_id, created_at)
                VALUES (%s, %s, %s, %s, %s, %s, 11)
                """,
                (uuid4(), embed, kind, scope, cipher, user),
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
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_EMBED_SCOPED_READ_TOKEN']}"},
            timeout=30,
            trust_env=False,
        ) as rust,
    ):
        legacy_path = "/embed-version-transaction/scoped-read"
        rust_path = "/internal/v1/embed-scoped-read"
        key_page = {"operation": "embed_key_window", "hashed_chat_id": chat, "hashed_user_id": owner,
                    "hashed_embed_ids": [embed], "include_master_keys": True, "after_id": str(start)}
        for body, field, values in (
            ({"operation": "embed_window", "hashed_chat_id": chat, "before_created_at": 10,
              "before_id": str(tied[1])}, "embed_id", ["fixture-a"]),
            ({"operation": "embed_changes", "hashed_chat_id": chat, "after_updated_at": 20,
              "after_embed_id": "fixture-a", "limit": 1}, "embed_id", ["fixture-b"]),
            (key_page, "encrypted_embed_key", ["chat-selected", "master-selected"]),
            ({**key_page, "hashed_user_id": None, "include_master_keys": False},
             "encrypted_embed_key", ["chat-selected"]),
            ({"operation": "complete_embeds", "hashed_chat_id": chat, "after_id": str(start)},
             "embed_id", ["fixture-a", "fixture-b"]),
            ({"operation": "complete_embed_keys", "hashed_chat_id": chat, "key_type": "chat",
              "after_id": str(start)}, "encrypted_embed_key", ["chat-selected"]),
            ({"operation": "complete_embed_keys", "hashed_embed_ids": [embed], "key_type": "master",
              "after_id": str(start)}, "encrypted_embed_key", ["master-peer", "master-selected"]),
        ):
            reference = legacy.post(legacy_path, json=body)
            actual = rust.post(rust_path, json=body)
            assert reference.status_code == actual.status_code == 200
            assert reference.json() == actual.json()
            assert sorted(row[field] for row in actual.json()["data"]) == values
        for bad in (
            {**key_page, "limit": None},
            {**key_page, "after_id": "A" * 36},
            {**key_page, "hashed_embed_ids": [embed, embed]},
            {**key_page, "include_master_keys": False},
            {**key_page, "unknown": True},
        ):
            reference = legacy.post(legacy_path, json=bad)
            actual = rust.post(rust_path, json=bad)
            assert reference.status_code == actual.status_code == 400
            assert reference.json() == actual.json()
        assert rust.post(rust_path, json=key_page, headers={"Authorization": "Bearer unrelated"}).status_code == 401
    print("Scoped embed parity passed (UUID cursors, opaque bytes, chat and owner key boundaries)")


if __name__ == "__main__":
    main()
