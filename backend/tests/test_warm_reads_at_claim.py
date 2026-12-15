"""A warm Project edit starts its sandbox attach and staged file read right after the claim."""
# contract-test-file: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline

import asyncio
from types import SimpleNamespace

import pytest

from backend.apps.ai.processing import project_edit_prefetch
from backend.apps.ai.tasks import ask_skill_task


class _Request(SimpleNamespace):
    def model_dump(self, include=None):
        return {"warm": self.warm}


def _request(warm: bool) -> _Request:
    return _Request(warm=warm, user_id="user-1", chat_id="chat-1", message_id="message-1",
                    active_project_focus={"project_id": "project-1"},
                    _project_warm_attach=None, _project_warm_read=None)


def _wire(monkeypatch, calls):
    async def attach(**kwargs):
        calls.append("attach")
        return "attached"

    async def staged(request, focus, path, attach_task, sandbox):
        calls.append(f"read:{path}")
        return await attach_task

    class Sandbox:
        def __init__(self, *_args, **_kwargs):
            self.prepare_warm_attach = attach

    monkeypatch.setattr("backend.core.api.app.services.project_sandbox_service.ProjectSandboxService", Sandbox)
    monkeypatch.setattr(project_edit_prefetch, "warm_project_edit_path", lambda fields: "a.md" if fields["warm"] else None)
    monkeypatch.setattr(project_edit_prefetch, "closed_warm_target_path", lambda request, focus: "a.md")
    monkeypatch.setattr(project_edit_prefetch, "prepare_warm_named_read", staged)


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_a_warm_edit_starts_its_attach_and_staged_read_once_at_the_claim(monkeypatch):
    calls: list[str] = []
    _wire(monkeypatch, calls)
    owned: list = []
    token = ask_skill_task._owned_metadata_tasks.set(owned)
    try:
        request = _request(warm=True)
        ask_skill_task._start_warm_project_reads(request, object(), object(), object())
        ask_skill_task._start_warm_project_reads(request, object(), object(), object())
        assert await request._project_warm_read == "attached"
        assert calls == ["attach", "read:a.md"]
        assert owned == [request._project_warm_attach, request._project_warm_read]
    finally:
        ask_skill_task._owned_metadata_tasks.reset(token)


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_other_turns_and_unowned_contexts_start_nothing(monkeypatch):
    calls: list[str] = []
    _wire(monkeypatch, calls)
    ask_skill_task._start_warm_project_reads(_request(warm=True), object(), object(), object())
    token = ask_skill_task._owned_metadata_tasks.set([])
    try:
        request = _request(warm=False)
        ask_skill_task._start_warm_project_reads(request, object(), object(), object())
        await asyncio.sleep(0)
        assert request._project_warm_attach is None and calls == []
    finally:
        ask_skill_task._owned_metadata_tasks.reset(token)
