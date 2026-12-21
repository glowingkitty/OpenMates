"""Verify Personal snapshot scope and generation parity against Directus."""

import hashlib
import os
import uuid

import httpx
import psycopg

from items_gateway_support import GATEWAY_URL, admin_token, make_clients


def main() -> None:
    """Compare reuse, updates, Team exclusion and rollback on one disposable database."""
    user_id = str(uuid.uuid4())
    owner_hash = hashlib.sha256(user_id.encode()).hexdigest()
    collection = "/items/user_app_settings_and_memories"
    rust_path = "/internal/v1/personal-privacy-snapshot"
    legacy, general_reader = make_clients(admin_token())

    def snapshot(client: httpx.Client, path: str, known_generation: str | None) -> dict:
        response = client.post(path, json={"user_id": user_id, "known_generation": known_generation})
        assert response.status_code == 200
        data = response.json()["data"]
        timings = data.pop("phase_durations_ms", None)
        if data.get("supported"):
            assert set(timings) == {"generation_read", "snapshot_read"}
            assert all(isinstance(value, (int, float)) and value >= 0 for value in timings.values())
        return data

    def memory(team_hash: str | None, key: str) -> dict:
        return {
            "id": str(uuid.uuid4()),
            "hashed_user_id": owner_hash,
            "hashed_team_id": team_hash,
            "app_id": "code",
            "item_type": "parity-memory",
            "item_key": key,
            "encrypted_item_json": f"parity-ciphertext-{key}",
            "item_version": 1,
            "created_at": 1,
            "updated_at": 1,
        }

    with legacy, general_reader, httpx.Client(
        base_url=GATEWAY_URL,
        headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_PRIVACY_SNAPSHOT_TOKEN']}"},
        trust_env=False,
        timeout=30,
    ) as reader, httpx.Client(
        base_url=legacy.base_url,
        headers={"x-internal-service-token": os.environ["INTERNAL_API_SHARED_TOKEN"]},
        trust_env=False,
        timeout=30,
    ) as extension:
        response = legacy.post("/users", json={
            "id": user_id,
            "email": f"privacy-parity-{user_id}@example.com",
            "status": "active",
            "encrypted_settings": "parity-settings",
        })
        assert response.status_code == 200
        personal, team = memory(None, "personal"), memory("a" * 64, "team")
        assert legacy.post(collection, json=[personal, team]).status_code == 200

        assert general_reader.post(rust_path, json={"user_id": user_id}).status_code == 401
        before = snapshot(reader, rust_path, None)
        assert before == snapshot(extension, "/personal-privacy-snapshot", None)
        assert before["supported"] is True and before["unchanged"] is False
        assert before["personal_memories"]["encrypted_settings"] == "parity-settings"
        assert [row["id"] for row in before["personal_memories"]["memories"]] == [personal["id"]]
        generation = before["privacy_generation"]

        assert legacy.patch(f"{collection}/{team['id']}", json={"item_version": 2}).status_code == 200
        unchanged = snapshot(reader, rust_path, generation)
        assert unchanged == snapshot(extension, "/personal-privacy-snapshot", generation)
        assert unchanged == {"supported": True, "privacy_generation": generation, "unchanged": True}

        assert legacy.patch(f"{collection}/{personal['id']}", json={
            "encrypted_item_json": "parity-ciphertext-personal-updated",
            "item_version": 2,
            "updated_at": 2,
        }).status_code == 200
        changed = snapshot(reader, rust_path, generation)
        assert changed == snapshot(extension, "/personal-privacy-snapshot", generation)
        assert changed["unchanged"] is False and changed["privacy_generation"] != generation
        assert changed["personal_memories"]["memories"][0]["encrypted_item_json"] == "parity-ciphertext-personal-updated"

        assert legacy.patch(f"/users/{user_id}", json={"encrypted_settings": "parity-settings-updated"}).status_code == 200
        rolled_back = snapshot(extension, "/personal-privacy-snapshot", changed["privacy_generation"])
        assert rolled_back == snapshot(reader, rust_path, changed["privacy_generation"])
        assert rolled_back["unchanged"] is False
        assert rolled_back["personal_memories"]["encrypted_settings"] == "parity-settings-updated"

        with psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db:
            db.execute("ALTER TABLE public.directus_users DISABLE TRIGGER personal_privacy_settings_generation")
            try:
                token = rolled_back["privacy_generation"]
                assert snapshot(reader, rust_path, token) == {"supported": False}
                assert snapshot(extension, "/personal-privacy-snapshot", token) == {"supported": False}
            finally:
                db.execute("ALTER TABLE public.directus_users ENABLE TRIGGER personal_privacy_settings_generation")

    print("Personal privacy snapshot parity passed (scope, opaque data, generation reuse and rollback)")


if __name__ == "__main__":
    main()
