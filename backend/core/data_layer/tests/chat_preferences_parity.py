"""Compare scoped encrypted preference reads against the real Directus fixture."""

import asyncio
import base64
import hashlib
import json
import os

import httpx

from backend.core.api.app.services.directus.chat_model_preference_methods import (
    COLLECTION_NAME,
    ChatModelPreferenceMethods,
    create_chat_preference_reader,
    create_chat_preference_writer,
    hash_user_id,
)
from backend.core.api.app.services.chat_recovery_service import (
    ChatRecoveryProtocolError,
    ChatRecoveryService,
    create_chat_cleanup_writer,
    create_personal_chat_draft_writer,
)

PATH = "/internal/v1/chat-model-preferences/get"
WRITE_PATH = "/internal/v1/chat-model-preferences/upsert"
CHAT = "fixture-model-preference-chat"
OWNER = "fixture-preference-owner"
MEMBER = "fixture-preference-member"
STOP_VOICE_CHAT = "bbbbbbbb-7777-4000-8000-000000000057"
VOICE_ATTEMPT = "bbbbbbbb-7777-4000-8000-000000000033"


class DirectusPreferences:
    """Issue the existing scoped operation over the disposable Directus service."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client
        self.base_url = str(client.base_url)

    async def _make_api_request(self, method: str, url: str, **kwargs) -> httpx.Response:
        return await self.client.request(method, url, **kwargs)

    async def get_items(self, name: str, *, params: dict, admin_required: bool,
                        no_cache: bool, raise_on_error: bool) -> list:
        assert name == COLLECTION_NAME and admin_required and no_cache and raise_on_error
        response = await self.client.get(
            f"/items/{name}", params={**params, "filter": json.dumps(params["filter"])}
        )
        response.raise_for_status()
        return response.json()["data"]


async def verify_chat_preferences(directus: httpx.AsyncClient, public_reader: httpx.AsyncClient) -> None:
    """Check ciphertext, independent owners and denied reads on the same table."""
    fixtures = [
        {
            "id": f"bbbbbbbb-7777-4000-8000-{index:012d}",
            "hashed_user_id": hash_user_id(owner),
            "chat_id": CHAT,
            "encrypted_selected_ai_model": base64.b64encode(bytes([index]) * 32).decode(),
            "preference_v": index,
            "updated_at": 1767398400 + index,
        }
        for index, owner in ((1, OWNER), (2, MEMBER))
    ]
    response = await directus.post(f"/items/{COLLECTION_NAME}", json=fixtures)
    response.raise_for_status()
    old = ChatModelPreferenceMethods(DirectusPreferences(directus))
    os.environ["OPENMATES_CHAT_PREFERENCES_READ_BACKEND"] = "rust"
    reader = create_chat_preference_reader()
    assert reader is not None
    async with reader:
        new = ChatModelPreferenceMethods(None, reader)
        assert await old.get_preference(OWNER, CHAT) == await new.get_preference(OWNER, CHAT) == fixtures[0]
        assert await old.get_preference(MEMBER, CHAT) == await new.get_preference(MEMBER, CHAT) == fixtures[1]
        assert await old.get_preference("fixture-preference-outsider", CHAT) is None
        assert await new.get_preference("fixture-preference-outsider", CHAT) is None
        assert await old.get_preference(OWNER, "another-chat") is None
        assert await new.get_preference(OWNER, "another-chat") is None
        payload = {"owner_hash": hash_user_id(OWNER), "chat_id": CHAT}
        assert (await public_reader.post(PATH, json=payload)).status_code == 401
        assert (await reader.post(PATH, json={**payload, "owner_hash": OWNER})).status_code == 422
        await verify_preference_writes(directus, reader, old)


async def verify_preference_writes(
    directus: httpx.AsyncClient, reader: httpx.AsyncClient, old: ChatModelPreferenceMethods,
) -> None:
    """Compare writes on the shared database, including a racing expected version."""
    os.environ["OPENMATES_CHAT_PREFERENCES_WRITE_BACKEND"] = "rust"
    writer = create_chat_preference_writer()
    assert writer is not None
    ciphertext = base64.b64encode(bytes([9]) * 32).decode()
    payload = {
        "owner_hash": hash_user_id(OWNER),
        "chat_id": "fixture-preference-write",
        "encrypted_selected_ai_model": ciphertext,
        "expected_preference_v": 0,
        "updated_at": 1767398500,
    }
    async with writer:
        assert (await reader.post(WRITE_PATH, json=payload)).status_code == 401
        assert (await writer.post(PATH, json={"owner_hash": payload["owner_hash"], "chat_id": CHAT})).status_code == 401
        assert (await writer.post(WRITE_PATH, json={**payload, "encrypted_selected_ai_model": "plaintext"})).status_code == 422
        assert (await writer.post(WRITE_PATH, json={**payload, "expected_preference_v": 1})).status_code == 409
        first, second = await asyncio.gather(
            writer.post(WRITE_PATH, json=payload), writer.post(WRITE_PATH, json=payload),
        )
        assert sorted((first.status_code, second.status_code)) == [200, 409]
        assert first.json() == second.json() == await old.get_preference(OWNER, payload["chat_id"])
        stored = first.json()
        assert stored["encrypted_selected_ai_model"] == ciphertext and stored["preference_v"] == 1
        assert await old.get_preference(MEMBER, payload["chat_id"]) is None

        updated_payload = {
            **payload, "expected_preference_v": 1, "updated_at": 1767398600,
            "encrypted_selected_ai_model": base64.b64encode(bytes([10]) * 32).decode(),
        }
        response = await writer.post(WRITE_PATH, json=updated_payload)
        response.raise_for_status()
        updated = response.json()
        assert updated == await old.get_preference(OWNER, payload["chat_id"])
        assert updated["id"] == stored["id"] and updated["preference_v"] == 2
        assert updated["encrypted_selected_ai_model"] == updated_payload["encrypted_selected_ai_model"]
        stale = await writer.post(WRITE_PATH, json=updated_payload)
        assert stale.status_code == 409 and stale.json() == updated

        # A legacy edit remains immediately visible to Rust on the same connection target.
        legacy = await directus.patch(f"/items/{COLLECTION_NAME}/{stored['id']}", json={
            "encrypted_selected_ai_model": ciphertext, "preference_v": 3, "updated_at": 1767398700,
        })
        legacy.raise_for_status()
        new = ChatModelPreferenceMethods(None, reader)
        assert await new.get_preference(OWNER, payload["chat_id"]) == await old.get_preference(OWNER, payload["chat_id"])
        assert (await writer.post(WRITE_PATH, json={**payload, "expected_preference_v": 3})).json()["preference_v"] == 4
        await verify_real_cleanup(directus, reader, writer, ciphertext)
        await verify_cleanup_switch(directus, writer)


async def verify_real_cleanup(
    directus: httpx.AsyncClient, reader: httpx.AsyncClient, writer: httpx.AsyncClient, ciphertext: str,
) -> None:
    """Run the actual Python writer with the existing cleanup extension mounted."""
    chat_id = "bbbbbbbb-7777-4000-8000-000000000010"
    change = {"user_id": OWNER, "chat_id": chat_id, "encrypted_selected_ai_model": ciphertext}
    service = ChatModelPreferenceMethods(DirectusPreferences(directus), reader, writer)
    stored = await service.upsert_preference(**change, expected_preference_v=0)
    assert stored["encrypted_selected_ai_model"] == ciphertext and stored["preference_v"] == 1
    chat_hash = hashlib.sha256(chat_id.encode()).hexdigest()
    candidate = await directus.get(f"/items/chat_call_cleanup_candidates/{chat_hash}")
    candidate.raise_for_status()
    assert candidate.json()["data"]["state"] == "DISQUALIFIED"
    assert candidate.json()["data"]["hashed_user_id"] == hash_user_id(OWNER)

    fenced_owner = "fixture-fenced-preference-owner"
    fence = await directus.post("/items/chat_recovery_account_fences", json={
        "id": hash_user_id(fenced_owner), "fenced_at": "2026-01-03T00:00:00Z",
    })
    fence.raise_for_status()
    try:
        await service.upsert_preference(**{**change, "user_id": fenced_owner}, expected_preference_v=0)
    except ChatRecoveryProtocolError as error:
        assert error.status_code == 409 and error.code == "account_recovery_fenced"
    else:
        raise AssertionError("A fenced account reached preference persistence")
    assert await service.get_preference(fenced_owner, chat_id) is None


async def verify_cleanup_switch(directus: httpx.AsyncClient, preference_writer: httpx.AsyncClient) -> None:
    """Compare the real extension and Rust gate with the same Postgres fixtures."""
    os.environ["OPENMATES_CHAT_CLEANUP_BACKEND"] = "rust"
    writer = create_chat_cleanup_writer()
    assert writer is not None
    legacy = ChatRecoveryService(DirectusPreferences(directus))
    backend = DirectusPreferences(directus)
    backend._chat_cleanup_writer = writer
    switched = ChatRecoveryService(backend)
    operation = "update_call_cleanup_candidate"
    payload = {"protocol_version": 1, "hashed_user_id": hash_user_id(OWNER), "mode": "disqualify"}
    async with writer:
        chat_id = "bbbbbbbb-7777-4000-8000-000000000010"
        chat_hash = hashlib.sha256(chat_id.encode()).hexdigest()
        for data in ({**payload, "chat_id": chat_id}, {**payload, "hashed_chat_id": chat_hash}):
            assert (await legacy.execute(operation, data)) == (await switched.execute(operation, data)) == {
                "disqualified": True,
            }
        cases = [
            ({**payload, "chat_id": chat_id, "hashed_user_id": hash_user_id(MEMBER)}, 404, "chat_not_found"),
            ({**payload, "chat_id": chat_id, "hashed_user_id": hash_user_id("fixture-fenced-preference-owner")},
             409, "account_recovery_fenced"),
            ({**payload, "chat_id": chat_id, "hashed_chat_id": chat_hash}, 400, "invalid_cleanup_scope"),
        ]
        deleted_chat = "bbbbbbbb-7777-4000-8000-000000000015"
        response = await directus.post("/items/chat_recovery_chat_deletion_fences", json={
            "id": deleted_chat, "chat_id": deleted_chat, "hashed_user_id": hash_user_id(OWNER),
            "fenced_at": "2026-01-03T00:00:00Z",
        })
        response.raise_for_status()
        cases.append(({**payload, "chat_id": deleted_chat}, 404, "chat_not_found"))
        team_chat = "bbbbbbbb-7777-4000-8000-000000000016"
        response = await directus.post("/items/chats", json={
            "id": team_chat, "hashed_user_id": hash_user_id(OWNER), "hashed_team_id": hash_user_id("fixture-team"),
        })
        response.raise_for_status()
        for service in (legacy, switched):
            assert (await service.execute(operation, {**payload, "chat_id": team_chat})) == {"disqualified": False}
        for data, status, code in cases:
            for service in (legacy, switched):
                try:
                    await service.execute(operation, data)
                except ChatRecoveryProtocolError as error:
                    assert (error.status_code, error.code) == (status, code)
                else:
                    raise AssertionError(f"Cleanup should have returned {code}")
        denied = await preference_writer.post("/internal/v1/chat-cleanup/update", json=payload)
        assert denied.status_code == 401
        await verify_voice_transitions(directus, legacy, switched, payload)
        await verify_personal_draft_registration(directus, legacy, preference_writer)


async def verify_voice_transitions(
    directus: httpx.AsyncClient, legacy: ChatRecoveryService, switched: ChatRecoveryService, payload: dict,
) -> None:
    """Compare attempt bindings and retained call IDs across the two backends."""
    collection = "/items/chat_call_cleanup_candidates"
    operation = "update_call_cleanup_candidate"
    attempt_id = VOICE_ATTEMPT
    call_id = "a" * 32
    for case, (finish, expected) in enumerate((
        ({"ready_exposed": False}, ("FINISHED_UNREADY", None, True)),
        ({}, ("FINISHED", call_id, True)),
        ({"call_id": "b" * 32}, ("DISQUALIFIED", call_id, False)),
    )):
        for index, service in enumerate((legacy, switched)):
            # Use separate physical rows to compare identical initial state.
            number = 40 + 2 * case + index
            chat_id = f"bbbbbbbb-7777-4000-8000-{number:012d}"
            row_id = hashlib.sha256(chat_id.encode()).hexdigest()
            seed = await directus.post(collection, json={
                "id": row_id, "hashed_user_id": payload["hashed_user_id"], "attempt_id": attempt_id,
                "state": "CANDIDATE", "created_at": "2026-01-03T00:00:00Z",
            })
            seed.raise_for_status()
            request = {**payload, "chat_id": chat_id, "cleanup_attempt_id": attempt_id, "call_id": call_id}
            assert await service.execute(operation, {**request, "mode": "start"}) == {"eligible": True}
            result = await service.execute(operation, {**request, "mode": "finish", **finish})
            saved = await directus.get(f"{collection}/{row_id}")
            saved.raise_for_status()
            row = saved.json()["data"]
            assert (row["state"], row["call_id"], result["eligible"]) == expected

    missing = {**payload, "chat_id": "bbbbbbbb-7777-4000-8000-000000000049", "mode": "finish",
               "cleanup_attempt_id": attempt_id, "call_id": call_id}
    for service in (legacy, switched):
        assert await service.execute(operation, missing) == {"eligible": False}
        try:
            await service.execute(operation, {**missing, "ready_exposed": None})
        except ChatRecoveryProtocolError as error:
            assert (error.status_code, error.code) == (400, "invalid_ready_exposure_proof")
        else:
            raise AssertionError("Null cannot be used as proof that a call ID was never exposed")


async def verify_personal_draft_registration(
    directus: httpx.AsyncClient, legacy: ChatRecoveryService, unrelated_writer: httpx.AsyncClient,
) -> None:
    """Compare immutable shell creation, repeat registration and a cleared draft."""
    os.environ["OPENMATES_PERSONAL_CHAT_DRAFT_BACKEND"] = "rust"
    writer = create_personal_chat_draft_writer()
    assert writer is not None
    backend = DirectusPreferences(directus)
    backend._personal_chat_draft_writer = writer
    switched = ChatRecoveryService(backend)
    projection = "hashed_user_id,encrypted_chat_key,created_at,messages_v,title_v,metadata_v,is_shared,is_private"
    expected_shell = {
        "hashed_user_id": hash_user_id(OWNER), "encrypted_chat_key": "opaque-wrapped-draft-key+/=",
        "created_at": 1767398500, "messages_v": 0, "title_v": 0, "metadata_v": 0,
        "is_shared": False, "is_private": True,
    }
    async with writer:
        for index, service in enumerate((legacy, switched)):
            chat_id = f"bbbbbbbb-7777-4000-8000-{60 + index:012d}"
            params = {
                "hashed_user_id": expected_shell["hashed_user_id"], "chat_id": chat_id,
                "encrypted_chat_key": expected_shell["encrypted_chat_key"], "created_at": expected_shell["created_at"],
                "cleanup_attempt_id": VOICE_ATTEMPT,
            }
            receipt = {"chat_id": chat_id, "created": True, "cleanup_attempt_id": VOICE_ATTEMPT}
            assert await service.register_personal_chat_draft(**params) == receipt
            assert await service.register_personal_chat_draft(**params) == {**receipt, "created": False}
            for change, expected in (
                ({"encrypted_chat_key": "different-key"}, (409, "immutable_chat_key_mismatch")),
                ({"hashed_user_id": hash_user_id(MEMBER)}, (404, "chat_not_found")),
                ({"hashed_user_id": hash_user_id("fixture-fenced-preference-owner")},
                 (409, "account_recovery_fenced")),
            ):
                try:
                    await service.register_personal_chat_draft(**{**params, **change})
                except ChatRecoveryProtocolError as error:
                    assert (error.status_code, error.code) == expected
                else:
                    raise AssertionError(f"Draft registration should have rejected {expected[1]}")
            stored = await directus.get(f"/items/chats/{chat_id}", params={"fields": projection})
            stored.raise_for_status()
            assert stored.json()["data"] == expected_shell
            prior_draft = f"bbbbbbbb-7777-4000-8000-{62 + index:012d}"
            draft = await directus.post("/items/drafts", json={
                "chat_id": prior_draft, "hashed_user_id": params["hashed_user_id"], "encrypted_content": None,
            })
            draft.raise_for_status()
            assert await service.register_personal_chat_draft(**{**params, "chat_id": prior_draft}) == {
                "chat_id": prior_draft, "created": True,
            }
        denied = await unrelated_writer.post("/internal/v1/personal-chat-draft/register", json=params)
        assert denied.status_code == 401
