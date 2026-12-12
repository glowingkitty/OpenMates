"""A named edit seeds one transient, authorized Project read before inference."""

import asyncio
import json
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.apps.ai.processing.project_file_tools import build_project_file_tools
from backend.core.api.app.services.project_sandbox_service import PreparedProjectSandboxAttach
from backend.apps.ai.processing.project_edit_prefetch import (
    NamedProjectRead, ProjectModelTiming, _edit_prompt, confirmed_named_edit_path, exact_literal_edit, named_edit_path, prefetch_named_edit,
    replacement_patch, with_exact_replacement,
)


@pytest.mark.parametrize(("status", "writeback", "expected"), [
    ("completed", {"committed": ["index.html"]}, "index.html"),
    ("completed", {"merged": ["index.html"]}, None),
    ("completed", {"merged": ["index.html"], "committed_merges": ["index.html"]}, "index.html"),
    ("partial", {"merged": ["index.html"], "committed_merges": ["index.html"]}, None),
    ("completed", {"committed": ["other.html"]}, None),
    ("partial", {"committed": ["index.html"]}, None),
    ("rejected", {}, None),
])
# contract-test: supporting surface=rest_api assertions=projects.files.exact-patch,projects.files.hosted-ciphertext-commit
def test_closed_model_edit_acknowledges_only_a_durable_commit(status, writeback, expected):
    focus = {
        "project_id": "project", "activation_id": "active",
        "instruction": "Help with work in Kitchen renovation. Follow the user's instructions and the Project's connected source guidance.",
    }
    data = {
        "user_id": "owner", "recovery_task_id": "task", "recovery_preflight_id": "turn",
        "chat_has_title": True, "active_project_focus": None,
        "client_capabilities": ["project_file_jobs"],
        "current_user_content": 'Change the heading in index.html to "meal plan".',
        "preprocessing_resume_ref": "server-snapshot-ref",
    }
    request = SimpleNamespace(
        current_user_content=data["current_user_content"],
        model_dump=lambda *, include: {key: value for key, value in data.items() if key in include},
    )
    result = {"status": status, "path": "index.html", "write_back": writeback}
    assert confirmed_named_edit_path(request, focus, result) == expected
    for continuation in ("is_async_skill_continuation", "is_focus_mode_continuation",
                         "is_app_settings_memories_continuation", "is_connected_account_permission_continuation",
                         "is_sub_chat_continuation"):
        data[continuation] = True
        assert confirmed_named_edit_path(request, focus, result) is None
        del data[continuation]
    request.project_focus_documents = [{"document": "Follow a custom review procedure."}]
    assert confirmed_named_edit_path(request, focus, result) is None


@pytest.mark.parametrize(("mention", "recognized"), [
    ("@project:11111111-1111-4111-8111-111111111111:read_write", True),
    ("@project:11111111-1111-4111-8111-111111111111:read", False),
    ("@project:22222222-2222-4222-8222-222222222222:read_write", False),
])
# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
def test_exact_edit_accepts_only_the_verified_writable_root_project_mention(mention, recognized):
    edit = 'Read index.html and change its existing h1 from "Old" to "New".'
    request = SimpleNamespace(current_user_content=f"@ai-model:gemini-3.8-flash {mention} {edit}")
    focus = {"project_id": "11111111-1111-4111-8111-111111111111"}
    read = NamedProjectRead("index.html", "a" * 64, "<h1>Old</h1>")
    actual = exact_literal_edit(_edit_prompt(request, focus), read)
    if recognized:
        assert actual and actual.text == "<h1>New</h1>"
    else:
        assert actual is None


@pytest.mark.parametrize(("prompt", "path"), [
    ('Read web-app/index.html and change its existing h1 from "Old" to "New".', "web-app/index.html"),
    ('In `src/app.ts`, replace "Old" with "New".', "src/app.ts"),
    ('@Gemini-3.8-Flash Edit README.md so the name is current.', "README.md"),
    ("Read src/main.ts and docs/guide.md before changing the heading.", None),
    ("Do not read src/main.ts. Change the heading in src/main.ts.", None),
    ("Read /etc/example.conf and edit the heading.", None),
    ("Read ../settings.txt and edit the heading.", None),
    ("Read README.md and summarize the content.", None),
])
# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
def test_named_edit_requires_one_relative_path(prompt, path):
    assert named_edit_path(prompt) == path


@pytest.mark.parametrize(("path", "prompt", "content", "updated"), [
    ("README.md", 'In README.md, replace "first" with "second".', "first\nend", "second\nend"),
    ("README.md", 'In README.md, replace "first" with "second".', "first\nfirst", None),
    ("app/index.html", 'Read app/index.html and change its existing h1 from "Old" to "New".',
     '<main><h1 class="page-title">Old</h1><p>Old</p></main>', '<main><h1 class="page-title">New</h1><p>Old</p></main>'),
    ("app/index.html", 'Read app/index.html and change its existing h1 from "Old" to "New".',
     '<!-- <h1>Old</h1> --><script>const text = "<h1>Old</h1>";</script>', None),
    ("app/index.html", 'Read app/index.html and change its existing h1 from "Old" to "New".',
     '<h1>Old</h1><h1>Old</h1>', None),
    ("app/index.html", 'Read app/index.html and change its existing h1 from "Old" to "New". Then run checks.',
     '<h1>Old</h1>', None),
])
# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
def test_closed_literal_edits_require_an_exact_unique_match(path, prompt, content, updated):
    edit = exact_literal_edit(prompt, NamedProjectRead(path=path, expected_base="a" * 64, content=content))
    assert (edit.text if edit else None) == updated


# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
@pytest.mark.anyio
async def test_prefetch_attaches_complete_read_to_the_current_user_message():
    user_text = "Edit src/main.ts and replace the old label."
    old_history = [{"role": "user", "content": "Earlier request"}, {"role": "user", "content": user_text}]
    request = SimpleNamespace(current_user_content=user_text, message_id="turn")
    focus = {"project_id": "project"}
    executor = AsyncMock(return_value={
        "status": "completed", "path": "src/main.ts", "content": "const label = 'old';\n",
        "expected_base": "e" * 64, "truncated": False,
    })

    attached = await prefetch_named_edit(
        history=old_history, request_data=request, focus=focus, cache_service=None,
        directus_service=None, secrets_manager=None, log_prefix="Project test", executor=executor,
    )

    assert attached
    requested = executor.await_args.kwargs
    assert requested["operation"] == "read_text"
    assert requested["operation_arguments"] == {"path": "src/main.ts"}
    assert requested["dispatch_focus"] is focus
    assert old_history[0]["content"] == "Earlier request"
    user_message, payload = old_history[1]["content"].rsplit("\n", 1)
    assert old_history[1]["role"] == "user"
    assert user_message.startswith(user_text)
    assert json.loads(payload)["expected_base"] == "e" * 64


# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
@pytest.mark.anyio
async def test_prefetch_omits_incomplete_result():
    text = "Edit src/main.ts and replace the old label."
    history = [{"role": "user", "content": text}]
    result = await prefetch_named_edit(
        history=history, request_data=SimpleNamespace(current_user_content=text, message_id="turn"),
        focus={"project_id": "project"}, cache_service=None, directus_service=None, secrets_manager=None,
        log_prefix="Project test", executor=AsyncMock(return_value={
            "status": "completed", "path": "src/main.ts", "content": "partial", "truncated": True,
        }),
    )
    assert not result
    assert history == [{"role": "user", "content": text}]


@pytest.fixture(autouse=True)
def _forget_remembered_embed_ids():
    from backend.apps.ai.processing import project_edit_prefetch as prefetch

    prefetch._REMEMBERED_EMBED_IDS.clear()
    yield
    prefetch._REMEMBERED_EMBED_IDS.clear()


# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first,projects.focus.default-owned
@pytest.mark.anyio
@pytest.mark.parametrize("change", ["unchanged", "head", "activation", "broad_routing", "policy_dependency",
                                    "already_loaded", "planned_read", "live_source"])
async def test_provisional_warm_result_is_only_used_after_exact_scope_and_head_checks(monkeypatch, change):
    from backend.apps.ai.processing import project_edit_prefetch as prefetch
    from backend.core.api.app.routes import embeds_api

    focus = {
        "project_id": "project", "focus_id": "focus", "activation_id": "activation",
        "instruction_revision": "settings-revision", "team_id": None,
    }
    text = 'Change the heading in index.html to "Meal plan".'
    request = SimpleNamespace(
        user_id="owner", chat_id="chat", message_id="turn", chat_has_title=True,
        current_user_content=text, active_project_focus=focus,
        recovery_task_id="task", recovery_preflight_id="turn",
        client_capabilities=["project_file_jobs"],
        admission_context={"active_project_id": "project", "active_project_activation_id": "activation"},
        _client_context_routing_loaded=True, project_focus_candidates=[],
    )
    request.model_dump = lambda *, include: {key: value for key, value in vars(request).items() if key in include}
    live = AsyncMock(return_value=focus)
    monkeypatch.setattr(prefetch, "ProjectWriteAuthorizationService", lambda *_args: SimpleNamespace(get_active_focus=live))
    monkeypatch.setattr(prefetch, "sandbox_applies_to_project", AsyncMock(return_value=True))
    sources = [{"status": "connected"}] if change == "live_source" else []
    project_api = SimpleNamespace(list_sources=AsyncMock(return_value=sources),
                                  list_items=AsyncMock(return_value=[{"id": "link", "encrypted_metadata": "opaque"}]))
    head = {"embed": {"embed_id": "file", "version_number": 2, "encrypted_content": "ciphertext"}}
    load = AsyncMock(return_value=head)
    monkeypatch.setattr(embeds_api, "build_project_embed_head", load)
    plan = {"scoped": True, "embed_ids": ["file"], "search_policy_ids": []}
    if change == "policy_dependency":
        plan["search_policy_ids"] = ["permissions"]
    if change in {"already_loaded", "planned_read"}:
        plan["embed_ids"] = []
    response = {"result": {"path": "index.html", "content": "old", "embed_id": "file",
                          "expected_base": "e" * 64, "truncated": False, "revision": 2}}
    if change == "planned_read":
        # A current daemon returns the read with the plan: one VM round trip.
        plan["read"] = {**response, "revisions": []}
    sides = {"already_loaded": [plan, response], "planned_read": [plan]}
    call = AsyncMock(side_effect=sides.get(change, [plan, {"failed": []}, response]))
    service = SimpleNamespace(cache=object(), directus=SimpleNamespace(project=project_api),
                              warm_only_client=AsyncMock(return_value=SimpleNamespace(call=call)))
    monkeypatch.setattr(prefetch, "ProjectSandboxService", lambda *_args, **_kwargs: service)
    attach = asyncio.get_running_loop().create_future()
    attach.set_result(PreparedProjectSandboxAttach("record", "sandbox", "job", 1.0, 1.0, False))

    if change == "broad_routing":
        request.project_focus_candidates = [{"project_id": "candidate"}]
    staged = await prefetch.prepare_warm_named_read(request, focus, "index.html", attach, service)
    if change in {"broad_routing", "live_source"}:
        # A linked live source leaves the read to the normal job: the VM is never called.
        assert staged is None
        call.assert_not_awaited()
        return
    if change == "policy_dependency":
        assert staged is None
        assert [entry.args[0] for entry in call.await_args_list] == ["/v1/file-ids"]
        load.assert_not_awaited()
        return
    assert staged is not None
    expected_paths = {"already_loaded": ["/v1/file-ids", "/v1/op"], "planned_read": ["/v1/file-ids"]}.get(
        change, ["/v1/file-ids", "/v1/sync-in", "/v1/op"])
    assert [entry.args[0] for entry in call.await_args_list] == expected_paths
    if change == "head":
        load.return_value = {"embed": {**head["embed"], "version_number": 3}}
    elif change == "activation":
        live.return_value = {**focus, "activation_id": "different-activation"}
    request._project_warm_read = asyncio.get_running_loop().create_future()
    request._project_warm_read.set_result(staged)
    ordinary = AsyncMock(return_value={
        "status": "completed", "path": "index.html", "content": "fresh",
        "expected_base": "f" * 64, "truncated": False,
    })
    history = [{"role": "user", "content": text}]
    if change in {"unchanged", "head"}:
        # The re-check started during main setup decides exactly like the late one.
        prefetch.start_warm_read_check(
            request_data=request, focus=focus, cache_service=None, directus_service=None, secrets_manager=None,
        )
        assert request._project_warm_read_check is not None

    result = await prefetch_named_edit(
        history=history, request_data=request, focus=focus, cache_service=None, directus_service=None,
        secrets_manager=None, log_prefix="Project test", executor=ordinary,
    )
    assert result is not None
    assert request._project_warm_read is None
    if change in {"unchanged", "already_loaded", "planned_read"}:
        ordinary.assert_not_awaited()
        assert result.content == "old"
        arguments = {"path": result.path, "expected_base": result.expected_base}
        prepared = request._project_warm_update_attach
        # The update may reuse only this read's exact path and item rows.
        assert prefetch.take_named_update_attach(request, focus, arguments) == replace(
            staged.attach, loaded_path="index.html", loaded_manifest_stamp=staged.manifest_stamp,
        )
        assert prefetch.take_named_update_attach(request, focus, arguments) is None
        for rejected_focus, rejected_arguments in (
            ({**focus, "activation_id": "different"}, arguments),
            (focus, {**arguments, "path": "different.html"}),
            (focus, {**arguments, "expected_base": "b" * 64}),
            (focus, {**arguments, "source_id": "remote"}),
        ):
            request._project_warm_update_attach = prepared
            assert prefetch.take_named_update_attach(request, rejected_focus, rejected_arguments) is None
            assert request._project_warm_update_attach is None
    else:
        ordinary.assert_awaited_once()
        assert result.content == "fresh"
        assert getattr(request, "_project_warm_update_attach", None) is None


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs
@pytest.mark.parametrize(("content", "old"), [("aa", "missing"), ("aaa", "aa"), ("abc abc", "abc")])
def test_exact_replacement_rejects_missing_or_ambiguous_anchors(content, old):
    read = NamedProjectRead("file.txt", "a" * 64, content)
    with pytest.raises(ValueError, match="match once"):
        replacement_patch(read, {"path": read.path, "expected_base": read.expected_base,
                                 "old_text": old, "new_text": "new"})


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs
def test_exact_replacement_uses_current_hash_and_preserves_no_final_newline():
    read = NamedProjectRead("file.txt", "a" * 64, "keep first\nremove this")
    args = {"path": read.path, "expected_base": read.expected_base,
            "old_text": "remove this", "new_text": "replace this"}
    patch = replacement_patch(read, args)
    assert '+replace this\n\\ No newline at end of file\n' in patch
    with pytest.raises(ValueError, match="current base hash"):
        replacement_patch(read, {**args, "expected_base": "b" * 64})


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs
def test_prefetched_root_file_can_be_edited_when_fence_mode_omits_the_update_tool():
    original = build_project_file_tools(code_fences=True)
    declared = {tool["function"]["name"] for tool in original}
    assert "project_update_file" not in declared and "project_create_file" not in declared
    with_prefetch = with_exact_replacement(original)
    assert {tool["function"]["name"] for tool in with_prefetch} == declared | {"project_update_file"}
    update = next(tool["function"] for tool in with_prefetch if tool["function"]["name"] == "project_update_file")
    assert set(update["parameters"]["required"]) == {"path", "expected_base"}
    assert {"old_text", "new_text", "patch"} <= set(update["parameters"]["properties"])


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs
def test_replacement_tool_variant_keeps_the_diff_and_does_not_change_base_schema():
    tool = {"type": "function", "function": {"name": "project_update_file", "parameters": {
        "properties": {"path": {"type": "string"}, "expected_base": {"type": "string"},
                       "patch": {"type": "string"}},
        "required": ["path", "expected_base", "patch"],
    }}}
    [variant] = with_exact_replacement([tool])
    assert set(variant["function"]["parameters"]["properties"]) == {
        "path", "expected_base", "patch", "old_text", "new_text",
    }
    assert tool["function"]["parameters"]["required"] == ["path", "expected_base", "patch"]


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs
@pytest.mark.anyio
async def test_timing_separates_provider_wait_from_processing(monkeypatch):
    stamps = iter([0.0, 0.0, 0.1, 0.4, 0.6, 1.4, 1.5, 1.5])
    monkeypatch.setattr("backend.apps.ai.processing.project_edit_prefetch.time",
                        SimpleNamespace(monotonic=lambda: next(stamps)))

    async def stream():
        yield None
        yield "output"

    timing = ProjectModelTiming()
    assert [item async for item in timing.observe(stream(), lambda value: isinstance(value, str))] == [None, "output"]
    assert timing.first_output_seconds == pytest.approx(0.3)
    assert timing.waiting_seconds == pytest.approx(0.4)
    assert timing.finished_at == 1.5


# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
@pytest.mark.anyio
@pytest.mark.parametrize("remembered", ["file", "stale"])
async def test_remembered_embed_id_only_starts_the_head_load_early(monkeypatch, remembered):
    from backend.apps.ai.processing import project_edit_prefetch as prefetch
    from backend.core.api.app.routes import embeds_api

    focus = {"project_id": "project", "focus_id": "focus", "activation_id": "activation",
             "instruction_revision": "settings-revision", "team_id": None}
    text = 'Change the heading in index.html to "Meal plan".'
    request = SimpleNamespace(
        user_id="owner", chat_id="chat", message_id="turn", chat_has_title=True,
        current_user_content=text, active_project_focus=focus,
        recovery_task_id="task", recovery_preflight_id="turn", client_capabilities=["project_file_jobs"],
        admission_context={"active_project_id": "project", "active_project_activation_id": "activation"},
        _client_context_routing_loaded=True, project_focus_candidates=[],
    )
    request.model_dump = lambda *, include: {key: value for key, value in vars(request).items() if key in include}
    monkeypatch.setattr(prefetch, "ProjectWriteAuthorizationService",
                        lambda *_args: SimpleNamespace(get_active_focus=AsyncMock(return_value=focus)))
    monkeypatch.setattr(prefetch, "sandbox_applies_to_project", AsyncMock(return_value=True))
    project_api = SimpleNamespace(list_sources=AsyncMock(return_value=[]),
                                  list_items=AsyncMock(return_value=[{"id": "link"}]))
    loaded: list[str] = []

    async def load(*, embed_id, **_kwargs):
        loaded.append(embed_id)
        return {"embed": {"embed_id": embed_id, "version_number": 2, "encrypted_content": "ciphertext"}}

    monkeypatch.setattr(embeds_api, "build_project_embed_head", load)
    response = {"result": {"path": "index.html", "content": "old", "embed_id": "file",
                          "expected_base": "e" * 64, "truncated": False, "revision": 2}}
    call = AsyncMock(side_effect=[{"scoped": True, "embed_ids": [], "search_policy_ids": []}, response])
    service = SimpleNamespace(cache=object(), directus=SimpleNamespace(project=project_api),
                              warm_only_client=AsyncMock(return_value=SimpleNamespace(call=call)))
    attach = asyncio.get_running_loop().create_future()
    attach.set_result(object())
    key = prefetch._embed_memory_key(request, focus, "index.html")
    prefetch._remember_embed_id(key, remembered)

    staged = await prefetch.prepare_warm_named_read(request, focus, "index.html", attach, service)
    assert staged is not None and staged.head_ids == ("file",)
    # A stale id loads a head that is never used; the read's own id is loaded and checked.
    assert sorted(loaded) == (["file"] if remembered == "file" else ["file", "stale"])
    assert prefetch._REMEMBERED_EMBED_IDS[key] == "file"


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.anyio
@pytest.mark.parametrize("epoch_now", ["same", "bumped", "unknown"])
async def test_recheck_uses_unchanged_rights_epochs_for_the_scope_reads_only(monkeypatch, epoch_now):
    from backend.apps.ai.processing import project_edit_prefetch as prefetch
    from backend.core.api.app.routes import embeds_api

    focus = {"project_id": "project", "focus_id": "focus", "activation_id": "activation",
             "instruction_revision": "settings-revision", "team_id": None}
    text = 'Change the heading in index.html to "Meal plan".'
    request = SimpleNamespace(
        user_id="owner", chat_id="chat", message_id="turn", chat_has_title=True,
        current_user_content=text, active_project_focus=focus,
        recovery_task_id="task", recovery_preflight_id="turn", client_capabilities=["project_file_jobs"],
        admission_context={"active_project_id": "project", "active_project_activation_id": "activation"},
        _client_context_routing_loaded=True, project_focus_candidates=[],
    )
    request.model_dump = lambda *, include: {key: value for key, value in vars(request).items() if key in include}
    live = AsyncMock(return_value=focus)
    monkeypatch.setattr(prefetch, "ProjectWriteAuthorizationService",
                        lambda *_args: SimpleNamespace(get_active_focus=live))
    monkeypatch.setattr(prefetch, "sandbox_applies_to_project", AsyncMock(return_value=True))
    items = AsyncMock(return_value=[{"id": "link"}])
    project_api = SimpleNamespace(list_sources=AsyncMock(return_value=[]), list_items=items)
    head = AsyncMock(return_value={"embed": {"embed_id": "file", "version_number": 2,
                                             "encrypted_content": "ciphertext"}})
    monkeypatch.setattr(embeds_api, "build_project_embed_head", head)
    epochs = [("1", "1")]

    async def read_epoch(_cache, _user, _project):
        return epochs[-1]

    monkeypatch.setattr("backend.core.api.app.services.project_warm_rights_epoch.read_rights_epoch", read_epoch)
    monkeypatch.setattr("backend.core.api.app.services.project_source_rows_memo.read_rights_epoch", read_epoch)

    class Cache:
        @property
        def client(self):
            raise AssertionError("epochs are read through read_rights_epoch")

    response = {"result": {"path": "index.html", "content": "old", "embed_id": "file",
                          "expected_base": "e" * 64, "truncated": False, "revision": 2}}
    call = AsyncMock(side_effect=[{"scoped": True, "embed_ids": [], "search_policy_ids": []}, response])
    service = SimpleNamespace(cache=Cache(), directus=SimpleNamespace(project=project_api),
                              warm_only_client=AsyncMock(return_value=SimpleNamespace(call=call)))
    attach = asyncio.get_running_loop().create_future()
    attach.set_result(object())

    staged = await prefetch.prepare_warm_named_read(request, focus, "index.html", attach, service)
    assert staged is not None and staged.rights_epoch == ("1", "1")
    scope_reads = live.await_count
    if epoch_now == "bumped":
        epochs.append(("2", "1"))
    elif epoch_now == "unknown":
        epochs.append(None)
    items_before, heads_before = items.await_count, head.await_count

    read = await prefetch._current_warm_read(staged, request, focus, "index.html", service)
    assert read is staged.read
    # Items and heads are always read again; only the scope reads may be skipped.
    assert items.await_count == items_before + 1 and head.await_count == heads_before + 1
    assert live.await_count == (scope_reads if epoch_now == "same" else scope_reads + 1)

    # A changed right found by the full check is never reused.
    if epoch_now == "bumped":
        live.return_value = {**focus, "activation_id": "different"}
        assert await prefetch._current_warm_read(staged, request, focus, "index.html", service) is None
