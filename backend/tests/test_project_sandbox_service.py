"""Hosted Project sandbox service, key relay and reaper against a fake E2B and a fake daemon."""
import asyncio
import hashlib
import json
import logging
import time
from types import SimpleNamespace

import httpx
import pytest
from dataclasses import replace

from backend.core.api.app.routes.handlers.websocket_handlers import project_sandbox_key_grant_handler as handler
from backend.core.api.app.services import project_sandbox_service as svc
from backend.shared.providers import e2b_project_sandbox as provider
from backend.shared.providers.e2b_project_sandbox import ProjectSandboxError

SEALED = "SEALED-GRANT-SYNTHETIC-9f3a7c1d"


class FakePubSub:
    def __init__(self, redis):
        self.redis, self.queue, self.channels = redis, asyncio.Queue(), set()

    async def subscribe(self, channel):
        self.channels.add(channel)
        self.redis.subscribers.append((channel, self))

    async def unsubscribe(self, channel):
        self.channels.discard(channel)

    async def aclose(self):
        return None

    async def get_message(self, ignore_subscribe_messages=True, timeout=0.0):
        try:
            return await asyncio.wait_for(self.queue.get(), timeout)
        except asyncio.TimeoutError:
            return None


class FakeRedis:
    def __init__(self, store, device_answer=None):
        self.store, self.subscribers, self.published, self.device_answer = store, [], [], device_answer
        self.startup_locks = {}

    def lock(self, name, **kwargs):
        return self.startup_locks.setdefault(name, asyncio.Lock())

    def pubsub(self):
        return FakePubSub(self)

    async def publish(self, channel, message):
        self.published.append((channel, message))
        for name, sub in self.subscribers:
            if name == channel:
                sub.queue.put_nowait({"data": message})
        if channel.startswith("user_cache_events:") and self.device_answer:
            request = json.loads(message)["payload"]
            await self.publish(svc.key_grant_channel(request["request_id"]), json.dumps(self.device_answer))

    async def scan_iter(self, match):
        prefix = match.rstrip("*")
        for key in list(self.store):
            if key.startswith(prefix):
                yield key


class FakeCache:
    def __init__(self, device_answer=None):
        self.store, self.writes = {}, []
        self.redis = FakeRedis(self.store, device_answer)

    @property
    async def client(self):
        return self.redis

    async def get(self, key):
        value = self.store.get(key)
        return json.loads(value) if value else None

    async def set(self, key, value, ttl=None):
        self.writes.append((key, json.dumps(value)))
        self.store[key] = json.dumps(value)
        return True

    async def delete(self, key):
        return self.store.pop(key, None) is not None


class FakeProject:
    async def list_items(self, project_id, user_id, team_id=None):
        return [{"project_item_id": f"i{index}", "item_type": "embed",
                 "target_id_hash": hashlib.sha256(f"e{index}".encode()).hexdigest()} for index in (1, 2)]


@pytest.fixture
def world(monkeypatch):
    state = SimpleNamespace(created=0, killed=[], calls=[], has_key=False, hydrated=None, scoped=False,
                            running={}, charges=[], checkpoint_format=None, pq_key=None)

    def keys() -> dict:
        # An older sandbox has no X-Wing key; a hybrid one also sends `sandbox_pq_public_key`.
        return {"sandbox_public_key": "pk", **({"sandbox_pq_public_key": state.pq_key} if state.pq_key else {})}

    def daemon(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        body = json.loads(request.content) if request.content else None
        state.calls.append((path, body))
        if path == "/v1/hello":
            return httpx.Response(200, json={**keys(), "has_key": state.has_key, "hydrated": state.hydrated})
        if path == "/v1/checkpoint":
            return httpx.Response(200, json={"ciphertext": "YWFh" * 22})
        if path == "/v1/restore-manifest":
            return httpx.Response(200, json={"embed_ids": ["e1", "e2"], "loaded_versions": {"e1": 1, "e2": 1}})
        if path in {"/v1/restore", "/v1/restore-heads"}:
            return httpx.Response(200, json={"ok": True})
        if path == "/v1/key":
            state.has_key = True
            return httpx.Response(200, json={"ok": True})
        if path == "/v1/file-ids":
            if state.scoped:
                if body.get("target_path"):
                    return httpx.Response(200, json={"embed_ids": ["e1"], "scoped": True})
                return httpx.Response(200, json={"embed_ids": ["e2"], "scoped": False})
            return httpx.Response(200, json={"embed_ids": ["e1", "e2"]})
        if path == "/v1/sync-in":
            if state.scoped:
                return httpx.Response(200, json={"written": len(body["heads"]), "failed": []})
            return httpx.Response(200, json={"written": len(body["heads"]), "failed": [
                {"embed_id": "e2", "reason": "unknown_embed"}]})
        if path == "/v1/baseline":
            state.hydrated = True
        return httpx.Response(200, json={"files": 2})

    async def create(**kwargs):
        state.created += 1
        sandbox_id = f"sb{state.created}"
        state.running[sandbox_id] = time.time() - 3600
        conn = provider.ProjectSandboxConnection(sandbox_id, "host.example.org", "traffic", "bearer")
        state.has_key = False
        if state.created > 1:
            state.hydrated = False
        return conn, {**keys(), "has_key": False, "checkpoint_format": state.checkpoint_format}

    async def kill(sandbox_id, secrets_manager=None):
        state.killed.append(sandbox_id)
        state.running.pop(sandbox_id, None)
        return True

    async def listing(secrets_manager=None):
        return dict(state.running)

    async def head(**kwargs):
        return {"embed": {"embed_id": kwargs["embed_id"]}, "embed_keys": []}

    async def charge(payload, *, team_id, event_id):
        state.charges.append(payload)

    monkeypatch.setattr(provider, "create_project_sandbox", create)
    monkeypatch.setattr(provider, "kill_project_sandbox", kill)
    monkeypatch.setattr(provider, "list_project_sandbox_ids", listing)

    async def extend(sandbox_id, *, secrets_manager=None):
        return None

    monkeypatch.setattr(provider, "extend_idle", extend)
    state.head = head
    monkeypatch.setattr("backend.shared.python_utils.metered_author_billing.post_skill_charge", charge)
    state.transport = httpx.MockTransport(daemon)
    return state


def make_service(world, device_answer=None, wait=2.0):
    cache = FakeCache(device_answer)
    directus = SimpleNamespace(project=FakeProject())
    return svc.ProjectSandboxService(cache, directus, None, transport=world.transport, grant_wait_seconds=wait, head_loader=world.head), cache


KWARGS = dict(user_id="u1", chat_id="c1", project_id="p1", team_id=None)


# contract-test: direct surface=rest_api assertions=projects.sandbox.jobs,projects.keys.sandbox-sealed-handover
@pytest.mark.asyncio
async def test_ensure_ready_creates_requests_key_relays_syncs_and_baselines(world):
    service, cache = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    handle = await service.ensure_ready(**KWARGS)
    paths = [path for path, _ in world.calls]
    assert handle.sandbox_id == "sb1"
    assert paths[-4:] == ["/v1/key", "/v1/file-ids", "/v1/sync-in", "/v1/baseline"]
    assert dict(world.calls)["/v1/key"] == {"sealed_grant": SEALED}
    request = json.loads(next(m for c, m in cache.redis.published if c.startswith("user_cache_events:")))
    assert request["event_type"] == "send_project_sandbox_key_request"
    assert request["payload"]["expires_at"] > time.time()
    assert "sandbox_pq_public_key" not in request["payload"]
    # reuse: same live sandbox, no second create
    again = await service.ensure_ready(**KWARGS)
    assert again.sandbox_id == "sb1" and world.created == 1


# contract-test: supporting surface=rest_api assertions=projects.keys.sandbox-sealed-handover
@pytest.mark.asyncio
async def test_key_request_carries_the_sandbox_post_quantum_key_when_offered(world):
    world.pq_key = "pq-public-key"
    service, cache = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    await service.ensure_ready(**KWARGS)
    request = json.loads(next(m for c, m in cache.redis.published if c.startswith("user_cache_events:")))
    assert request["payload"]["sandbox_pq_public_key"] == "pq-public-key"
    assert request["payload"]["sandbox_public_key"] == "pk"


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs,projects.keys.sandbox-sealed-handover
@pytest.mark.asyncio
async def test_focus_prewarm_defers_keys_and_hydration_until_a_named_operation(world, monkeypatch):
    monkeypatch.setenv(provider.PROJECT_SANDBOX_TEMPLATE_ENV, "test-template")
    service, cache = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    await asyncio.gather(service.prewarm(**KWARGS), service.prewarm(**KWARGS))
    assert world.created == 1
    assert not world.calls and not cache.redis.published

    world.scoped = True
    handle = await service.ensure_ready(**KWARGS, target_path="notes/header.txt")
    assert handle.sandbox_id == "sb1"
    assert world.created == 1
    assert dict(world.calls)["/v1/file-ids"]["target_path"] == "notes/header.txt"
    assert [path for path, _ in world.calls].count("/v1/key") == 1
    assert "/v1/baseline" not in dict(world.calls)


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs,projects.sandbox.target-first
@pytest.mark.asyncio
async def test_prepared_hello_reuses_only_an_unchanged_warm_sandbox(world):
    service, cache = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    original = await service.ensure_ready(**KWARGS)
    world.calls.clear()
    attach_scope = {key: value for key, value in KWARGS.items() if key != "team_id"}

    prepared = await service.prepare_warm_attach(**attach_scope)
    assert prepared is not None
    assert [path for path, _ in world.calls] == ["/v1/hello"]
    reused = await service.ensure_ready(**KWARGS, prepared_attach=prepared)
    assert reused.sandbox_id == original.sandbox_id
    assert [path for path, _ in world.calls] == ["/v1/hello"]

    # A different operation touched the sandbox. Its old hello is unusable.
    world.calls.clear()
    record_key = svc.sandbox_record_key(KWARGS["user_id"], KWARGS["chat_id"], KWARGS["project_id"])
    current = await cache.get(record_key)
    current["last_active_at"] += 0.001
    await cache.set(record_key, current)
    await service.ensure_ready(**KWARGS, prepared_attach=prepared)
    assert [path for path, _ in world.calls] == ["/v1/hello"]


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs,projects.sandbox.target-first
@pytest.mark.asyncio
async def test_named_update_skips_the_manifest_only_for_the_warm_reads_exact_load(world):
    world.scoped = True
    world.hydrated = False
    service, _ = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    await service.ensure_ready(**KWARGS, target_path="notes/header.txt")
    attach_scope = {key: value for key, value in KWARGS.items() if key != "team_id"}
    stamp = svc.item_manifest_stamp(await FakeProject().list_items("p1", "u1"))

    async def update(path: str, loaded_stamp: str) -> tuple[list[str], bool]:
        prepared = await service.prepare_warm_attach(**attach_scope)
        loaded = replace(prepared, loaded_path="notes/header.txt", loaded_manifest_stamp=loaded_stamp)
        world.calls.clear()
        handle = await service.ensure_ready(**KWARGS, target_path=path, prepared_attach=loaded)
        return [call for call, _ in world.calls], handle.has_deferred_files

    # Same VM, same path, same item rows: no second manifest or file load.
    assert await update("notes/header.txt", stamp) == ([], True)
    # Another file, or item rows that changed since the warm read, sync as before.
    assert (await update("notes/other.txt", stamp))[0] == ["/v1/file-ids", "/v1/sync-in"]
    assert (await update("notes/header.txt", "changed-rows"))[0] == ["/v1/file-ids", "/v1/sync-in"]


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs,projects.sandbox.target-first
@pytest.mark.asyncio
async def test_early_warm_client_never_starts_or_regrants_an_unusable_sandbox(world):
    service, cache = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    scope = {key: value for key, value in KWARGS.items() if key != "team_id"}
    await service.ensure_ready(**KWARGS)
    attach = await service.prepare_warm_attach(**scope)
    assert attach is not None
    world.calls.clear()
    assert await service.warm_only_client(**scope, prepared=attach) is not None

    key = svc.sandbox_record_key(KWARGS["user_id"], KWARGS["chat_id"], KWARGS["project_id"])
    record = await cache.get(key)
    for change in ({"job_id": "superseded"}, {"startup_pending": True}, {"last_active_at": 1.0}):
        await cache.set(key, {**record, **change})
        assert await service.warm_only_client(**scope, prepared=attach) is None
    await cache.delete(key)
    assert await service.warm_only_client(**scope, prepared=attach) is None
    assert world.created == 1
    assert not world.calls


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs
@pytest.mark.asyncio
async def test_live_sandbox_does_not_renew_provider_lease_for_each_file_call(world, monkeypatch):
    service, _ = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    await service.ensure_ready(**KWARGS)
    clock = time.time()
    renewals = []

    async def extend(sandbox_id, *, secrets_manager=None):
        renewals.append(sandbox_id)

    monkeypatch.setattr(provider, "extend_idle", extend)
    await service.ensure_ready(**KWARGS)
    scope = {name: KWARGS[name] for name in ("user_id", "chat_id", "project_id")}
    await service.touch(**scope)
    assert renewals == []

    monkeypatch.setattr(time, "time", lambda: clock + svc.LEASE_RENEWAL_INTERVAL_SECONDS + 1)
    await service.touch(**scope)
    await service.touch(**scope)
    assert renewals == ["sb1"]


# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
@pytest.mark.asyncio
async def test_named_target_returns_before_full_sync(world):
    world.scoped = True
    world.hydrated = False
    service, _ = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    handle = await service.ensure_ready(**KWARGS, target_path="notes/header.txt")
    assert handle.has_deferred_files is True
    assert [path for path, _ in world.calls][-3:] == ["/v1/key", "/v1/file-ids", "/v1/sync-in"]
    synced = [body for path, body in world.calls if path == "/v1/sync-in"]
    assert [head["embed"]["embed_id"] for head in synced[0]["heads"]] == ["e1"]
    await service.ensure_ready(**KWARGS)
    assert [path for path, _ in world.calls][-3:] == ["/v1/file-ids", "/v1/sync-in", "/v1/baseline"]
    synced = [body for path, body in world.calls if path == "/v1/sync-in"]
    assert [head["embed"]["embed_id"] for head in synced[1]["heads"]] == ["e2"]
    assert world.created == 1


# contract-test: supporting surface=rest_api assertions=projects.sandbox.target-first
@pytest.mark.asyncio
async def test_background_sync_hydrates_only_current_sandbox_and_activation(world, monkeypatch):
    from backend.apps.ai.processing import project_sandbox_gate as gate
    from backend.core.api.app.services.project_write_authorization_service import ProjectWriteAuthorizationService

    world.scoped = True
    world.hydrated = False
    service, _ = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    handle = await service.ensure_ready(**KWARGS, target_path="notes/header.txt")
    focus = {"project_id": KWARGS["project_id"], "activation_id": "current"}

    async def active(*args, **kwargs):
        return focus

    async def allowed(*args, **kwargs):
        return True

    monkeypatch.setattr(ProjectWriteAuthorizationService, "get_active_focus", active)
    monkeypatch.setattr(gate, "sandbox_applies_to_project", allowed)
    scope = {key: value for key, value in KWARGS.items() if key != "team_id"}
    await service.hydrate_remaining(**scope, sandbox_id=handle.sandbox_id, activation_id="stale")
    await service.hydrate_remaining(**scope, sandbox_id="old-vm", activation_id="current")
    assert len([body for path, body in world.calls if path == "/v1/sync-in"]) == 1

    await service.hydrate_remaining(**scope, sandbox_id=handle.sandbox_id, activation_id="current")
    [first, remaining] = [body for path, body in world.calls if path == "/v1/sync-in"]
    assert [head["embed"]["embed_id"] for head in first["heads"]] == ["e1"]
    assert [head["embed"]["embed_id"] for head in remaining["heads"]] == ["e2"]
    assert remaining["keep_loaded"] is True
    assert world.hydrated and world.created == 1

# contract-test: direct surface=rest_api assertions=projects.sandbox.device-fallback
@pytest.mark.asyncio
async def test_no_grant_in_time_is_no_device_and_kills(world):
    service, _ = make_service(world, None, wait=0.6)
    with pytest.raises(svc.ProjectSandboxUnavailable) as err:
        await service.ensure_ready(**KWARGS)
    assert err.value.reason == "no_device" and world.killed == ["sb1"]


# contract-test: direct surface=rest_api assertions=projects.sandbox.lifetime,projects.sandbox.device-fallback
@pytest.mark.asyncio
async def test_decline_and_lifetime_limit(world):
    service, _ = make_service(world, {"kind": "decline", "reason": "expired"})
    with pytest.raises(svc.ProjectSandboxUnavailable) as err:
        await service.ensure_ready(**KWARGS)
    assert err.value.reason == "declined"
    with pytest.raises(ValueError):
        await service.ensure_ready(**KWARGS, max_lifetime_seconds=24 * 3600 + 1)


# contract-test: direct surface=rest_api assertions=projects.sandbox.jobs
@pytest.mark.asyncio
async def test_template_missing_is_clear(monkeypatch):
    monkeypatch.delenv(provider.PROJECT_SANDBOX_TEMPLATE_ENV, raising=False)
    with pytest.raises(ProjectSandboxError) as err:
        await provider.create_project_sandbox(project_id="p", job_id="j", chat_id="c")
    assert err.value.code == "template_missing"


# contract-test: direct surface=rest_api assertions=projects.sandbox.jobs
@pytest.mark.asyncio
async def test_client_raises_daemon_error_code():
    transport = httpx.MockTransport(lambda r: httpx.Response(409, json={"error": "binding_mismatch"}))
    client = provider.ProjectSandboxClient("https://h.example.org", "t", "b", transport=transport)
    with pytest.raises(ProjectSandboxError) as err:
        await client.call("/v1/key", {"sealed_grant": "x"})
    assert err.value.code == "binding_mismatch"


# contract-test: supporting surface=rest_api assertions=projects.sandbox.jobs
@pytest.mark.asyncio
async def test_daemon_connections_reuse_only_the_same_scope_and_keep_per_call_timeout(monkeypatch):
    make_client = httpx.AsyncClient
    clients = []
    observed = []

    def respond(request):
        observed.append((request.headers["Authorization"], request.extensions["timeout"]["read"]))
        return httpx.Response(200, json={"status": "ok"})

    def new_client():
        client = make_client(transport=httpx.MockTransport(respond))
        clients.append(client)
        return client

    monkeypatch.setattr(provider.httpx, "AsyncClient", new_client)
    first = provider.ProjectSandboxClient("https://sandbox.example.org", "proxy", "first")
    same = provider.ProjectSandboxClient("https://sandbox.example.org", "proxy", "first")
    other = provider.ProjectSandboxClient("https://sandbox.example.org", "proxy", "other")
    async with provider.project_daemon_connection_scope():
        await first.call("/v1/hello", timeout=10)
        await same.call("/v1/op", {"operation": "read_text"}, timeout=30)
        await other.call("/v1/hello", timeout=11)
        assert len(clients) == 2
        assert all(not client.is_closed for client in clients)
    assert all(client.is_closed for client in clients)
    assert observed == [("Bearer first", 10), ("Bearer first", 30), ("Bearer other", 11)]
    async with provider.project_daemon_connection_scope():
        await same.call("/v1/hello")
        assert len(clients) == 3


# contract-test: direct surface=rest_api assertions=projects.sandbox.lifetime
@pytest.mark.asyncio
async def test_reaper_kills_expired_and_orphaned_and_bills(world):
    service, cache = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    await service.ensure_ready(**KWARGS, max_lifetime_seconds=60)
    world.running["orphan"] = time.time() - 3600
    world.running["fresh"] = time.time()
    result = await svc.reap_project_sandboxes(cache, now=time.time() + 120)
    assert result["killed_expired"] == 1 and result["killed_orphaned"] == 1
    assert "sb1" in world.killed and "orphan" in world.killed and "fresh" not in world.killed
    assert world.charges and world.charges[0]["credits"] >= 1
    assert not [k for k in cache.store if k.startswith(svc.SANDBOX_RECORD_PREFIX)]


# contract-test: supporting surface=rest_api assertions=projects.sandbox.lifetime,projects.keys.sandbox-sealed-handover
@pytest.mark.asyncio
async def test_idle_checkpoint_restores_only_changed_heads_after_fresh_grant(world):
    world.checkpoint_format = 1
    world.scoped = True
    service, cache = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    stored = {}
    storage_read_started = asyncio.Event()

    async def put(**kwargs):
        assert kwargs["content_type"] == "application/json"
        stored[kwargs["file_key"]] = kwargs["content"]

    async def get(**kwargs):
        storage_read_started.set()
        return stored.get(kwargs["object_key"])

    async def delete(bucket, key):
        assert bucket == "workspace_history_archives"
        del stored[key]

    async def current_head_rows(collection, **kwargs):
        assert collection == "embeds"
        assert kwargs["params"]["fields"] == "embed_id,version_number,encryption_mode"
        return [{"embed_id": "e1", "version_number": 1, "encryption_mode": "client"},
                {"embed_id": "e2", "version_number": 2, "encryption_mode": "client"}]

    service._s3_service = SimpleNamespace(environment="development", upload_file=put, get_file=get, delete_file=delete)
    service.directus.get_items = current_head_rows
    original = await service.ensure_ready(**KWARGS, target_path="notes/header.txt")
    assert original.sandbox_id == "sb1"
    assert not stored

    idle_args = {key: value for key, value in KWARGS.items() if key != "team_id"}
    now = time.time() + svc.CHECKPOINT_IDLE_SECONDS + 1
    assert await service.checkpoint_idle(**idle_args, now=now)
    assert world.killed == ["sb1"]
    assert [json.loads(body) for body in stored.values()] == [{"ciphertext": "YWFh" * 22}]
    assert not [key for key in cache.store if key.startswith(svc.SANDBOX_RECORD_PREFIX)]

    create = service._create

    async def create_while_fetching(*args):
        await asyncio.wait_for(storage_read_started.wait(), 1)
        return await create(*args)

    service._create = create_while_fetching
    world.calls.clear()
    fresh = await service.ensure_ready(**KWARGS, target_path="notes/header.txt")
    assert fresh.sandbox_id == "sb2"
    assert [path for path, _ in world.calls] == [
        "/v1/key", "/v1/restore", "/v1/restore-manifest", "/v1/sync-in", "/v1/restore-heads", "/v1/baseline",
    ]
    assert [head["embed"]["embed_id"] for head in dict(world.calls)["/v1/sync-in"]["heads"]] == ["e2"]
    grants = [json.loads(body)["payload"] for channel, body in cache.redis.published if channel.startswith("user_cache_events:")]
    assert len(grants) == 2 and grants[0]["request_id"] != grants[1]["request_id"]
    assert [grant["sandbox_id"] for grant in grants] == ["sb1", "sb2"]

    # The archive has immutable object keys. A new bundle must replace only the pointer.
    scope = svc.checkpoint_scope(**idle_args)
    store = await service._checkpoint_store()
    old_key, = stored.keys()
    await store.put(scope, "YmJi" * 22)
    assert old_key not in stored and len(stored) == 1
    assert await store.get(scope) == "YmJi" * 22


# contract-test: direct surface=rest_api assertions=projects.keys.sandbox-sealed-handover
@pytest.mark.asyncio
async def test_key_safety_grant_never_stored_logged_or_traced(world, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG)
    service, cache = make_service(world, {"kind": "grant", "sealed_grant": SEALED})
    await service.ensure_ready(**KWARGS)
    await service.kill(user_id="u1", chat_id="c1", project_id="p1", reason="test")
    assert all(SEALED not in value for _, value in cache.writes)
    assert all(SEALED not in value for value in cache.store.values())
    assert all(SEALED not in message for channel, message in cache.redis.published
               if not channel.startswith(svc.KEY_GRANT_CHANNEL_PREFIX))
    assert SEALED not in caplog.text
    assert all(SEALED not in json.dumps(p) for p in world.charges)
    record = json.loads(cache.writes[0][1])
    assert set(record) == set(svc.RECORD_FIELDS)

    # the WS handler: forwards over pub/sub only, and gives the span helper no payload
    cache2 = FakeCache()
    await cache2.set(svc.KEY_REQUEST_PREFIX + "r1", {"user_id": "u1", "job_id": "j1"})
    spans = []
    monkeypatch.setattr(handler, "start_ws_handler_span", lambda *a: spans.append(a) or (None, None))
    sent = []
    manager = SimpleNamespace(send_personal_message=lambda *a: asyncio.sleep(0, sent.append(a)))
    await handler.handle_project_sandbox_key_answer(
        manager, cache2, "u1", "dev", {"request_id": "r1", "job_id": "j1", "sealed_grant": SEALED}, granted=True)
    assert [c for c, m in cache2.redis.published] == [svc.key_grant_channel("r1")]
    assert SEALED not in json.dumps(spans, default=str) and SEALED not in caplog.text
    assert all(SEALED not in value for _, value in cache2.writes)
    # foreign user is rejected and nothing is published
    cache2.redis.published.clear()
    await handler.handle_project_sandbox_key_answer(
        manager, cache2, "other", "dev", {"request_id": "r1", "job_id": "j1", "sealed_grant": SEALED}, granted=True)
    assert not cache2.redis.published and sent


class FakeDaemonCommands:
    def __init__(self, probe_stdout="CONFINED\n"):
        self.calls = []
        self.probe_stdout = probe_stdout

    async def run(self, command, **kwargs):
        self.calls.append((command, kwargs))
        return SimpleNamespace(stdout=self.probe_stdout if command == provider.ESCALATION_PROBE else "")

    def daemon_starts(self):
        return [kwargs for command, kwargs in self.calls if command == "openmates-sandbox-host serve"]


# contract-test: direct surface=rest_api assertions=projects.keys.sandbox-sealed-handover
@pytest.mark.asyncio
async def test_daemon_starts_as_root_with_chat_and_team_env(monkeypatch):
    monkeypatch.setenv(provider.PROJECT_SANDBOX_TEMPLATE_ENV, "tmpl")
    commands = FakeDaemonCommands()
    sandbox = SimpleNamespace(sandbox_id="sb9", commands=commands, get_host=lambda port: "h.example.org",
                              traffic_access_token="t")

    async def create(**kwargs):
        return sandbox

    async def key(_):
        return "k"

    async def hello(client):
        return {"sandbox_public_key": "pk"}

    import sys
    import types

    fake_e2b = types.SimpleNamespace(AsyncSandbox=types.SimpleNamespace(create=create))
    monkeypatch.setitem(sys.modules, "e2b", fake_e2b)
    monkeypatch.setattr(provider, "get_e2b_api_key_async", key)
    monkeypatch.setattr(provider, "_wait_for_hello", hello)
    await provider.create_project_sandbox(project_id="p1", job_id="j1", chat_id="c1", team_id="t1")
    # Hardening as root, then the escalation probe as `user`, then the daemon: in that order.
    assert [c for c, _ in commands.calls] == [
        provider.HARDEN_COMMAND, provider.ESCALATION_PROBE, "openmates-sandbox-host serve"]
    assert commands.calls[0][1]["user"] == "root" and commands.calls[1][1]["user"] == "user"
    kwargs = commands.daemon_starts()[0]
    assert kwargs["user"] == "root" and kwargs["background"] is True
    assert kwargs["envs"]["OMSH_CHAT_ID"] == "c1" and kwargs["envs"]["OMSH_TEAM_ID"] == "t1"
    await provider.create_project_sandbox(project_id="p1", job_id="j1", chat_id="c1")
    assert "OMSH_TEAM_ID" not in commands.daemon_starts()[1]["envs"]


# contract-test: direct surface=rest_api assertions=projects.sandbox.jobs
@pytest.mark.asyncio
async def test_create_waits_out_the_shared_sandbox_limit_but_not_other_errors(monkeypatch):
    """Recipe proof 22 Nov: the first file of a turn found no sandbox because the E2B account was at its limit."""
    monkeypatch.setenv(provider.PROJECT_SANDBOX_TEMPLATE_ENV, "tmpl")
    commands = FakeDaemonCommands()
    sandbox = SimpleNamespace(sandbox_id="sb9", commands=commands, get_host=lambda port: "h.example.org",
                              traffic_access_token="t")

    class RateLimited(Exception):
        pass

    class Refused(Exception):
        pass

    answers: list = [RateLimited(), RateLimited(), sandbox]
    sleeps: list[float] = []

    async def create(**kwargs):
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    async def key(_):
        return "k"

    async def hello(client):
        return {"sandbox_public_key": "pk"}

    async def no_sleep(seconds):
        sleeps.append(seconds)

    import sys
    import types

    monkeypatch.setitem(sys.modules, "e2b", types.SimpleNamespace(AsyncSandbox=types.SimpleNamespace(create=create)))
    monkeypatch.setattr(provider, "get_e2b_api_key_async", key)
    monkeypatch.setattr(provider, "_wait_for_hello", hello)
    monkeypatch.setattr(provider, "_sdk_errors", lambda: (RateLimited, Refused))
    monkeypatch.setattr(provider, "_is_rate_limit", lambda exc: isinstance(exc, RateLimited))
    monkeypatch.setattr(provider.asyncio, "sleep", no_sleep)
    connection, _ = await provider.create_project_sandbox(project_id="p1", job_id="j1", chat_id="c1")
    assert connection.sandbox_id == "sb9" and len(sleeps) == 2
    # Any other SDK error fails at once, and the limit is not waited out forever.
    answers[:] = [Refused()]
    with pytest.raises(ProjectSandboxError) as refused:
        await provider.create_project_sandbox(project_id="p1", job_id="j1", chat_id="c1")
    assert refused.value.code == "create_failed" and refused.value.detail == "Refused"
    answers[:] = [RateLimited()] * provider.CREATE_RATE_LIMIT_ATTEMPTS
    with pytest.raises(ProjectSandboxError):
        await provider.create_project_sandbox(project_id="p1", job_id="j1", chat_id="c1")


# contract-test: direct surface=rest_api assertions=projects.keys.sandbox-sealed-handover
@pytest.mark.asyncio
async def test_sandbox_where_user_can_still_become_root_is_killed_before_the_daemon(monkeypatch):
    monkeypatch.setenv(provider.PROJECT_SANDBOX_TEMPLATE_ENV, "tmpl")
    commands = FakeDaemonCommands(probe_stdout="ESCALATED\n")
    sandbox = SimpleNamespace(sandbox_id="sb9", commands=commands, get_host=lambda port: "h.example.org",
                              traffic_access_token="t")
    killed = []

    async def create(**kwargs):
        return sandbox

    async def key(_):
        return "k"

    async def kill(sandbox_id, **kwargs):
        killed.append(sandbox_id)

    import sys
    import types

    monkeypatch.setitem(sys.modules, "e2b", types.SimpleNamespace(AsyncSandbox=types.SimpleNamespace(create=create)))
    monkeypatch.setattr(provider, "get_e2b_api_key_async", key)
    monkeypatch.setattr(provider, "kill_project_sandbox", kill)
    monkeypatch.setattr(provider, "_sdk_errors", lambda: ())  # the fake e2b module has no exceptions
    with pytest.raises(provider.ProjectSandboxError) as refused:
        await provider.create_project_sandbox(project_id="p1", job_id="j1", chat_id="c1")
    assert refused.value.code == "escalation_possible" and killed == ["sb9"]
    assert commands.daemon_starts() == []


# contract-test: direct surface=rest_api assertions=projects.sandbox.device-fallback
@pytest.mark.asyncio
async def test_missing_e2b_key_is_a_sandbox_error_not_a_crash(monkeypatch):
    """No E2B key in Vault or env: creation fails with a sandbox error, so the caller keeps the device path."""
    monkeypatch.setenv(provider.PROJECT_SANDBOX_TEMPLATE_ENV, "tmpl")

    async def no_key(_):
        raise RuntimeError("E2B API key is not configured.")

    import sys
    import types

    monkeypatch.setitem(sys.modules, "e2b", types.SimpleNamespace(AsyncSandbox=types.SimpleNamespace()))
    monkeypatch.setattr(provider, "get_e2b_api_key_async", no_key)
    with pytest.raises(ProjectSandboxError) as err:
        await provider.create_project_sandbox(project_id="p1", job_id="j1", chat_id="c1")
    assert err.value.code == "api_key_unavailable"
    with pytest.raises(ProjectSandboxError) as err:
        await provider.kill_project_sandbox("sb1")
    assert err.value.code == "api_key_unavailable"
