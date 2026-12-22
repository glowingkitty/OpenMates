"""Contract coverage for the iPhone running chat status projection and installation fence."""

import json
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock

import pytest
from fastapi import HTTPException

from backend.core.api.app.routes.chat_live_activity import StopRequest, stop
from backend.core.api.app.services import chat_live_activity_delivery as delivery
from backend.core.api.app.services.chat_live_activity import (
    Census, ChatActivityRun, WORKING_TTL, eligible, load_census, skill_label, terminal_phase,
)

OWNER = "10000000-0000-4000-8000-000000000001"
CHAT = "10000000-0000-4000-8000-000000000002"
DEVICE = "10000000-0000-4000-8000-000000000003"
ROTATED_UPDATE_VALUE = bytes(range(32)).hex()


# contract-test: supporting surface=rest_api assertions=apple-live-activities.processing.combined
@pytest.mark.parametrize("changed", [
    {"is_sub_chat": True}, {"parent_id": CHAT}, {"is_incognito": True},
    {"is_external": True}, {"is_anonymous": True}, {"active_input_parallel_source": "one-run"},
])
def test_parent_census_excludes_child_and_private_transient_scopes(changed):
    assert eligible(SimpleNamespace(chat_id=CHAT, user_id=OWNER))
    assert not eligible(SimpleNamespace(chat_id=CHAT, user_id=OWNER, **changed))


@pytest.mark.parametrize(("reply", "blocked", "expected"), [
    ("Should I keep the old layout?", None, "waiting"),
    ("Please pick one", "user_input_required", "waiting"),
    ("I need authorization.", "permission_required", "waiting"),
    ("", "focus_mode_confirmation_required", "waiting"),
    ("It is done.", None, "done"),
    ("Finished.\n```\nis this the fixture?\n```", None, "done"),
    ("تم. هل تريد المتابعة؟", None, "waiting"),
])
# contract-test: supporting surface=rest_api assertions=apple-live-activities.processing.combined
def test_waiting_requires_a_question_or_a_structured_user_wait(reply, blocked, expected):
    assert terminal_phase(reply, blocked) == expected
    assert terminal_phase(reply, blocked, failed=True) == "failed"


# contract-test: supporting surface=rest_api assertions=apple-live-activities.processing.push-privacy,apple-live-activities.processing.lifecycle
def test_complete_apns_wire_is_bounded_and_contains_no_routing_or_private_content():
    rows = tuple(ChatActivityRun(
        CHAT, f"saved-run-{index}", 1000 + index, 2000, "waiting" if index == 0 else "skill",
        skill="web_search" if index == 1 else "private tool label",
    ) for index in range(160))
    census = Census(rows, None)
    for event in ("start", "update"):
        wire = delivery.encode_payload(census, event, 100)
        assert len(wire) < 4096
        assert CHAT.encode() not in wire and b"saved-run-" not in wire and b"private tool label" not in wire
        state = json.loads(wire)["aps"]["content-state"]
        assert state["total"] == 160 and state["waiting"] == 1 and len(state["rows"]) == 3
        assert state["rows"][1]["skill"] == "web_search"
        assert set(state["rows"][2]) == {"startedAt", "phase"}
    end = json.loads(delivery.encode_payload(Census((), "failed"), "end", 100))["aps"]
    assert end["content-state"]["terminal"] == "failed" and end["dismissal-date"] > 100
    assert skill_label([("web", "search")]) == "web_search"
    assert skill_label([("web", "some private label")]) is None


# contract-test: supporting surface=rest_api assertions=apple-live-activities.processing.push-privacy
@pytest.mark.asyncio
async def test_device_grant_has_no_access_after_session_revocation(monkeypatch):
    cap = "a" * 43
    device = delivery.Device(OWNER, DEVICE, "session-digest", delivery._digest(cap), "apns", "sandbox")
    client = AsyncMock()
    client.get.return_value = json.dumps(delivery.asdict(device))
    client.eval.return_value = 1
    lineage = AsyncMock(side_effect=HTTPException(401, "Session expired or revoked"))
    monkeypatch.setattr(delivery, "get_session_lineage_state", lineage)

    with pytest.raises(HTTPException) as missing:
        await delivery.require_device(AsyncMock(), AsyncMock(), client, DEVICE, "b" * 43)
    assert missing.value.status_code == 401
    lineage.assert_not_awaited()

    with pytest.raises(HTTPException) as revoked:
        await delivery.require_device(AsyncMock(), AsyncMock(), client, DEVICE, cap)
    assert revoked.value.status_code == 401
    assert lineage.await_args.kwargs == {"user_id": OWNER, "allow_risk": False}


# contract-test: supporting surface=rest_api assertions=apple-live-activities.processing.actions
@pytest.mark.asyncio
async def test_stop_never_redirects_old_activity_action_to_a_new_run(monkeypatch):
    from backend.core.api.app.routes import chat_live_activity as routes

    monkeypatch.setattr(routes, "redis_client", AsyncMock())
    monkeypatch.setattr(routes, "require_device", AsyncMock(return_value=SimpleNamespace(owner=OWNER)))
    new = ChatActivityRun(CHAT, "new-run", 2000, 2001, "writing")
    monkeypatch.setattr(routes, "load_census", AsyncMock(return_value=Census((new,), None)))
    monkeypatch.setattr(routes, "authorized_census", AsyncMock(return_value=Census((new,), None)))
    cancel = AsyncMock()
    monkeypatch.setattr(routes, "cancel_owned_ai_task", cancel)

    with pytest.raises(HTTPException) as stale:
        await stop(
            DEVICE, StopRequest(chatID=CHAT, runID="old-run", startedAt=1000), "a" * 43,
            SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace())), AsyncMock(), AsyncMock(),
        )
    assert stale.value.status_code == 409
    cancel.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=apple-live-activities.processing.lifecycle
@pytest.mark.asyncio
async def test_remote_start_reservation_rotation_and_rollover(monkeypatch):
    now = 10_000
    device = delivery.Device(OWNER, DEVICE, "session", "device-grant", "start-token", "sandbox")
    census = Census((ChatActivityRun(CHAT, "task", 1, 1, "thinking"),), None)
    send = AsyncMock(return_value=200)
    save = AsyncMock()
    monkeypatch.setattr(delivery, "send_activitykit", send)
    monkeypatch.setattr(delivery, "save_device", save)

    due = await delivery.deliver_device(None, None, device, census, now)
    assert due == now + delivery.SYSTEM_ACTIVITY_SECONDS
    assert send.await_args.args[2] == "start"
    reserved = save.await_args.args[1]
    send.reset_mock()
    assert reserved.remote_start_accepted
    assert await delivery.deliver_device(None, None, reserved, census, now + delivery.START_GRACE) == due
    send.assert_not_awaited()

    running = replace(reserved, activity_id="activity", update_token=ROTATED_UPDATE_VALUE)
    await delivery.deliver_device(None, None, running, census, now + 2)
    assert send.await_args.args[1].update_token == ROTATED_UPDATE_VALUE
    assert send.await_args.args[2] == "update"
    assert not send.await_args.kwargs["urgent"]

    expiry = now + delivery.ROLLOVER_SECONDS
    assert await delivery.deliver_device(None, None, running, census, expiry) == expiry + delivery.SWEEP_SECONDS
    assert send.await_args.args[2] == "end"
    assert json.loads(send.await_args.args[3])["aps"]["content-state"]["terminal"] is None
    assert not save.await_args.args[1].update_token


# contract-test: supporting surface=rest_api assertions=apple-live-activities.processing.lifecycle
@pytest.mark.asyncio
async def test_abandoned_worker_expires_while_a_waiting_chat_remains():
    client = AsyncMock()
    client.hvals.return_value = [
        json.dumps({"chatID": CHAT, "runID": "abandoned", "startedAt": 1, "updatedAt": 1, "phase": "writing"}),
        json.dumps({"chatID": DEVICE, "runID": "reply", "startedAt": 2, "updatedAt": 2, "phase": "waiting"}),
    ]

    async def connected():
        return client

    result = await load_census(SimpleNamespace(client=connected()), OWNER, now_ms=WORKING_TTL * 1000 + 1)
    assert [row.phase for row in result.open_runs] == ["waiting"]
    assert result.terminal == "failed"
