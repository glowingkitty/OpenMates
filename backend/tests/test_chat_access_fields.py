"""The Project access check reads a fresh chat row with only the fields it checks.

It still reads Directus on every check (never a cache), as admin, and refuses a
chat of another owner; it only leaves out the large encrypted metadata fields.
"""
# contract-test-file: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline

import hashlib
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.core.api.app.services.directus.chat_methods import (
    CHAT_ACCESS_FIELDS,
    CHAT_METADATA_FIELDS_FALLBACK,
    ChatMethods,
)
from backend.core.api.app.services.project_write_authorization_service import (
    ProjectWriteAuthorizationError,
    ProjectWriteAuthorizationService,
)

CHAT_ID = "0f8fad5b-d9cb-469f-a165-70867728950e"


def _hash(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_access_fields_are_readable_wherever_the_metadata_fallback_is() -> None:
    assert set(CHAT_ACCESS_FIELDS.split(",")) <= set(CHAT_METADATA_FIELDS_FALLBACK.split(","))


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_chat_metadata_with_fields_makes_one_fresh_read_of_those_fields() -> None:
    directus = SimpleNamespace(get_items=AsyncMock(return_value=None))
    methods = ChatMethods(directus)
    assert await methods.get_chat_metadata(CHAT_ID, admin_required=True, fields=CHAT_ACCESS_FIELDS) is None
    directus.get_items.assert_awaited_once()
    call = directus.get_items.await_args
    assert call.args[0] == "chats"
    assert call.kwargs["params"]["fields"] == CHAT_ACCESS_FIELDS
    assert call.kwargs["params"]["filter[id][_eq]"] == CHAT_ID
    assert call.kwargs["no_cache"] is True
    assert call.kwargs["admin_required"] is True


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_access_check_reads_only_access_fields_and_still_refuses_another_owner() -> None:
    row = {"id": CHAT_ID, "hashed_user_id": _hash("user-1"), "hashed_team_id": None, "messages_v": 3}
    chat = SimpleNamespace(get_chat_metadata=AsyncMock(return_value=row))
    service = ProjectWriteAuthorizationService(SimpleNamespace(chat=chat), SimpleNamespace())
    assert await service._require_chat_access("user-1", CHAT_ID, None) == row
    chat.get_chat_metadata.assert_awaited_once_with(CHAT_ID, admin_required=True, fields=CHAT_ACCESS_FIELDS)
    with pytest.raises(ProjectWriteAuthorizationError) as refused:
        await service._require_chat_access("user-2", CHAT_ID, None)
    assert refused.value.code == "CHAT_NOT_FOUND"
