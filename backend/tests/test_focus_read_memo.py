"""Repeated Project Focus checks of one turn reuse its reads only before the model runs."""
# contract-test-file: infrastructure

from __future__ import annotations

import asyncio

import pytest

from backend.core.api.app.services.focus_read_memo import (
    close_pre_model_focus_reads,
    open_pre_model_focus_reads,
)
from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService
from backend.tests.test_project_write_authorization import (
    MemoryCache,
    activate,
    personal_directus,
    project_settings,
)


@pytest.fixture(autouse=True)
def _no_redis_rights_bump(monkeypatch):
    """Activating a focus bumps the warm-rights epoch; that Redis counter is covered in test_warm_project_rights_and_tail."""
    from backend.core.api.app.services import project_warm_rights_epoch

    async def bump(cache, user_id):
        return None

    monkeypatch.setattr(project_warm_rights_epoch, "bump_user_rights", bump)


def _reads(directus) -> int:
    return directus.project.get_project_settings.await_count


async def _in_own_request(work):
    # Each AI task runs in its own context; a memo never reaches another request.
    return await asyncio.create_task(work())


@pytest.mark.asyncio
async def test_one_turn_reads_the_focus_rows_once_before_the_model():
    directus = personal_directus({"value": project_settings()})
    service = ProjectWriteAuthorizationService(directus, MemoryCache())
    await activate(service)
    directus.project.get_project_settings.reset_mock()

    async def turn():
        open_pre_model_focus_reads()
        for _ in range(5):
            assert await service.get_active_focus(user_id="user-1", chat_id="chat-a")
        return _reads(directus)

    assert await _in_own_request(turn) == 1


@pytest.mark.asyncio
async def test_a_replaced_or_removed_binding_is_seen_at_once():
    directus = personal_directus({"value": project_settings()})
    cache = MemoryCache()
    service = ProjectWriteAuthorizationService(directus, cache)
    binding = await activate(service)
    directus.project.get_project_settings.reset_mock()

    async def turn():
        open_pre_model_focus_reads()
        assert await service.get_active_focus(user_id="user-1", chat_id="chat-a")
        await cache.set(service._focus_key("user-1", "chat-a"), {**binding, "activation_id": "new-activation"})
        # A new binding is a new key: its rows are read and authorized again.
        assert await service.get_active_focus(user_id="user-1", chat_id="chat-a")
        reads_after_replace = _reads(directus)
        await cache.delete(service._focus_key("user-1", "chat-a"))
        removed = await service.get_active_focus(user_id="user-1", chat_id="chat-a")
        return reads_after_replace, removed

    reads_after_replace, removed = await _in_own_request(turn)
    assert reads_after_replace == 2
    assert removed is None


@pytest.mark.asyncio
async def test_after_the_scope_closes_every_check_reads_directus_again():
    settings_ref = {"value": project_settings()}
    directus = personal_directus(settings_ref)
    service = ProjectWriteAuthorizationService(directus, MemoryCache())
    await activate(service)
    directus.project.get_project_settings.reset_mock()

    async def turn():
        open_pre_model_focus_reads()
        assert await service.get_active_focus(user_id="user-1", chat_id="chat-a")
        close_pre_model_focus_reads()
        # The model loop may write: a changed instruction revision ends the focus now.
        settings_ref["value"] = project_settings(encrypted_settings="cipher-new-instructions")
        return await service.get_active_focus(user_id="user-1", chat_id="chat-a")

    assert await _in_own_request(turn) is None
    assert _reads(directus) == 2


@pytest.mark.asyncio
async def test_the_next_request_never_sees_an_earlier_requests_rows():
    directus = personal_directus({"value": project_settings()})
    service = ProjectWriteAuthorizationService(directus, MemoryCache())
    await activate(service)
    directus.project.get_project_settings.reset_mock()

    async def turn():
        open_pre_model_focus_reads()
        assert await service.get_active_focus(user_id="user-1", chat_id="chat-a")

    await _in_own_request(turn)
    await _in_own_request(turn)
    assert _reads(directus) == 2


@pytest.mark.asyncio
async def test_without_a_scope_checks_behave_as_before():
    directus = personal_directus({"value": project_settings()})
    service = ProjectWriteAuthorizationService(directus, MemoryCache())
    await activate(service)
    directus.project.get_project_settings.reset_mock()

    async def check():
        assert await service.get_active_focus(user_id="user-1", chat_id="chat-a")
        assert await service.get_active_focus(user_id="user-1", chat_id="chat-a")

    await _in_own_request(check)
    assert _reads(directus) == 2


@pytest.mark.asyncio
async def test_checks_started_together_share_one_read():
    directus = personal_directus({"value": project_settings()})
    service = ProjectWriteAuthorizationService(directus, MemoryCache())
    await activate(service)
    directus.project.get_project_settings.reset_mock()

    async def turn():
        open_pre_model_focus_reads()
        found = await asyncio.gather(*(
            service.get_active_focus(user_id="user-1", chat_id="chat-a") for _ in range(4)
        ))
        assert all(found)
        return _reads(directus)

    assert await _in_own_request(turn) == 1


@pytest.mark.asyncio
async def test_a_refused_shared_read_is_not_reused():
    directus = personal_directus({"value": project_settings()})
    service = ProjectWriteAuthorizationService(directus, MemoryCache())
    await activate(service)
    directus.project.get_project_settings.reset_mock()
    directus.project.get_project_settings.side_effect = RuntimeError("settings unavailable")

    async def turn():
        open_pre_model_focus_reads()
        return await asyncio.gather(*(
            service.get_active_focus(user_id="user-1", chat_id="chat-a") for _ in range(3)
        ), return_exceptions=True)

    results = await _in_own_request(turn)
    # Nothing is shared from a failed read: every check fails on its own read.
    assert all(isinstance(result, RuntimeError) for result in results)
    assert _reads(directus) == 3


@pytest.mark.asyncio
async def test_closing_the_scope_releases_waiting_checks():
    async def turn():
        memo = open_pre_model_focus_reads()
        assert memo.join_read("key") is None
        waiting = memo.join_read("key")
        assert waiting is not None and not waiting.done()
        close_pre_model_focus_reads()
        return waiting

    waiting = await _in_own_request(turn)
    assert waiting.done() and waiting.result() is False
