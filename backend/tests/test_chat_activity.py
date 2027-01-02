"""Activity snapshots expose only authorized IDs and preserve client ancestry.

No inference, account, real cache or runtime services are required here.
The same snapshot drives web, Apple and terminal sidebar activity.
Failure is explicit, so clients cannot mistake unavailable state for idle chats.
"""
from types import SimpleNamespace
from unittest.mock import AsyncMock
import pytest
from fastapi import HTTPException
from backend.tests.runtime_import_stubs import install_code_route_import_stubs
install_code_route_import_stubs()
from backend.core.api.app.routes.chats import get_chat_activity, sidebar_chat_metadata, SidebarChatMetadataRequest, _require_chat_read_access  # noqa: E402
from backend.core.api.app.services.directus.chat_methods import ChatMethods  # noqa: E402

# contract-test: supporting surface=rest_api assertions=chat-navigation.activity.global-running
@pytest.mark.asyncio
async def test_activity_contains_running_children_and_owned_ancestors_only():
    chat = SimpleNamespace(get_chat_activity_candidates=AsyncMock(return_value=[
        {"id": "trip"}, {"id": "hotels", "parent_id": "trip", "is_sub_chat": True},
        {"id": "idle"}, {"id": "orphan", "parent_id": "foreign"},
    ]))
    cache = SimpleNamespace(get_active_ai_tasks=AsyncMock(return_value={"hotels": "task-1", "orphan": "task-2", "foreign": "ignored"}))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(directus_service=SimpleNamespace(chat=chat), cache_service=cache)))
    result = await get_chat_activity(request, current_user=SimpleNamespace(id="user-1"))
    assert result["active_tasks"] == [{"chat_id": "hotels", "task_id": "task-1"}, {"chat_id": "orphan", "task_id": "task-2"}]
    assert {row["chat_id"] for row in result["chats"]} == {"trip", "hotels", "orphan"}
    assert next(row for row in result["chats"] if row["chat_id"] == "orphan")["parent_id"] is None
    cache.get_active_ai_tasks.assert_awaited_once_with(["trip", "hotels", "idle", "orphan"])

# contract-test: supporting surface=rest_api assertions=chat-navigation.activity.global-running
@pytest.mark.asyncio
async def test_activity_unavailability_is_not_an_empty_snapshot():
    chat = SimpleNamespace(get_chat_activity_candidates=AsyncMock(side_effect=RuntimeError("unavailable")))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(cache_service=SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=None)), directus_service=SimpleNamespace(get_items=AsyncMock(return_value=[]), chat=chat, chat_key_wrapper=SimpleNamespace(get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[]))))))
    with pytest.raises(HTTPException) as error:
        await get_chat_activity(request, current_user=SimpleNamespace(id="user-1"))
    assert error.value.status_code == 503

# contract-test: supporting surface=rest_api assertions=chat-navigation.activity.global-running,projects.lifecycle.encrypted-crud
@pytest.mark.asyncio
async def test_activity_candidate_query_preserves_team_and_personal_ownership():
    directus = SimpleNamespace(get_items=AsyncMock(return_value=[]))
    methods = ChatMethods(directus)
    await methods.get_chat_activity_candidates("user-1")
    params = directus.get_items.call_args.kwargs["params"]
    # The internal query needs the direct-chat fields to filter participants;
    # get_chat_activity still returns only authorized IDs and ancestry.
    assert params["fields"] == (
        "id,parent_id,is_sub_chat,hashed_team_id,chat_visibility,"
        "participant_user_hashes,participant_key_envelopes,encrypted_chat_key"
    )
    assert params["filter[hashed_team_id][_null]"] is True
    assert "filter[hashed_user_id][_eq]" in params
    await methods.get_chat_activity_candidates("user-1", "team-one")
    params = directus.get_items.call_args.kwargs["params"]
    assert "filter[hashed_team_id][_eq]" in params
    assert "filter[hashed_user_id][_eq]" not in params


# contract-test: supporting surface=rest_api assertions=teams.direct-chat.participant-isolation
@pytest.mark.asyncio
async def test_personal_sidebar_skips_team_row_but_exact_read_rejects_it():
    chat = SimpleNamespace(
        check_chat_ownership=AsyncMock(return_value=True),
        get_chat_metadata=AsyncMock(return_value={"id": "team-owned", "hashed_team_id": "team-hash"}),
    )
    directus = SimpleNamespace(chat=chat, chat_key_wrapper=SimpleNamespace(
        get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[])))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        directus_service=directus,
        cache_service=SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=None)),
    )))
    result = await sidebar_chat_metadata(
        SidebarChatMetadataRequest(chat_ids=["team-owned"]), request,
        current_user=SimpleNamespace(id="user-1"),
    )
    assert result["chats"] == []
    with pytest.raises(HTTPException) as exact:
        await _require_chat_read_access(request, "team-owned", None, "user-1")
    assert exact.value.status_code == 404

# contract-test: supporting surface=rest_api assertions=chat-navigation.projects.nested-readable,chat-navigation.activity.global-running
@pytest.mark.asyncio
async def test_sidebar_hydrates_ciphertext_without_transcripts_or_cross_scope_data():
    chat = SimpleNamespace(check_chat_ownership=AsyncMock(return_value=True), get_chat_metadata=AsyncMock(side_effect=[
        {"id": "owned", "encrypted_title": "cipher-title", "encrypted_chat_key": "cipher-key", "created_at": 1},
        {"id": "team-owned", "hashed_team_id": "team-hash"},
    ]))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(cache_service=SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=None)), directus_service=SimpleNamespace(get_items=AsyncMock(return_value=[]), chat=chat, chat_key_wrapper=SimpleNamespace(get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[]))))))
    result = await sidebar_chat_metadata(SidebarChatMetadataRequest(chat_ids=["owned", "owned", "team-owned"]), request, current_user=SimpleNamespace(id="user-1"))
    assert [row["id"] for row in result["chats"]] == ["owned"]
    assert result["chats"][0]["encrypted_title"] == "cipher-title"
    assert "messages" not in result["chats"][0]
    assert chat.check_chat_ownership.await_count == 2

# contract-test: supporting surface=rest_api assertions=chat-navigation.projects.nested-readable,chat-navigation.activity.global-running
@pytest.mark.asyncio
async def test_sidebar_team_metadata_uses_only_the_current_team_key_wrapper():
    from hashlib import sha256
    team_hash = sha256(b'team-one').hexdigest()
    wrappers = SimpleNamespace(get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[{
        'hashed_chat_id': sha256(b'owned').hexdigest(), 'key_type': 'team', 'encrypted_chat_key': 'team-wrapped',
    }]))
    directus = SimpleNamespace(chat=SimpleNamespace(get_chat_metadata=AsyncMock(return_value={
        'id': 'owned', 'hashed_team_id': team_hash, 'encrypted_chat_key': 'legacy-master-wrapped',
    })), team=SimpleNamespace(require_team_role=AsyncMock()), chat_key_wrapper=wrappers)
    directus.get_items = AsyncMock(return_value=[])
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(directus_service=directus, cache_service=SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=None)))))
    result = await sidebar_chat_metadata(SidebarChatMetadataRequest(chat_ids=['owned']), request, team_id='team-one', current_user=SimpleNamespace(id='user-1'))
    assert result['chats'][0]['encrypted_chat_key'] == 'team-wrapped'
    assert wrappers.get_wrappers_by_hashed_chat_ids_batch.call_args.kwargs == {'hashed_team_id': team_hash}


# contract-test: direct surface=rest_api assertions=teams.direct-chat.participant-isolation
@pytest.mark.asyncio
async def test_sidebar_direct_chat_keeps_participants_and_only_the_callers_envelope():
    from hashlib import sha256
    alice_hash = sha256(b'alice').hexdigest()
    bob_hash = sha256(b'bob').hexdigest()
    alice_envelope = 'OMDM1.' + 'a' * 32
    bob_envelope = 'OMDM1.' + 'b' * 32
    chat_row = {
        'id': 'private-chat', 'hashed_team_id': sha256(b'team-one').hexdigest(),
        'chat_visibility': 'direct', 'encrypted_chat_key': None,
        'participant_user_hashes': [alice_hash, bob_hash],
        'participant_key_envelopes': {
            alice_hash: {'key_id': 'alice-key', 'encrypted_chat_key': alice_envelope},
            bob_hash: {'key_id': 'bob-key', 'encrypted_chat_key': bob_envelope},
        },
    }
    directus = SimpleNamespace(
        chat=SimpleNamespace(get_chat_metadata=AsyncMock(return_value=chat_row)),
        team=SimpleNamespace(require_team_role=AsyncMock()),
        chat_key_wrapper=SimpleNamespace(get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[])),
        get_items=AsyncMock(return_value=[{'id': 'active'}]),
    )
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        directus_service=directus,
        cache_service=SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=None)),
    )))
    body = SidebarChatMetadataRequest(chat_ids=['private-chat'])
    for user_id, expected_envelope in [('alice', alice_envelope), ('bob', bob_envelope)]:
        result = await sidebar_chat_metadata(body, request, team_id='team-one', current_user=SimpleNamespace(id=user_id))
        assert len(result['chats']) == 1
        projected = result['chats'][0]
        assert projected['chat_visibility'] == 'direct'
        assert projected['participant_user_hashes'] == [alice_hash, bob_hash]
        assert projected['encrypted_chat_key'] == expected_envelope
        assert 'participant_key_envelopes' not in projected
        assert projected['chat_key_wrappers'] == []
    with pytest.raises(HTTPException) as outsider:
        await sidebar_chat_metadata(body, request, team_id='team-one', current_user=SimpleNamespace(id='owner'))
    assert outsider.value.status_code == 404

# contract-test: supporting surface=rest_api assertions=chat-navigation.draft-only.addressable,chats.persistence.client-encrypted
@pytest.mark.asyncio
async def test_sidebar_includes_only_the_requesting_users_authoritative_encrypted_draft():
    from hashlib import sha256
    chat = SimpleNamespace(check_chat_ownership=AsyncMock(return_value=True), get_chat_metadata=AsyncMock(return_value={
        'id': 'owned', 'last_edited_overall_timestamp': 100, 'updated_at': 200,
    }))
    cache = SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=('cipher-markdown', 3, 'cipher-preview')))
    directus = SimpleNamespace(chat=chat, get_items=AsyncMock(return_value=[]),
        chat_key_wrapper=SimpleNamespace(get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[])))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(directus_service=directus, cache_service=cache)))
    result = await sidebar_chat_metadata(SidebarChatMetadataRequest(chat_ids=['owned']), request, current_user=SimpleNamespace(id='user-1'))
    row = result['chats'][0]
    assert row['encrypted_draft_md'] == 'cipher-markdown'
    assert row['encrypted_draft_preview'] == 'cipher-preview'
    assert row['draft_v'] == 3 and row['last_edited_overall_timestamp'] == 100
    assert 'draft' not in row and 'messages' not in row
    cache.get_user_draft_from_cache.assert_awaited_once_with(user_id='user-1', chat_id='owned')
    assert directus.get_items.call_args.kwargs['params']['filter[hashed_user_id][_eq]'] == sha256(b'user-1').hexdigest()
    chat.check_chat_ownership.return_value = False
    cache.get_user_draft_from_cache.reset_mock()
    with pytest.raises(HTTPException) as error:
        await sidebar_chat_metadata(SidebarChatMetadataRequest(chat_ids=['foreign']), request, current_user=SimpleNamespace(id='user-1'))
    assert error.value.status_code == 404
    cache.get_user_draft_from_cache.assert_not_awaited()

# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,teams.direct-chat.participant-isolation
@pytest.mark.asyncio
async def test_selected_read_details_opt_in_keeps_default_wire_exact_and_allowlists_ciphertext():
    source = {
        'id': 'owned', 'created_at': 0, 'updated_at': 1700000000000,
        'last_edited_overall_timestamp': 1700000001,
        'encrypted_follow_up_request_suggestions': 'authenticated-ciphertext', 'unread_count': 2,
        'unknown_private_field': 'never-project', 'messages': [{'content': 'never-project'}],
    }
    chat = SimpleNamespace(check_chat_ownership=AsyncMock(return_value=True),
                           get_chat_metadata=AsyncMock(return_value=source))
    cache = SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=None))
    directus = SimpleNamespace(chat=chat, get_items=AsyncMock(return_value=[]),
        chat_key_wrapper=SimpleNamespace(get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[])))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(cache_service=cache, directus_service=directus)))
    legacy = await sidebar_chat_metadata(SidebarChatMetadataRequest(chat_ids=['owned']), request, current_user=SimpleNamespace(id='owner'))
    detailed = await sidebar_chat_metadata(SidebarChatMetadataRequest(chat_ids=['owned'], include_read_details=True), request, current_user=SimpleNamespace(id='owner'))
    row = detailed['chats'][0]
    details = row.pop('read_details')
    assert detailed == legacy
    assert legacy['chats'][0]['created_at'] == '0'
    assert legacy['chats'][0]['updated_at'] == '1700000000000'
    assert details == {'created_at': 0, 'updated_at': 1700000000000,
        'last_edited_overall_timestamp': 1700000001,
        'encrypted_follow_up_request_suggestions': 'authenticated-ciphertext',
        'unread_count': 2}
    assert 'encrypted_follow_up_request_suggestions' not in legacy['chats'][0]
    assert 'unread_count' not in legacy['chats'][0]
    assert 'unknown_private_field' not in row and 'messages' not in row
    chat.check_chat_ownership.assert_awaited_with('owned', 'owner')


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,teams.direct-chat.participant-isolation
@pytest.mark.asyncio
async def test_selected_read_details_does_not_bypass_personal_or_team_acl_or_read_drafts_on_denial():
    from hashlib import sha256
    from backend.core.api.app.services.directus.team_methods import TeamPermissionError
    chat = SimpleNamespace(check_chat_ownership=AsyncMock(return_value=False), get_chat_metadata=AsyncMock(return_value={
        'id': 'owned', 'hashed_team_id': sha256(b'team').hexdigest(),
        'encrypted_follow_up_request_suggestions': 'team-ciphertext',
    }))
    cache = SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=None))
    directus = SimpleNamespace(chat=chat, team=SimpleNamespace(require_team_role=AsyncMock()),
        get_items=AsyncMock(return_value=[]), chat_key_wrapper=SimpleNamespace(get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[])))
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(cache_service=cache, directus_service=directus)))
    body = SidebarChatMetadataRequest(chat_ids=['owned'], include_read_details=True)
    with pytest.raises(HTTPException) as denied:
        await sidebar_chat_metadata(body, request, current_user=SimpleNamespace(id='outsider'))
    assert denied.value.status_code == 404
    cache.get_user_draft_from_cache.assert_not_awaited()
    result = await sidebar_chat_metadata(body, request, team_id='team', current_user=SimpleNamespace(id='member'))
    assert result['chats'][0]['read_details']['encrypted_follow_up_request_suggestions'] == 'team-ciphertext'
    directus.team.require_team_role.assert_awaited_with('team', 'member', {'owner', 'admin', 'member', 'viewer'})
    cache.get_user_draft_from_cache.reset_mock()
    directus.team.require_team_role.side_effect = TeamPermissionError('denied')
    with pytest.raises(HTTPException) as denied:
        await sidebar_chat_metadata(body, request, team_id='team', current_user=SimpleNamespace(id='outsider'))
    assert denied.value.status_code == 403
    cache.get_user_draft_from_cache.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
@pytest.mark.parametrize('invalid', [None, 0, 1, 'true', [], {}])
def test_selected_read_details_flag_is_strict_boolean(invalid):
    from pydantic import ValidationError
    with pytest.raises(ValidationError):
        SidebarChatMetadataRequest(chat_ids=['owned'], include_read_details=invalid)


def _share_state_request(row):
    chat = SimpleNamespace(check_chat_ownership=AsyncMock(return_value=True), get_chat_metadata=AsyncMock(return_value=row))
    directus = SimpleNamespace(chat=chat, team=SimpleNamespace(require_team_role=AsyncMock()),
        get_items=AsyncMock(return_value=[]),
        chat_key_wrapper=SimpleNamespace(get_wrappers_by_hashed_chat_ids_batch=AsyncMock(return_value=[])))
    cache = SimpleNamespace(get_user_draft_from_cache=AsyncMock(return_value=None))
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(cache_service=cache, directus_service=directus)))


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
@pytest.mark.asyncio
@pytest.mark.parametrize('stored,expected', [
    ({'is_shared': True}, True), ({'is_shared': False}, False), ({'is_shared': None}, None), ({}, None),
])
async def test_share_state_is_the_database_value_and_only_on_request(stored, expected):
    request = _share_state_request({'id': 'owned', **stored})
    owner = SimpleNamespace(id='owner')
    plain = await sidebar_chat_metadata(SidebarChatMetadataRequest(chat_ids=['owned']), request, current_user=owner)
    asked = await sidebar_chat_metadata(
        SidebarChatMetadataRequest(chat_ids=['owned'], include_share_state=True), request, current_user=owner)
    assert 'is_shared' not in plain['chats'][0]
    # A missing value stays null and is never turned into "not shared".
    assert asked['chats'][0].pop('is_shared') is expected
    assert asked == plain


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,teams.direct-chat.participant-isolation
@pytest.mark.asyncio
async def test_share_state_is_never_given_to_a_team_or_an_outsider():
    from hashlib import sha256
    request = _share_state_request({'id': 'owned', 'is_shared': True, 'hashed_team_id': sha256(b'team').hexdigest()})
    body = SidebarChatMetadataRequest(chat_ids=['owned'], include_share_state=True)
    team = await sidebar_chat_metadata(body, request, team_id='team', current_user=SimpleNamespace(id='member'))
    assert len(team['chats']) == 1 and 'is_shared' not in team['chats'][0]
    request.app.state.directus_service.chat.check_chat_ownership.return_value = False
    with pytest.raises(HTTPException) as denied:
        await sidebar_chat_metadata(body, request, current_user=SimpleNamespace(id='outsider'))
    assert denied.value.status_code == 404
