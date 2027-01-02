"""One-frame admission preserves persistence, identity and dispatch boundaries."""
import asyncio
import copy
import sys
from types import ModuleType, SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.core.api.app.routes.handlers.websocket_handlers import chat_turn_admit_handler as handler


@pytest.fixture
def admission(monkeypatch):
    dispatch = AsyncMock()
    module = ModuleType("backend.core.api.app.routes.handlers.websocket_handlers.message_received_handler")
    module.handle_message_received = dispatch
    monkeypatch.setitem(sys.modules, module.__name__, module)
    preflight = AsyncMock(return_value={
        "preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "state": "PREPARED",
    })
    monkeypatch.setattr(handler, "handle_chat_turn_preflight", preflight)
    payload = {
        "protocol_version": 1,
        "chat_id": "11111111-1111-4111-8111-111111111111",
        "turn_id": "22222222-2222-4222-8222-222222222222",
        "message_id": "1111111111-33333333-3333-4333-8333-333333333333",
        "encrypted_user_message": {"encrypted_content": "client-ciphertext"},
    }
    payload["inference_request"] = {
        "chat_id": payload["chat_id"], "turn_id": payload["turn_id"],
        "message": {"message_id": payload["message_id"], "content": "What’s the capital of Spain?"},
        "is_incognito": False,
    }
    args = dict(websocket=SimpleNamespace(send_json=AsyncMock()), manager=object(),
                cache_service=SimpleNamespace(get_active_ai_task=AsyncMock(return_value=None)),
                directus_service=object(), encryption_service=object(),
                user_id="owner", user_id_hash="owner-hash", device_fingerprint_hash="device",
                payload=payload)
    return args, preflight, dispatch


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
@pytest.mark.asyncio
async def test_committed_ack_dispatches_same_turn_without_second_client_frame(admission):
    args, preflight, dispatch = admission
    original = copy.deepcopy(args["payload"])
    await handler.handle_chat_turn_admit(**args)
    preflight.assert_awaited_once()
    dispatch.assert_awaited_once()
    request = dispatch.await_args.kwargs["payload"]
    assert request["preflight_id"] == "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
    assert request["protocol_version"] == 1
    assert request["turn_id"] == original["turn_id"]
    assert request["message"] == original["inference_request"]["message"]
    assert dispatch.await_args.kwargs["client_context_turn_id"] is None
    assert args["payload"] == original


# contract-test: supporting surface=rest_api assertions=chats.send.immediate-admission
@pytest.mark.asyncio
@pytest.mark.parametrize("keeps", [True, None])
async def test_admission_hands_the_draft_choice_to_the_dispatch(admission, keeps):
    args, _preflight, dispatch = admission
    if keeps is not None:
        args["payload"]["inference_request"]["preserve_draft"] = keeps
    await handler.handle_chat_turn_admit(**args)
    assert dispatch.await_args.kwargs["payload"].get("preserve_draft") is keeps


# contract-test: supporting surface=rest_api assertions=projects.focus.mention-activation,chats.message.identity-idempotent
@pytest.mark.asyncio
@pytest.mark.parametrize("admitted_state,newly_enqueued", [("PREPARED", False), ("ENQUEUED", True)])
async def test_project_turn_activates_after_commit_and_dispatches_without_waiting_for_prewarm(
    admission, monkeypatch, admitted_state, newly_enqueued,
):
    import asyncio

    from backend.core.api.app.services import project_sandbox_service

    args, preflight, dispatch = admission
    activation = {
        "project_id": "44444444-4444-4444-8444-444444444444",
        "focus_id": "55555555-5555-4555-8555-555555555555",
        "instruction": "Help with the garden plan.",
    }
    args["payload"]["inference_request"]["explicit_project_activation"] = activation
    args["websocket"].app = SimpleNamespace(state=SimpleNamespace())
    release = asyncio.Event()
    started = asyncio.Event()

    async def prewarm(**kwargs):
        started.set()
        await release.wait()

    activate = AsyncMock(return_value={**activation, "activation_id": "active", "team_id": None})
    monkeypatch.setattr(handler, "ProjectWriteAuthorizationService", lambda *args: SimpleNamespace(activate_focus=activate))
    monkeypatch.setattr(project_sandbox_service, "prewarm_focused_project", prewarm)

    async def commit(**kwargs):
        activate.assert_not_awaited()
        committed = {"preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                     "committed_messages_v": 1, "state": admitted_state, "newly_enqueued": newly_enqueued}
        await kwargs["atomic_before_ack"](committed)
        assert committed["project_focus"] == {
            "project_id": activation["project_id"], "focus_id": activation["focus_id"],
            "activation_id": "active", "team_id": None,
        }
        return committed

    preflight.side_effect = commit
    try:
        await asyncio.wait_for(handler.handle_chat_turn_admit(**args), timeout=1)
        dispatch.assert_awaited_once()
        activate.assert_awaited_once_with(
            user_id="owner", chat_id=args["payload"]["chat_id"], team_id=None,
            admitted_turn=(args["payload"]["turn_id"], 1), **activation,
        )
        await asyncio.wait_for(started.wait(), timeout=1)
    finally:
        release.set()
        await asyncio.sleep(0)


# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first,chats.message.identity-idempotent
@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["PREPARED", "RUNNING", "LEGACY"])
async def test_saved_edit_schedules_keyless_prewarm_only_for_new_admission(admission, monkeypatch, state):
    import asyncio

    from backend.core.api.app.services import project_sandbox_service

    args, preflight, dispatch = admission
    payload = args["payload"]
    request = payload["inference_request"]
    request.update(client_context_pending=True, client_context_request_id="55555555-5555-4555-8555-555555555555")
    content = 'Change the heading in index.html to "Meal plan".'
    request["message"].update(content=content, role="user", chat_has_title=True)
    args["websocket"].app = SimpleNamespace(state=SimpleNamespace())
    preflight.return_value = {
        "preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "client_context_binding_ref": "server-binding",
        "state": state,
    }
    started = asyncio.Event()
    release = asyncio.Event()

    async def prewarm(**kwargs):
        assert kwargs["chat_id"] == payload["chat_id"]
        assert kwargs["content"] == content
        started.set()
        await release.wait()

    monkeypatch.setattr(project_sandbox_service, "prewarm_admitted_project_edit", prewarm)
    try:
        await asyncio.wait_for(handler.handle_chat_turn_admit(**args), timeout=1)
        dispatch.assert_awaited_once()
        if state == "PREPARED":
            await asyncio.wait_for(started.wait(), timeout=1)
        else:
            assert not started.is_set()
    finally:
        release.set()
        await asyncio.sleep(0)


@pytest.mark.asyncio
@pytest.mark.parametrize(("active", "prompt", "include_focus", "inventory_state"), [
    (True, 'Change the heading in index.html to "Meal plan".', True, None),
    (True, 'Change the heading in index.html to "Meal plan".', True, "fresh"),
    (True, 'Change the heading in index.html to "Meal plan".', True, "stale"),
    (True, 'Change the heading in index.html to "Meal plan".', True, "unavailable"),
    (False, 'Change the heading in index.html to "Meal plan".', False, "fresh"),
    (True, 'Read index.html and explain the layout.', False, "fresh"),
])
# contract-test: supporting surface=rest_api assertions=projects.focus.default-owned,chats.message.identity-idempotent
async def test_saved_edit_acknowledges_only_a_live_focus_for_a_closed_edit(
    admission, monkeypatch, active, prompt, include_focus, inventory_state,
):
    from backend.core.api.app.services import client_context_continuation, project_sandbox_service
    from backend.core.api.app.services.personal_send_context_snapshot import (
        personal_focus_inventory_revision, safe_project_focus_projection,
    )

    args, preflight, dispatch = admission
    payload = args["payload"]
    request = payload["inference_request"]
    request.update(client_context_pending=True, client_context_request_id="55555555-5555-4555-8555-555555555555")
    request["message"].update(content=prompt, role="user", chat_has_title=True)
    args["websocket"].app = SimpleNamespace(state=SimpleNamespace())
    binding = {"project_id": "project", "focus_id": "focus", "activation_id": "active", "team_id": None}
    live_binding = {**binding, "activated_at": 1}
    project = {"encrypted_name": "name"}
    settings = {"encrypted_settings": "settings"}
    inventory = {"project": project, "items": [], "folders": [], "settings": settings}
    read_inventory = AsyncMock(return_value=inventory)
    if inventory_state == "unavailable":
        read_inventory.side_effect = TimeoutError
    monkeypatch.setattr(
        "backend.core.api.app.services.personal_send_context_snapshot.read_personal_focus_inventory", read_inventory,
    )
    revision = personal_focus_inventory_revision(
        "owner", payload["chat_id"], safe_project_focus_projection(live_binding), inventory,
    )
    if inventory_state:
        payload["prepared_project_inventory_revision"] = "0" * 64 if inventory_state == "stale" else revision
    authorization = SimpleNamespace(
        get_active_focus=AsyncMock(return_value=live_binding if active else None),
        get_active_focus_with_project=AsyncMock(return_value=(live_binding, project, settings) if active else None),
    )
    monkeypatch.setattr(handler, "ProjectWriteAuthorizationService", lambda *args: authorization)
    monkeypatch.setattr(client_context_continuation, "register_client_context", AsyncMock(return_value="server-binding"))
    monkeypatch.setattr(project_sandbox_service, "prewarm_admitted_project_edit", AsyncMock())

    async def commit(**kwargs):
        committed = {"preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "state": "PREPARED"}
        committed["client_context_binding_ref"] = await kwargs["atomic_before_ack"](committed)
        expected = binding if include_focus else None
        if include_focus and inventory_state in {"fresh", None}:
            expected = {**binding, "active": True, "inventory_revision": revision}
        assert committed.get("project_focus") == expected
        return committed

    preflight.side_effect = commit
    await handler.handle_chat_turn_admit(**args)
    dispatch.assert_awaited_once()
    assert dispatch.await_args.kwargs["client_context_binding_ref"] == "server-binding"
    assert "project_focus" not in dispatch.await_args.kwargs["payload"]
    assert "prepared_project_inventory_revision" not in dispatch.await_args.kwargs["payload"]
    if include_focus:
        read_inventory.assert_awaited_once()
    else:
        read_inventory.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=projects.focus.default-owned,chats.message.identity-idempotent
@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["PREPARED", "ENQUEUED"])
async def test_saved_edit_focus_advice_is_read_beside_the_commit_and_used_only_after_it(admission, monkeypatch, state):
    # The advice read starts before the durable commit finishes, but only a
    # newly admitted turn carries it; a replayed admission gets none.
    from backend.core.api.app.services import client_context_continuation, project_sandbox_service

    args, preflight, dispatch = admission
    payload = args["payload"]
    request = payload["inference_request"]
    request.update(client_context_pending=True, client_context_request_id="55555555-5555-4555-8555-555555555555")
    request["message"].update(content='Change the heading in index.html to "Meal plan".', role="user", chat_has_title=True)
    args["websocket"].app = SimpleNamespace(state=SimpleNamespace())
    binding = {"project_id": "project", "focus_id": "focus", "activation_id": "active", "team_id": None}
    focus_read = AsyncMock(return_value=({**binding, "activated_at": 1}, {"encrypted_name": "n"}, None))
    monkeypatch.setattr(handler, "ProjectWriteAuthorizationService",
                        lambda *args: SimpleNamespace(get_active_focus_with_project=focus_read))
    monkeypatch.setattr("backend.core.api.app.services.personal_send_context_snapshot.read_personal_focus_inventory",
                        AsyncMock(return_value=None))
    monkeypatch.setattr(client_context_continuation, "register_client_context", AsyncMock(return_value="server-binding"))
    monkeypatch.setattr(project_sandbox_service, "prewarm_admitted_project_edit", AsyncMock())

    async def commit(**kwargs):
        await asyncio.sleep(0)
        focus_read.assert_awaited_once()
        committed = {"preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "state": state}
        committed["client_context_binding_ref"] = await kwargs["atomic_before_ack"](committed)
        assert committed.get("project_focus") == (binding if state == "PREPARED" else None)
        return committed

    preflight.side_effect = commit
    await handler.handle_chat_turn_admit(**args)
    focus_read.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=projects.focus.default-owned,chats.message.identity-idempotent
@pytest.mark.asyncio
async def test_saved_edit_with_predecessor_carries_no_confirmed_focus(admission, monkeypatch):
    from backend.core.api.app.services import client_context_continuation, project_sandbox_service

    args, preflight, dispatch = admission
    payload = args["payload"]
    predecessor = "66666666-6666-4666-8666-666666666666"
    payload["expected_messages_v"] = 2
    args["cache_service"].get_active_ai_task.return_value = predecessor
    request = payload["inference_request"]
    request.update(client_context_pending=True, client_context_request_id="55555555-5555-4555-8555-555555555555")
    request["message"].update(content='Change the heading in index.html to "Meal plan".', role="user", chat_has_title=True)
    live_focus = AsyncMock()
    prewarm = AsyncMock()
    monkeypatch.setattr(handler, "ProjectWriteAuthorizationService", lambda *args: SimpleNamespace(get_active_focus=live_focus))
    monkeypatch.setattr(client_context_continuation, "register_client_context", AsyncMock(return_value="server-binding"))
    monkeypatch.setattr(project_sandbox_service, "prewarm_admitted_project_edit", prewarm)

    async def commit(**kwargs):
        assert kwargs["server_queued_after_task_id"] == predecessor
        record = {"preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "state": "PREPARED"}
        record["client_context_binding_ref"] = await kwargs["atomic_before_ack"](record)
        assert "project_focus" not in record
        return record

    preflight.side_effect = commit
    await handler.handle_chat_turn_admit(**args)
    assert "project_focus" not in dispatch.await_args.kwargs["payload"]
    live_focus.assert_not_awaited()
    prewarm.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=projects.focus.mention-activation,chats.message.identity-idempotent
@pytest.mark.asyncio
async def test_replayed_project_turn_does_not_restore_deactivated_focus(admission, monkeypatch):
    args, preflight, _ = admission
    args["payload"]["inference_request"]["explicit_project_activation"] = {
        "project_id": "44444444-4444-4444-8444-444444444444",
        "focus_id": "55555555-5555-4555-8555-555555555555",
        "instruction": "Help with the garden plan.",
    }
    authorization = SimpleNamespace(activate_focus=AsyncMock(), get_active_focus=AsyncMock(return_value=None))
    monkeypatch.setattr(handler, "ProjectWriteAuthorizationService", lambda *args: authorization)

    async def commit(**kwargs):
        committed = {"preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                     "committed_messages_v": 1, "state": "ENQUEUED", "newly_enqueued": False}
        await kwargs["atomic_before_ack"](committed)
        assert "project_focus" not in committed
        return committed

    preflight.side_effect = commit
    await handler.handle_chat_turn_admit(**args)
    authorization.activate_focus.assert_not_awaited()
    authorization.get_active_focus.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
@pytest.mark.asyncio
async def test_rejected_persistence_never_dispatches(admission):
    args, preflight, dispatch = admission
    preflight.return_value = None
    await handler.handle_chat_turn_admit(**args)
    dispatch.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.asyncio
@pytest.mark.parametrize("change", ["chat", "turn", "message", "team", "incognito", "authority", "context_turn_id"])
async def test_scope_mismatch_rejected_before_persistence(admission, change):
    args, preflight, dispatch = admission
    request = args["payload"]["inference_request"]
    if change in {"chat", "turn"}:
        request[change + "_id"] = "different"
    elif change == "message":
        request["message"]["message_id"] = "different"
    elif change == "team":
        request["team_id"] = "another-team"
    elif change == "incognito":
        request["is_incognito"] = True
    elif change == "context_turn_id":
        request["client_context_turn_id"] = args["payload"]["turn_id"]
    else:
        request["admission_context"] = {"scope_complete": True}
    await handler.handle_chat_turn_admit(**args)
    preflight.assert_not_awaited()
    dispatch.assert_not_awaited()
    assert args["websocket"].send_json.await_args.args[0]["payload"]["code"] == "invalid_chat_turn_admission"


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
@pytest.mark.asyncio
@pytest.mark.parametrize("message_id", ["", "x" * 256, 123])
async def test_invalid_message_identity_rejected_before_persistence(admission, message_id):
    args, preflight, dispatch = admission
    args["payload"]["message_id"] = message_id
    args["payload"]["inference_request"]["message"]["message_id"] = message_id
    await handler.handle_chat_turn_admit(**args)
    preflight.assert_not_awaited()
    dispatch.assert_not_awaited()
    assert args["websocket"].send_json.await_args.args[0]["payload"]["code"] == "invalid_chat_turn_admission"


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.asyncio
@pytest.mark.parametrize("state", ["PREPARED", "LEGACY"])
async def test_cold_context_binding_registered_after_commit_before_dispatch(admission, monkeypatch, state):
    args, preflight, dispatch = admission
    from backend.core.api.app.services import client_context_continuation
    register = AsyncMock(return_value="server-binding")
    monkeypatch.setattr(client_context_continuation, "register_client_context", register)
    request = args["payload"]["inference_request"]
    request.update(client_context_pending=True, client_context_request_id="44444444-4444-4444-8444-444444444444")
    async def commit(**kwargs):
        register.assert_not_awaited()
        dispatch.assert_not_awaited()
        return {"preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", "state": state}
    preflight.side_effect = commit
    await handler.handle_chat_turn_admit(**args)
    assert dispatch.await_args.kwargs["client_context_binding_ref"] == "server-binding"
    assert dispatch.await_args.kwargs["client_context_turn_id"] == args["payload"]["turn_id"]
    assert "client_context_binding_ref" not in dispatch.await_args.kwargs["payload"]
    assert "client_context_turn_id" not in dispatch.await_args.kwargs["payload"]
    assert register.await_args.kwargs["message_id"] == args["payload"]["message_id"]
    if state == "LEGACY":
        assert "protocol_version" not in dispatch.await_args.kwargs["payload"]
        assert "preflight_id" not in dispatch.await_args.kwargs["payload"]


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
@pytest.mark.asyncio
async def test_epoch_zero_uses_existing_legacy_dispatch(admission):
    args, preflight, dispatch = admission
    preflight.return_value["state"] = "LEGACY"
    await handler.handle_chat_turn_admit(**args)
    assert "protocol_version" not in dispatch.await_args.kwargs["payload"]
    assert "preflight_id" not in dispatch.await_args.kwargs["payload"]


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.asyncio
async def test_only_committed_first_personal_turn_gets_server_internal_projection_hint(admission):
    args, preflight, dispatch = admission
    payload = args["payload"]
    payload.update(expected_messages_v=0, encrypted_chat_metadata={"encrypted_title": "ciphertext"})
    payload["encrypted_chat_key"] = "wrapped-key-1"
    payload["inference_request"]["encrypted_chat_key"] = "wrapped-key-1"
    payload["inference_request"]["message"]["role"] = "user"
    preflight.return_value = {
        "preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "state": "PREPARED", "committed_messages_v": 1,
    }
    await handler.handle_chat_turn_admit(**args)
    assert dispatch.await_args.kwargs["first_personal_admission"] == {
        "chat_id": payload["chat_id"], "turn_id": payload["turn_id"],
        "message_id": payload["message_id"],
        "preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "wrapped_chat_key": "wrapped-key-1",
    }
    assert "first_personal_admission" not in dispatch.await_args.kwargs["payload"]

    dispatch.reset_mock()
    payload["expected_messages_v"] = 1
    await handler.handle_chat_turn_admit(**args)
    assert dispatch.await_args.kwargs["first_personal_admission"] is None

    dispatch.reset_mock()
    payload["expected_messages_v"] = 0
    payload["inference_request"]["first_personal_admission"] = {"preflight_id": "forged"}
    await handler.handle_chat_turn_admit(**args)
    dispatch.assert_not_awaited()
    assert args["websocket"].send_json.await_args.args[0]["payload"]["code"] == "invalid_chat_turn_admission"


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.asyncio
async def test_epoch_zero_first_personal_admission_keeps_legacy_dispatch(admission):
    args, preflight, dispatch = admission
    args["payload"].update(expected_messages_v=0,
                           encrypted_chat_metadata={"encrypted_title": "ciphertext"})
    args["payload"]["encrypted_chat_key"] = "wrapped-key-1"
    args["payload"]["inference_request"]["encrypted_chat_key"] = "wrapped-key-1"
    args["payload"]["inference_request"]["message"]["role"] = "user"
    preflight.return_value = {
        "preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "state": "LEGACY", "committed_messages_v": 1,
    }
    await handler.handle_chat_turn_admit(**args)
    request = dispatch.await_args.kwargs["payload"]
    assert "protocol_version" not in request
    assert "preflight_id" not in request
    assert dispatch.await_args.kwargs["first_personal_admission"] is None


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted
@pytest.mark.asyncio
async def test_first_personal_wrapper_mismatch_rejected_before_enqueue(admission):
    args, preflight, dispatch = admission
    preflight.return_value["committed_messages_v"] = 1
    payload = args["payload"]
    payload.update(expected_messages_v=0, encrypted_chat_metadata={"encrypted_title": "ciphertext"},
                   encrypted_chat_key="wrapped-key-1")
    payload["inference_request"]["encrypted_chat_key"] = "wrong-wrapper"
    await handler.handle_chat_turn_admit(**args)
    preflight.assert_awaited_once()
    dispatch.assert_not_awaited()
    assert args["websocket"].send_json.await_args.args[0]["payload"]["code"] == "invalid_chat_turn_admission"


# contract-test: supporting surface=rest_api assertions=chats.persistence.client-encrypted,chats.message.identity-idempotent
@pytest.mark.asyncio
async def test_client_cannot_forge_expected_wrapped_chat_key(admission):
    args, preflight, dispatch = admission
    args["payload"]["inference_request"]["expected_wrapped_chat_key"] = "forged"
    await handler.handle_chat_turn_admit(**args)
    preflight.assert_not_awaited()
    dispatch.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.asyncio
async def test_atomic_enqueued_ack_passes_server_only_projection_to_handler(admission):
    args, preflight, dispatch = admission
    payload = args["payload"]
    payload.update(expected_messages_v=0, encrypted_chat_metadata={"encrypted_title": "ciphertext"},
                   encrypted_chat_key="wrapped-key-1")
    payload["inference_request"].update(encrypted_chat_key="wrapped-key-1")
    payload["inference_request"]["message"]["role"] = "user"
    preflight.return_value = {
        "preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        "state": "ENQUEUED", "committed_messages_v": 1,
        "admission_chat_projection": {"id": payload["chat_id"]},
        "admission_protocol_epoch": 1, "admission_sends_paused": False,
    }
    await handler.handle_chat_turn_admit(**args)
    hint = dispatch.await_args.kwargs["first_personal_admission"]
    assert hint["enqueue_result"] is preflight.return_value
    assert hint["wrapped_chat_key"] == "wrapped-key-1"
    assert "enqueue_result" not in dispatch.await_args.kwargs["payload"]


# contract-test: supporting surface=rest_api assertions=chats.message.identity-idempotent
@pytest.mark.asyncio
async def test_atomic_context_binding_is_completed_before_ack_and_not_repeated(admission, monkeypatch):
    args, preflight, dispatch = admission
    from backend.core.api.app.services import client_context_continuation
    register = AsyncMock(return_value="server-binding")
    monkeypatch.setattr(client_context_continuation, "register_client_context", register)
    payload = args["payload"]
    payload.update(expected_messages_v=0, encrypted_chat_metadata={"encrypted_title": "ciphertext"},
                   encrypted_chat_key="wrapped-key-1")
    payload["inference_request"].update(
        encrypted_chat_key="wrapped-key-1", client_context_pending=True,
        client_context_request_id="44444444-4444-4444-8444-444444444444",
    )
    payload["inference_request"]["message"]["role"] = "user"
    async def atomic_preflight(**kwargs):
        binding = await kwargs["atomic_before_ack"]({"state": "ENQUEUED"})
        assert binding == "server-binding"
        dispatch.assert_not_awaited()
        return {"preflight_id": "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                "state": "ENQUEUED", "committed_messages_v": 1,
                "client_context_binding_ref": binding}
    preflight.side_effect = atomic_preflight
    await handler.handle_chat_turn_admit(**args)
    register.assert_awaited_once()
    assert dispatch.await_args.kwargs["client_context_binding_ref"] == "server-binding"
    assert dispatch.await_args.kwargs["client_context_turn_id"] == payload["turn_id"]
    assert "client_context_binding_ref" not in dispatch.await_args.kwargs["payload"]
    # An exact one-frame retry rebinds the same scoped reference; the durable
    # transaction's replay keeps its canonical preflight/outbox identities.
    dispatch.reset_mock()
    await handler.handle_chat_turn_admit(**args)
    assert register.await_count == 2
    assert preflight.await_count == 2
    assert dispatch.await_args.kwargs["client_context_binding_ref"] == "server-binding"


# contract-test: supporting surface=rest_api assertions=chat-queued-followups.admission.synced
@pytest.mark.asyncio
async def test_queue_proof_hint_comes_only_from_server_active_task(admission):
    args, preflight, dispatch = admission
    args["payload"]["expected_messages_v"] = 1
    active = "11111111-2222-4333-8444-555555555555"
    args["cache_service"].get_active_ai_task.return_value = active
    await handler.handle_chat_turn_admit(**args)
    assert preflight.await_args.kwargs["server_queued_after_task_id"] == active
    args["cache_service"].get_active_ai_task.assert_awaited_once_with(args["payload"]["chat_id"])


# contract-test: supporting surface=rest_api assertions=chat-queued-followups.admission.synced
@pytest.mark.asyncio
async def test_legacy_active_task_hint_never_rejects_preflight(admission):
    args, preflight, dispatch = admission
    args["payload"]["expected_messages_v"] = 1
    args["cache_service"].get_active_ai_task.return_value = "a" * 64
    await handler.handle_chat_turn_admit(**args)
    assert preflight.await_args.kwargs["server_queued_after_task_id"] is None
    dispatch.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=ai-model-routing.preprocessing.prepared-privacy,chats.message.identity-idempotent
@pytest.mark.asyncio
@pytest.mark.parametrize("accepted", [True, False])
async def test_privacy_receipt_replay_authority_is_marked_only_after_durable_acceptance(admission, accepted):
    from unittest.mock import Mock
    args, preflight, dispatch = admission
    marked = Mock()
    if not accepted:
        preflight.return_value = None
    await handler.handle_chat_turn_admit(**args, on_durable_admission=marked)
    if accepted:
        marked.assert_called_once_with()
        dispatch.assert_awaited_once()
    else:
        marked.assert_not_called()
        dispatch.assert_not_awaited()
