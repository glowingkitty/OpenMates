"""A superseded socket that registers late never strands the socket the client keeps.

Authentication latency varies per attempt, so a reconnect attempt the client
already superseded can finish its accept after the socket the client keeps.
When the client then closes the superseded socket, routed replies (acks,
receipts) must reach the kept socket immediately, not after a reconnect.
"""

import asyncio
import json

from starlette.websockets import WebSocket, WebSocketState

from backend.core.api.app.routes.connection_manager import ConnectionManager


def _socket(frames: list):
    async def receive():
        return {"type": "websocket.connect"}

    async def send(message):
        if message["type"] == "websocket.send":
            frames.append(message)

    return WebSocket({"type": "websocket"}, receive, send)


def _close(websocket: WebSocket) -> None:
    websocket.application_state = WebSocketState.DISCONNECTED


# contract-test: supporting surface=rest_api assertions=auth.session.lifecycle
def test_late_registered_superseded_socket_hands_route_back_on_close():
    async def run():
        manager = ConnectionManager()
        kept_frames, stale_frames = [], []
        kept, stale = _socket(kept_frames), _socket(stale_frames)
        await manager.connect(kept, "owner", "route")
        await manager.connect(stale, "owner", "route")  # superseded attempt registers last
        _close(stale)
        manager.disconnect(stale, reason="client closed superseded socket")

        assert await manager.send_personal_message({"type": "native_client_lifecycle_ack"}, "owner", "route")
        assert len(kept_frames) == 1 and not stale_frames
        assert not manager.grace_period_tasks
        assert manager.reverse_lookup[id(kept)] == ("owner", "route")
        assert not manager.standby_connections and not manager.standby_lookup

        # The kept socket's own close follows the ordinary grace-period path.
        _close(kept)
        manager.disconnect(kept, reason="closed")
        assert ("owner", "route") in manager.grace_period_tasks
        manager.grace_period_tasks.pop(("owner", "route")).cancel()

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=chats.completion.recovery-takeover
def test_a_closed_socket_is_not_open_during_its_grace_period():
    async def run():
        manager = ConnectionManager()
        first, second = _socket([]), _socket([])
        assert not manager.is_connection_open("owner", "route")
        await manager.connect(first, "owner", "route")
        assert manager.is_connection_open("owner", "route")
        manager.disconnect(first, reason="page loaded again")
        # Still kept for a reconnect, but nobody is there to take an answer.
        assert manager.is_connection_completion_capable("owner", "route")
        assert not manager.is_connection_open("owner", "route")
        await manager.connect(second, "owner", "route")
        assert manager.is_connection_open("owner", "route")
        second.client_state = WebSocketState.DISCONNECTED
        assert not manager.is_connection_open("owner", "route")

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=auth.session.lifecycle
def test_kept_socket_gets_its_own_capabilities_back_from_superseded_attempts():
    """A page that reconnects to declare an ability keeps it when older attempts register late."""
    async def run():
        manager = ConnectionManager()
        kept = _socket([])
        declared = {
            "supports_memory_write_jobs": True,
            "supports_task_update_jobs": True,
            "supports_empty_call_cleanup": True,
        }
        await manager.connect(kept, "owner", "route", **declared)
        for _ in range(4):
            stale = _socket([])
            await manager.connect(stale, "owner", "route", supports_project_file_jobs=True)
            assert not manager.memory_write_job_capability[("owner", "route")]
            _close(stale)
            manager.disconnect(stale, reason="client closed superseded socket")

            assert manager.supports_memory_write_jobs("owner", "route")
            assert manager.supports_task_update_jobs("owner", "route")
            assert manager.empty_call_cleanup_capability[("owner", "route")]
            assert not manager.project_file_job_capability[("owner", "route")]
        assert list(manager.capabilities_by_ws) == [id(kept)]

        _close(kept)
        manager.disconnect(kept, reason="closed")
        assert not manager.capabilities_by_ws
        manager.grace_period_tasks.pop(("owner", "route")).cancel()

    asyncio.run(run())

# contract-test: supporting surface=rest_api assertions=auth.session.lifecycle
def test_ordinary_reconnect_drops_closed_standby_without_touching_route():
    async def run():
        manager = ConnectionManager()
        old_frames, new_frames = [], []
        old, new = _socket(old_frames), _socket(new_frames)
        await manager.connect(old, "owner", "route")
        await manager.connect(new, "owner", "route")
        _close(old)
        manager.disconnect(old, reason="old socket closed after reconnect")

        assert manager.active_connections["owner"]["route"] is new
        assert not manager.grace_period_tasks and not manager.standby_lookup
        assert await manager.send_personal_message({"type": "probe"}, "owner", "route")
        assert len(new_frames) == 1 and not old_frames

        # A closed standby is never promoted: the route then takes the grace path.
        third = _socket([])
        await manager.connect(third, "owner", "route")
        _close(new)
        _close(third)
        manager.disconnect(third, reason="closed")
        assert ("owner", "route") in manager.grace_period_tasks
        manager.grace_period_tasks.pop(("owner", "route")).cancel()

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=auth.session.lifecycle
def test_call_lifecycle_receipt_targets_the_request_socket_on_a_shared_device():
    async def run():
        manager = ConnectionManager()
        request_frames, latest_frames = [], []
        requester, latest = _socket(request_frames), _socket(latest_frames)
        await manager.connect(requester, "owner", "device")
        await manager.connect(latest, "owner", "device")
        receipt = {"type": "system_message_confirmed", "payload": {"messages_v": 7}}

        assert not await manager.send_request_receipt(receipt, "other-owner", "device", websocket=requester)
        assert not await manager.send_request_receipt(receipt, "owner", "other-device", websocket=requester)
        assert not request_frames and not latest_frames
        assert await manager.send_request_receipt(receipt, "owner", "device", websocket=requester)
        assert [json.loads(frame["text"]) for frame in request_frames] == [receipt]
        assert not latest_frames

        _close(requester)
        assert not await manager.send_request_receipt(receipt, "owner", "device", websocket=requester)
        assert id(requester) not in manager.standby_lookup
        assert not latest_frames
        assert await manager.send_request_receipt(receipt, "owner", "device", websocket=latest)
        assert [json.loads(frame["text"]) for frame in latest_frames] == [receipt]

    asyncio.run(run())


# contract-test: supporting surface=rest_api assertions=auth.session.lifecycle
def test_sockets_registering_at_once_never_strand_the_one_the_page_keeps():
    """A slow revocation of the replaced socket must not let an older attempt drop a newer one."""
    async def run():
        manager = ConnectionManager()
        kept_frames, dead_frames = [], []
        before, older, kept = _socket(dead_frames), _socket(dead_frames), _socket(kept_frames)
        revoking, go_on, revoked = asyncio.Event(), asyncio.Event(), []

        def revoker(name, slow=False):
            async def revoke(_nonce):
                revoked.append(name)
                if slow:
                    revoking.set()
                    await go_on.wait()
            return revoke

        await manager.connect(before, "owner", "route", volatile_session_revoker=revoker("before", slow=True))
        first = asyncio.create_task(
            manager.connect(older, "owner", "route", volatile_session_revoker=revoker("older")))
        await revoking.wait()
        await manager.connect(kept, "owner", "route", volatile_session_revoker=revoker("kept"),
                              supports_memory_write_jobs=True)
        go_on.set()
        await first
        assert revoked == ["before", "older"]

        # The page closed both others; the server hears of the newer attempt first.
        for stale in (older, before):
            _close(stale)
            manager.disconnect(stale, reason="client closed superseded socket")
        assert manager.active_connections["owner"]["route"] is kept
        assert manager.supports_memory_write_jobs("owner", "route")
        assert await manager.send_personal_message({"type": "native_client_lifecycle_ack"}, "owner", "route")
        assert len(kept_frames) == 1 and not dead_frames
        assert not manager.grace_period_tasks and not manager.standby_lookup

    asyncio.run(run())
