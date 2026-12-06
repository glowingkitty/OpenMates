"""Files the assistant writes in a cloud Project chat are normal code embeds that are the Project files.

Marco, 22 Nov (receipt ba57243847b51eee): one flow, the same as code in a normal
chat; no separate "File changed" entries. Plan: project-files-as-chat-code-embeds.
"""

from __future__ import annotations

from types import SimpleNamespace
from typing import Any

import pytest

from backend.apps.ai.processing import project_code_fence_commit as fence
from backend.apps.ai.processing.project_file_tools import build_project_file_tools, build_project_focus_prompt

FILE_ID = "6f1c2a7e-1b2c-5d3e-8f40-123456789abc"


def _request(**extra: Any) -> SimpleNamespace:
    return SimpleNamespace(active_project_focus={"project_id": "p-1", "team_id": None}, user_id="u-1",
                           project_code_fences=True, project_fence_files=None, **extra)


class _Sandbox:
    """Records sandbox operations and answers them like the Project sandbox /v1/op."""

    def __init__(self, answers: dict[str, list[dict[str, Any]]]) -> None:
        self.answers = answers
        self.calls: list[tuple[str, dict[str, Any]]] = []
        self.secrets: list[Any] = []

    async def __call__(self, request_data, focus, operation, arguments, **kwargs):
        self.calls.append((operation, arguments))
        self.secrets.append(kwargs.get("secrets_manager"))
        return self.answers[operation].pop(0)


KW = dict(cache_service=None, directus_service=None, log_prefix="")


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sandbox.write-back
@pytest.mark.asyncio
async def test_a_closed_fence_is_created_as_the_project_file(monkeypatch) -> None:
    sandbox = _Sandbox({"create_file": [{"embed_id": FILE_ID, "revision": 1, "created": True},
                                        {"embed_id": FILE_ID, "revision": 1, "created": True}]})
    monkeypatch.setattr(fence, "_sandbox_op", sandbox)
    request = _request()
    committed = await fence.commit_code_fence(request, path="web-app/src/App.tsx", content="export {}\n", **KW)
    assert committed == {"embed_id": FILE_ID, "path": "web-app/src/App.tsx", "created": True}
    assert sandbox.calls == [("create_file", {"path": "web-app/src/App.tsx", "expected_base": None,
                                              "content": "export {}\n"})]
    # Saving does not decide what the reply shows: the chat code embed stays (the sandbox has no chat key).
    assert request.project_fence_files is None
    # Recipe proof 22 Nov: without the secrets manager the first file of a turn could not start the sandbox.
    vault = object()
    await fence.commit_code_fence(_request(), path="web-app/b.ts", content="x", secrets_manager=vault, **KW)
    assert sandbox.secrets[-1] is vault


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sandbox.write-back
@pytest.mark.asyncio
async def test_a_fence_for_an_existing_file_becomes_a_revision_of_it(monkeypatch) -> None:
    sandbox = _Sandbox({
        "create_file": [{"status": "error", "code": "file_exists", "reason": "exists"}],
        "read_text": [{"path": "web-app/a.ts", "embed_id": FILE_ID, "content": "a\nb\n", "expected_base": "base-1"}],
        "update_file": [{"embed_id": FILE_ID, "revision": 2}],
    })
    monkeypatch.setattr(fence, "_sandbox_op", sandbox)
    committed = await fence.commit_code_fence(_request(), path="web-app/a.ts", content="a\nc\n", **KW)
    assert committed == {"embed_id": FILE_ID, "path": "web-app/a.ts", "created": False}
    operation, arguments = sandbox.calls[-1]
    assert operation == "update_file" and arguments["expected_base"] == "base-1"
    assert "-b\n" in arguments["patch"] and "+c\n" in arguments["patch"]


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
@pytest.mark.asyncio
async def test_a_refused_commit_leaves_the_fence_a_chat_embed(monkeypatch) -> None:
    sandbox = _Sandbox({"create_file": [{"status": "error", "code": "path_not_allowed", "reason": "no"}]})
    monkeypatch.setattr(fence, "_sandbox_op", sandbox)
    request = _request()
    assert await fence.commit_code_fence(request, path="web-app/a.ts", content="x", **KW) is None
    assert request.project_fence_files is None
    # Without code-fence mode (no cloud Project focus or no sandbox consent) nothing is sent to a sandbox.
    assert await fence.commit_code_fence(SimpleNamespace(active_project_focus=None), path="a/b", content="x", **KW) is None
    off = _request()
    off.project_code_fences = False
    assert await fence.commit_code_fence(off, path="a/b", content="x", **KW) is None
    assert len(sandbox.calls) == 1
    assert fence.hosted_project_focus(SimpleNamespace(active_project_focus={"project_id": "p", "source_id": "m"})) is None


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sandbox.write-back
@pytest.mark.asyncio
async def test_a_diff_fence_updates_the_project_file_against_its_revision(monkeypatch) -> None:
    sandbox = _Sandbox({
        "read_text": [{"path": "web-app/a.ts", "embed_id": FILE_ID, "content": "a\n", "expected_base": "base-7"}],
        "update_file": [{"embed_id": FILE_ID, "revision": 8}],
    })
    monkeypatch.setattr(fence, "_sandbox_op", sandbox)
    patch = "--- a/web-app/a.ts\n+++ b/web-app/a.ts\n@@ -1 +1 @@\n-a\n+b\n"
    applied = await fence.apply_project_diff_fence(_request(), path="web-app/a.ts", patch=patch, **KW)
    assert applied and applied["embed_id"] == FILE_ID
    assert sandbox.calls[-1] == ("update_file", {"path": "web-app/a.ts", "expected_base": "base-7", "patch": patch})


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_inline_links_point_at_the_chat_code_embed_of_the_file() -> None:
    request = _request()
    fence.remember_shown_file(request, "web-app/src/App.tsx", FILE_ID)
    fence.remember_shown_file(request, "web-app/none.ts", None)
    assert request.project_fence_files == {"web-app/src/App.tsx": FILE_ID}
    text = "See [App.tsx](embed:web-app/src/App.tsx#L3) and [x](embed:web-app/other.ts)."
    linked = fence.link_project_file_references(text, {"web-app/src/App.tsx": FILE_ID})
    assert linked == f"See [App.tsx](embed:{FILE_ID}#L3) and [x](embed:web-app/other.ts)."
    assert fence.project_file_path("web-app/src/App.tsx") == "web-app/src/App.tsx"
    assert fence.project_file_path("App.tsx") == "App.tsx"
    for bad in ("/etc/passwd", "web-app/../x", "a\\b", None):
        assert fence.project_file_path(bad) is None


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_cloud_project_chats_write_files_as_code_blocks() -> None:
    names = {tool["function"]["name"] for tool in build_project_file_tools(code_fences=True)}
    assert "project_create_file" not in names and "project_update_file" not in names
    assert {tool["function"]["name"] for tool in build_project_file_tools()} >= {"project_create_file",
                                                                                 "project_update_file"}
    prompt = build_project_focus_prompt({"instruction": "Work in this Project."}, [], code_fences=True)
    assert "```tsx:web-app/src/App.tsx" in prompt
    assert "```diff:" in prompt
    # Recipe proof 22 Nov: the model ran the test before writing it, then wrote it in the final answer.
    assert "before you call code-run" in prompt and "final answer is never run" in prompt
    assert "[App.tsx](embed:web-app/src/App.tsx)" in prompt
    assert "never emit an application_preview block" in prompt


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sandbox.write-back
def test_whole_file_patch_marks_missing_final_newlines() -> None:
    # Files created from fence bodies have no final newline; the rewrite patch must not fuse rows (TASK-955).
    from backend.apps.ai.processing.project_code_fence_commit import whole_file_patch

    patch = whole_file_patch("web-app/src/types.ts", "a\nb", "a\nc")

    assert patch.endswith("-b\n\\ No newline at end of file\n+c\n\\ No newline at end of file\n")
    assert all(row for row in patch.split("\n")[:-1])


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sources.chat-worktrees
@pytest.mark.asyncio
async def test_machine_fences_use_the_authorized_job_and_exact_returned_base(monkeypatch) -> None:
    from backend.apps.ai.processing import project_remote_fence

    request = _request()
    request.active_project_focus.update(focus_id_hash="focus", activation_id="activation")
    request.project_fence_source_id = "machine"
    destination = []
    base = "a" * 64

    async def remote(_request, focus, operation, arguments, **_kwargs):
        destination.append((focus["source_id"], operation, arguments))
        return {"status": "completed", "expected_base": base if operation == "read_text" else None}

    monkeypatch.setattr(project_remote_fence, "run_remote_fence_operation", remote)
    created = await fence.commit_code_fence(request, path="app/index.html", content="<h1>New</h1>", **KW)
    assert created == {"embed_id": None, "path": "app/index.html", "source_id": "machine", "created": True}
    patch = "--- a/app/index.html\n+++ b/app/index.html\n@@ -1 +1 @@\n-<h1>New</h1>\n+<h1>Changed</h1>\n"
    edited = await fence.apply_project_diff_fence(request, path="app/index.html", patch=patch, **KW)
    assert edited == {"embed_id": None, "path": "app/index.html", "source_id": "machine", "created": False}
    assert [operation for _, operation, _ in destination] == ["create_file", "read_text", "update_file"]
    assert {source for source, _, _ in destination} == {"machine"}
    assert destination[-1][2] == {"path": "app/index.html", "expected_base": base, "patch": patch}


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sources.chat-worktrees
def test_machine_fence_prompt_keeps_commit_and_explicit_apply() -> None:
    prompt = build_project_focus_prompt(
        {"instruction": "Keep human changes."},
        [{"source_id": "machine", "source_type": "local_git_repository",
          "capabilities": ["read", "write_request"], "status": "connected"}],
        code_fences=True,
    )
    assert "authorized machine worktree" in prompt
    assert "project_commit" in prompt and "project_apply" in prompt
    assert "user's existing approval" in prompt
    assert "target e2b" not in prompt


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sources.chat-worktrees
def test_a_machine_folder_without_git_is_edited_directly_without_a_commit() -> None:
    prompt = build_project_focus_prompt(
        {"instruction": "Keep human changes."},
        [{"source_id": "machine", "source_type": "local_folder",
          "capabilities": ["read", "write_request"], "status": "connected"}],
        code_fences=True,
    )
    assert "authorized machine folder" in prompt and "worktree" not in prompt
    assert "never call project_commit or project_apply" in prompt
    assert "use project_commit" not in prompt
    assert "target e2b" not in prompt


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sources.chat-worktrees
def test_a_machine_project_chat_is_told_to_run_its_tests_with_chat_approval() -> None:
    # Look proof 5 Dec: told only about "an exact enabled read-only preset", the model said it had no
    # preset and never ran the tests it wrote, though code-run was offered for the machine.
    prompt = build_project_focus_prompt(
        {"instruction": "Keep human changes."},
        [{"source_id": "machine", "source_type": "local_folder",
          "capabilities": ["read", "write_request", "run_command"], "status": "connected"}],
        code_fences=True,
    )
    assert "target remote_source" in prompt and "npm test" in prompt
    assert "approves each command in the chat" in prompt
    assert "never assume approval" in prompt
    assert "read-only preset" not in prompt


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sources.chat-worktrees
@pytest.mark.asyncio
async def test_remote_fence_refuses_a_replaced_activation_before_dispatch(monkeypatch) -> None:
    from unittest.mock import AsyncMock

    from backend.apps.ai.processing import project_remote_fence

    request = _request(chat_id="chat", message_id="turn")
    focus = {
        "project_id": "p-1", "team_id": None, "focus_id_hash": "focus",
        "activation_id": "old-activation", "source_id": "machine",
    }
    active = AsyncMock(return_value={**focus, "activation_id": "new-activation"})
    load_source = AsyncMock()
    monkeypatch.setattr(project_remote_fence.ProjectWriteAuthorizationService, "get_active_focus", active)

    result = await project_remote_fence.run_remote_fence_operation(
        request, focus, "create_file", {"path": "app/index.html", "content": "<h1>New</h1>"},
        cache_service=None, directus_service=SimpleNamespace(project=SimpleNamespace(get_source=load_source)),
    )
    assert result == {"status": "rejected", "code": "project_focus_changed"}
    load_source.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.sources.chat-worktrees
@pytest.mark.asyncio
async def test_machine_fence_pending_approval_keeps_existing_machine_receipt(monkeypatch) -> None:
    from unittest.mock import AsyncMock

    from backend.apps.ai.processing import project_remote_fence

    request = _request(chat_id="chat", message_id="turn")
    focus = {
        "project_id": "p-1", "team_id": None, "focus_id_hash": "focus",
        "activation_id": "activation", "source_id": "machine",
    }
    active = AsyncMock(return_value={**focus, "focus_id": "base-focus"})
    load_source = AsyncMock(return_value={"status": "ready", "capabilities": ["write_request", "read"]})
    create = AsyncMock()
    read = AsyncMock(return_value={"state": "AWAITING_APPROVAL", "content": "machine text stays private"})
    monkeypatch.setattr(project_remote_fence.ProjectWriteAuthorizationService, "get_active_focus", active)
    monkeypatch.setattr(
        project_remote_fence, "ProjectFileOperationService",
        lambda _: SimpleNamespace(create_operation=create, get_job=read),
    )

    result = await project_remote_fence.run_remote_fence_operation(
        request, focus, "create_file", {"path": "app/index.html", "content": "<h1>New</h1>", "expected_base": None},
        cache_service=None, directus_service=SimpleNamespace(project=SimpleNamespace(get_source=load_source)),
    )
    assert result == {"status": "pending", "code": "approval_required"}
    kwargs = create.await_args.kwargs
    assert kwargs["continuation_task_id"] == f"project-fence:{kwargs['operation_id']}"
    assert kwargs["project_focus"]["source_id"] == "machine"
    assert kwargs["project_focus"]["activation_id"] == "activation"
    assert kwargs["chat_id"] == "chat" and kwargs["message_id"] == "turn"


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
def test_final_link_names_the_exact_project_and_keeps_pending_honest() -> None:
    request = _request(project_fence_pending={"app/index.html": "approval_required"})
    request.active_project_focus["project_id"] = FILE_ID
    result = fence.append_project_fence_summary("The code change is ready.", request)
    assert "approve the file change on the machine" in result
    assert result.endswith(f"[Open Project](/#project-id={FILE_ID})")
    assert fence.append_project_fence_summary(result, request) == result
    request.active_project_focus["project_id"] = "arbitrary/link"
    assert fence.append_project_fence_summary("The code change is ready.", request) == "The code change is ready."


# contract-test: supporting surface=rest_api assertions=projects.agentic.folder-card
def test_project_file_reference_marks_new_and_changed_files() -> None:
    import json

    base = json.dumps({"type": "code", "embed_id": "e-1"})
    new = json.loads(fence.project_file_reference(base, "web-app/src/App.tsx", "tsx", created=True))
    assert new == {"type": "code", "embed_id": "e-1", "project_path": "web-app/src/App.tsx", "project_change": "new"}
    assert json.loads(fence.project_file_reference(base, "a.md", "diff"))["project_change"] == "changed"
    assert json.loads(fence.project_file_reference(base, "a.md", "md", created=False))["project_change"] == "changed"


# contract-test: supporting surface=rest_api assertions=projects.agentic.folder-card
def test_a_streamed_new_marker_becomes_changed_when_the_file_existed() -> None:
    import json

    chunks = ["intro", "```json\n" + fence.project_file_reference(json.dumps({"type": "code", "embed_id": "e-1"}), "a.py", "python") + "\n```\n\n"]
    assert json.loads(chunks[1].split("\n")[1])["project_change"] == "new"
    assert fence.mark_streamed_project_change(chunks, "e-1", "a.py", "python") is True
    assert json.loads(chunks[1].split("\n")[1])["project_change"] == "changed"


class _DictCache:
    def __init__(self) -> None:
        self.values: dict[str, Any] = {}

    async def set(self, key: str, value: Any, ttl: int | None = None) -> bool:
        self.values[key] = value
        return True

    async def get(self, key: str) -> Any:
        return self.values.get(key)


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
@pytest.mark.asyncio
async def test_the_step_that_ends_a_machine_turn_still_links_the_project() -> None:
    """A machine turn writes in one continuation and ends in a later one; the end keeps the link."""
    cache = _DictCache()
    writer = _request(chat_id="chat", message_id="turn")
    writer.active_project_focus["project_id"] = FILE_ID
    await fence._mark_written(writer, cache)
    last_step = _request(chat_id="chat", message_id="turn", project_fence_written=False)
    last_step.active_project_focus["project_id"] = FILE_ID
    await fence.load_turn_project_write(last_step, cache)
    assert fence.append_project_fence_summary("Done.", last_step).endswith(f"[Open Project](/#project-id={FILE_ID})")
    other_turn = _request(chat_id="chat", message_id="next", project_fence_written=False)
    await fence.load_turn_project_write(other_turn, cache)
    assert other_turn.project_fence_written is False


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds
@pytest.mark.asyncio
async def test_a_streamed_diff_of_a_prefetched_read_applies_only_to_that_revision(monkeypatch) -> None:
    sandbox = _Sandbox({"update_file": [{"embed_id": FILE_ID, "revision": 4}]})
    monkeypatch.setattr(fence, "_sandbox_op", sandbox)
    patch = "--- a/index.html\n+++ b/index.html\n@@ -1 +1 @@\n-<h1>A</h1>\n+<h1>B</h1>\n"
    request = _request(project_fence_bases={"index.html": "read-base"})
    applied = await fence.apply_project_diff_fence(request, path="index.html", patch=patch, **KW)
    assert applied and applied["embed_id"] == FILE_ID
    # No fresh read: the write is bound to the base the model saw, so a changed file is refused.
    assert [operation for operation, _ in sandbox.calls] == ["update_file"]
    assert sandbox.calls[0][1]["expected_base"] == "read-base"
    conflict = _Sandbox({"update_file": [{"status": "rejected", "code": "stale_base"}]})
    monkeypatch.setattr(fence, "_sandbox_op", conflict)
    assert await fence.apply_project_diff_fence(request, path="index.html", patch=patch, **KW) is None


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_shown_code_cards_finish_their_stored_content_and_keep_streaming_on_error() -> None:
    import asyncio

    from backend.apps.ai.tasks.stream_consumer import _settle_code_finalizations

    done = []

    async def finalize(name: str, fail: bool = False) -> None:
        await asyncio.sleep(0)
        if fail:
            raise RuntimeError("store unavailable")
        done.append(name)

    pending = [asyncio.ensure_future(finalize("a")), asyncio.ensure_future(finalize("b", fail=True))]
    await _settle_code_finalizations(pending, "")
    assert done == ["a"] and pending == []


# contract-test: supporting surface=rest_api assertions=projects.agentic.files-as-code-embeds,projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_a_committed_project_diff_shows_its_card_before_its_content_is_stored(monkeypatch) -> None:
    import asyncio

    from backend.apps.ai.tasks import stream_consumer
    from backend.apps.ai.tasks.stream_consumer import (
        _apply_diff_block_to_existing_embed, _settle_code_finalizations,
    )

    events: list[str] = []
    stored = asyncio.Event()
    committed: list[Any] = [{"embed_id": "file-1", "created": False}, None]

    async def apply(request_data, *, path, patch, **kwargs):
        events.append(f"write:{path}")
        return committed.pop(0)

    class _Embeds:
        async def create_code_embed_placeholder(self, **kwargs):
            events.append("card")
            return {"embed_id": "card-1", "embed_reference": '{"type": "code", "embed_id": "card-1"}'}

        async def update_code_embed_content(self, **kwargs):
            await stored.wait()
            events.append(f"stored:{kwargs['status']}")

    monkeypatch.setattr(stream_consumer, "apply_project_diff_fence", apply)
    request = _request(chat_id="c-1", message_id="m-1", user_id_hash="h-1")
    pending: list[asyncio.Task] = []
    args = dict(diff_content="@@ -1 +1 @@\n-a\n+b\n", diff_embed_ref="index.html", request_data=request,
                cache_service=None, directus_service=None, encryption_service=None, embed_service=_Embeds(),
                user_vault_key_id="vault-1", log_prefix="", pending_finalizations=pending)

    shown = await _apply_diff_block_to_existing_embed(**args)
    # The card is created only after the write passed every check, and its
    # chunk is returned while its finished content is still being stored.
    assert events == ["write:index.html", "card"] and "card-1" in shown and len(pending) == 1
    stored.set()
    await _settle_code_finalizations(pending, "")
    assert events[-1] == "stored:finished" and pending == []

    # A refused write never creates a card or queues anything.
    events.clear()
    refused = await _apply_diff_block_to_existing_embed(**args)
    assert events == ["write:index.html"] and "card-1" not in refused and pending == []


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline,chat-request-safety.block-clear-facilitation
@pytest.mark.asyncio
async def test_a_project_write_waits_for_the_turns_verdict_and_a_refusal_never_dispatches(monkeypatch) -> None:
    import asyncio

    from backend.apps.ai.processing import project_sandbox_executor, warm_edit_safety

    dispatched: list[str] = []

    async def run(**kwargs):
        dispatched.append(kwargs["operation"])
        return {"embed_id": FILE_ID, "revision": 2}

    monkeypatch.setattr(project_sandbox_executor, "run_project_tool_in_sandbox", run)
    request = _request(chat_id="c-1", message_id="m-1")
    verdict = asyncio.get_running_loop().create_future()
    warm_edit_safety.open_write_gate(request, verdict, warm_edit_safety.OptimisticVerdict(),
                                     lambda v: v.blocked_text is None)
    focus = {"project_id": "p-1", "team_id": None}
    read = await fence._sandbox_op(request, focus, "read_text", {"path": "a.ts"}, **KW)
    write = asyncio.ensure_future(fence._sandbox_op(request, focus, "update_file", {"path": "a.ts"}, **KW))
    await asyncio.sleep(0)
    # Reads run before the verdict; the write waits for it.
    assert read is not None and dispatched == ["read_text"] and not write.done()
    verdict.set_result(warm_edit_safety.WarmSafetyVerdict(blocked_text="I can't help with that request."))
    assert await write is None and dispatched == ["read_text"]
    warm_edit_safety.close_write_gate(request)


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline,chat-request-safety.block-clear-facilitation
@pytest.mark.asyncio
async def test_a_withdrawn_edit_empties_only_the_cards_it_created(monkeypatch) -> None:
    from backend.apps.ai.tasks import stream_consumer
    from backend.core.api.app.services import embed_service as embed_module

    records = {"new-card": {"message_id": "m-1"}, "old-card": {"message_id": "m-0"}}
    cleared: list[tuple[str, str, str]] = []

    class _Embeds:
        def __init__(self, *args: Any) -> None:
            pass

        async def _get_embed_record(self, embed_id: str, log_prefix: str = ""):
            return records.get(embed_id)

        async def update_code_embed_content(self, *, embed_id: str, code_content: str, status: str, **kwargs):
            cleared.append((embed_id, code_content, status))
            return True

    monkeypatch.setattr(embed_module, "EmbedService", _Embeds)
    shown = ('```json\n{"type": "code", "embed_id": "new-card"}\n```\n'
             '```json\n{"type": "code", "embed_id": "old-card"}\n```\n')
    request = SimpleNamespace(chat_id="c-1", message_id="m-1", user_id="u-1", user_id_hash="h")
    await stream_consumer._clear_withdrawn_cards(
        shown, None, request_data=request, cache_service=None, directus_service=object(),
        encryption_service=object(), user_vault_key_id="vk", log_prefix="",
    )
    # The card this turn created loses its content; an earlier card the answer reused keeps it.
    assert cleared == [("new-card", "", "error")]
