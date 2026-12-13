"""The prime that lets a warm worker start a Project edit's model call before admission."""
# contract-test-file: infrastructure
# contract-test: projects.agentic.warm-edit-pipeline
import asyncio
from dataclasses import replace
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4

import pytest
from fakeredis.aioredis import FakeRedis

from backend.apps.ai.tasks import warm_project_prime
from backend.core.api.app.services import project_warm_prime
from backend.core.api.app.services.project_warm_prime import (
    offer_warm_prime,
    parse_prime_signal,
    take_warm_prime,
)
from backend.core.api.app.services.project_warm_session_directory import (
    WarmProjectLease,
    WarmProjectScope,
    WarmProjectSessionDirectory,
    WarmWorkerAddress,
)
from backend.core.api.app.services.project_warm_worker import WarmProjectSession, WarmProjectWorker


class _Cache:
    def __init__(self, redis, binding):
        self._redis, self._binding = redis, binding

    @property
    async def client(self):
        return self._redis

    async def get(self, _key):
        return self._binding

    async def get_user_vault_key_id(self, _user):
        return "owner-key"


def _enable(monkeypatch):
    from backend.apps.ai.processing import project_edit_prefetch
    from backend.apps.ai.tasks import warm_project_turn

    monkeypatch.setattr(warm_project_turn, "warm_project_transport_enabled", lambda: True)
    monkeypatch.setattr(project_edit_prefetch, "named_edit_path", lambda content: "index.html")


@pytest.mark.asyncio
async def test_prime_is_sealed_for_the_exact_lease_signalled_and_opened_once(monkeypatch):
    _enable(monkeypatch)
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    lease = WarmProjectLease.create(WarmWorkerAddress(uuid4(), uuid4()), scope)
    vault = AsyncMock()
    vault.encrypt_with_user_key.return_value = ("vault:v1:sealed", "v1")
    binding = {"project_id": str(scope.project_id), "activation_id": str(scope.activation_id)}

    async with FakeRedis() as redis:
        cache = _Cache(redis, binding)
        offer = dict(user_id=str(scope.owner_id), chat_id=str(scope.chat_id), message_id="m-1",
                     content="In index.html set the title to Spring sale")
        # No warm session: nothing is sealed or signalled.
        assert not await offer_warm_prime(cache, vault, **offer)
        assert await WarmProjectSessionDirectory(redis).claim(scope, lease)
        async with redis.pubsub() as inbox:
            await inbox.subscribe(lease.address.channel)
            assert await offer_warm_prime(cache, vault, **offer)
            signal = None
            while signal is None:
                message = await inbox.get_message(ignore_subscribe_messages=True, timeout=1)
                signal = message["data"].decode() if message else None
        scope_key, session_id, prime_id = parse_prime_signal(signal)
        assert (scope_key, session_id) == (scope.key, lease.session_id.hex)
        serialized, key_used = vault.encrypt_with_user_key.await_args.args
        assert key_used == "owner-key" and "Spring sale" in serialized
        assert "Spring sale" not in signal

        vault.decrypt_with_user_key.return_value = serialized
        other = WarmProjectLease.create(lease.address, scope)
        assert await take_warm_prime(redis, vault, scope, other, prime_id, "owner-key") is None
        assert await take_warm_prime(redis, vault, replace(scope, activation_id=uuid4()), lease,
                                     prime_id, "owner-key") is None
        prime = await take_warm_prime(redis, vault, scope, lease, prime_id, "owner-key")
        assert prime is not None and prime.message_id == "m-1" and prime.content.endswith("Spring sale")
        # Opened once: a replayed signal finds nothing.
        assert await take_warm_prime(redis, vault, scope, lease, prime_id, "owner-key") is None


@pytest.mark.asyncio
async def test_team_focus_and_ordinary_messages_are_never_primed(monkeypatch):
    _enable(monkeypatch)
    vault = AsyncMock()
    async with FakeRedis() as redis:
        team = _Cache(redis, {"project_id": str(uuid4()), "activation_id": str(uuid4()), "team_id": "t"})
        assert not await offer_warm_prime(team, vault, user_id=str(uuid4()), chat_id=str(uuid4()),
                                          message_id="m", content="In index.html set the title")
        monkeypatch.setattr("backend.apps.ai.processing.project_edit_prefetch.named_edit_path", lambda c: None)
        none = _Cache(redis, {"project_id": str(uuid4()), "activation_id": str(uuid4())})
        assert not await offer_warm_prime(none, vault, user_id=str(uuid4()), chat_id=str(uuid4()),
                                          message_id="m", content="hello")
    vault.encrypt_with_user_key.assert_not_awaited()


@pytest.mark.asyncio
async def test_worker_primes_only_an_idle_session_of_the_signalled_lease():
    scope = WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4())
    address = WarmWorkerAddress(uuid4(), uuid4())
    lease = WarmProjectLease.create(address, scope)
    primed = []

    async def prime_turn(session, prime_id):
        primed.append(prime_id)

    worker = WarmProjectWorker(SimpleNamespace(), address, AsyncMock(), None, prime_turn)
    session = WarmProjectSession(scope, lease, SimpleNamespace())
    worker._sessions[scope.key] = session
    prime_id = uuid4()
    session.busy = True
    assert not await worker.receive(project_warm_prime.prime_signal(scope, lease, prime_id))
    session.busy = False
    stale = WarmProjectLease.create(address, scope)
    assert not await worker.receive(project_warm_prime.prime_signal(scope, stale, prime_id))
    assert not await worker.receive(project_warm_prime.prime_signal(scope, lease, prime_id))
    await session.priming
    assert primed == [prime_id]


@pytest.mark.asyncio
async def test_a_turn_takes_only_the_early_call_started_for_its_own_message():
    session = WarmProjectSession(WarmProjectScope(uuid4(), uuid4(), uuid4(), uuid4()), None, None)
    early = SimpleNamespace(close=AsyncMock())
    session.primed = ("m-other", early)
    assert await warm_project_prime.take_primed_speculation(session, SimpleNamespace(message_id="m-1")) is None
    early.close.assert_awaited_once()
    assert session.primed is None

    gate = asyncio.Event()

    async def opening():
        await gate.wait()
        session.primed = ("m-2", early)

    session.priming = asyncio.create_task(opening())
    asyncio.get_running_loop().call_later(0.05, gate.set)
    assert await warm_project_prime.take_primed_speculation(session, SimpleNamespace(message_id="m-2")) is early


@pytest.mark.asyncio
async def test_the_early_call_reads_the_file_its_own_message_names(monkeypatch):
    """The primed request carries the new message, not the previous turn's, and its read starts before the history."""
    previous = SimpleNamespace(model_copy=lambda update: SimpleNamespace(**update))
    prime = project_warm_prime.WarmPrime(message_id="message-2", content="Update docs/guide.md")
    read_request = warm_project_prime._read_request(previous, prime)
    assert read_request.message_id == "message-2"
    assert read_request.current_user_content == "Update docs/guide.md"

    order: list[str] = []
    session = SimpleNamespace(last_request=SimpleNamespace(user_id="user-1"), busy=False, primed=None,
                              scope=SimpleNamespace(owner_id="user-1"), lease=object(),
                              resources=SimpleNamespace(activate=_Activation))
    cache = SimpleNamespace(get_user_vault_key_id=AsyncMock(return_value="vault"), client=_client())
    monkeypatch.setattr(warm_project_prime, "take_warm_prime", AsyncMock(return_value=prime))
    monkeypatch.setattr(warm_project_prime, "_read_request", lambda previous, prime: "read-request")
    monkeypatch.setattr(warm_project_prime, "begin_speculative_read",
                        lambda session, request, **_: order.append(f"read:{request}") or "read-task")

    async def predicted(*_args):
        order.append("history")
        return "request"

    started = {}
    monkeypatch.setattr(warm_project_prime, "_predicted_request", predicted)
    monkeypatch.setattr(warm_project_prime, "start_warm_speculation",
                        lambda session, request, **kwargs: started.update(request=request, **kwargs)
                        or SimpleNamespace(skipped=False))
    monkeypatch.setattr(warm_project_prime.turn_timeline, "resolve_turn", AsyncMock(return_value="turn"))
    await warm_project_prime.prime_warm_project_turn(session, uuid4(), cache, object(), object())
    assert order == ["read:read-request", "history"]
    assert started["request"] == "request" and started["early_read"] == "read-task"


class _Activation:
    async def __aenter__(self):
        return self

    async def __aexit__(self, *_):
        return False


async def _client():
    return object()
