"""Inline Project context inside chat_turn_admit (chat_turn_admit_inline_context_v1)."""
import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest

from backend.core.api.app.routes.handlers.websocket_handlers import chat_turn_admit_handler as handler
from backend.core.api.app.services import client_context_continuation as context
from backend.tests.test_chat_turn_admit_lane import lane_admission  # noqa: F401  (fixture reuse)
from backend.tests.test_client_context_continuation import Redis, Vault

ACK_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
FOCUS = {"project_id": "p", "focus_id": "f", "activation_id": "a", "team_id": None}


def wire(lane_admission, *, focus=False):  # noqa: F811
    args, preflight, dispatch, started, release, _ = lane_admission
    redis, vault = Redis(), Vault()

    class Cache:
        @property
        async def client(self):
            return redis

        async def get_user_vault_key_id(self, user_id):
            return "key:" + user_id

    manager = SimpleNamespace(send_personal_message=AsyncMock())
    directus = SimpleNamespace(team=SimpleNamespace(require_team_role=AsyncMock()))
    args.update(cache_service=Cache(), encryption_service=vault, manager=manager,
                directus_service=directus)
    stored_at_dispatch = []

    async def committed_preflight(**kwargs):
        reference = await kwargs["atomic_before_ack"]({})
        return {"preflight_id": ACK_ID, "state": "PREPARED", "client_context_binding_ref": reference,
                **({"project_focus": FOCUS} if focus else {})}

    preflight.side_effect = committed_preflight

    async def dispatch_probe(**kwargs):
        request = SimpleNamespace(
            client_context_pending=True, user_id="owner", chat_id=args["payload"]["chat_id"],
            client_context_turn_id=args["payload"]["turn_id"], recovery_turn_id=None,
            message_id=args["payload"]["message_id"], team_id=None,
            client_context_request_id=args["payload"]["inference_request"]["client_context_request_id"],
            client_context_binding_ref=kwargs["client_context_binding_ref"],
        )
        for phase in ("routing", "details"):
            try:
                await asyncio.wait_for(context.await_client_context_phase(
                    cache_service=args["cache_service"], request=request, phase=phase,
                    encryption_service=vault, timeout=0.05), 1)
                stored_at_dispatch.append(phase)
            except Exception:
                pass
        started.set()

    dispatch.side_effect = dispatch_probe
    return args, manager, stored_at_dispatch, redis


def acks(manager):
    return {c.args[0]["payload"]["phase"]: c.args[0]["payload"]["status"]
            for c in manager.send_personal_message.call_args_list
            if c.args[0]["type"] == "chat_turn_context_ack"}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_inline_routing_and_details_stored_before_dispatch(lane_admission):  # noqa: F811
    args, manager, seen, _ = wire(lane_admission)
    args["payload"]["inline_context"] = {"routing": {}, "details": {}}
    await handler.handle_chat_turn_admit(**args)
    assert seen == ["routing", "details"]
    assert acks(manager) == {"routing": "accepted", "details": "accepted"}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_details_only_inline_with_confirmed_focus_stores_empty_routing(lane_admission):  # noqa: F811
    args, manager, seen, _ = wire(lane_admission, focus=True)
    args["payload"]["inline_context"] = {"details": {}}
    await handler.handle_chat_turn_admit(**args)
    assert seen == ["routing", "details"]
    assert acks(manager) == {"routing": "accepted", "details": "accepted"}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_details_only_inline_without_focus_is_not_applied(lane_admission):  # noqa: F811
    args, manager, seen, _ = wire(lane_admission)
    args["payload"]["inline_context"] = {"details": {}}
    await handler.handle_chat_turn_admit(**args)
    assert seen == []
    assert acks(manager) == {"routing": "not_applied", "details": "not_applied"}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
@pytest.mark.parametrize("bad", ["x", [], {"other": {}}, {"routing": "x"}, {"details": None}])
async def test_malformed_inline_context_is_rejected(lane_admission, bad):  # noqa: F811
    args, manager, seen, _ = wire(lane_admission)
    args["payload"]["inline_context"] = bad
    await handler.handle_chat_turn_admit(**args)
    sent = args["websocket"].send_json.call_args.args[0]
    assert sent["payload"]["code"] == "invalid_chat_turn_admission"
    assert seen == [] and acks(manager) == {}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_invalid_inline_phase_is_rejected_without_closing(lane_admission):  # noqa: F811
    args, manager, seen, _ = wire(lane_admission)
    args["payload"]["inline_context"] = {"routing": {"unexpected": 1}, "details": {}}
    await handler.handle_chat_turn_admit(**args)
    assert acks(manager)["routing"] == "rejected"


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
@pytest.mark.asyncio
async def test_payload_without_inline_context_is_unchanged(lane_admission):  # noqa: F811
    args, manager, seen, redis = wire(lane_admission)
    await handler.handle_chat_turn_admit(**args)
    assert seen == [] and acks(manager) == {}


# contract-test: supporting surface=rest_api assertions=projects.agentic.warm-edit-pipeline
def test_inline_context_capability_is_advertised():
    source = open("backend/core/api/app/routes/websockets.py", encoding="utf-8").read()
    assert '"chat_turn_admit_inline_context_v1"' in source
