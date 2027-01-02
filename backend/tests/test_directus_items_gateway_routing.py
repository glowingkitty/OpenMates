"""Item operations route to Rust only when enabled, with separate service credentials."""
# contract-test-file: infrastructure
import json
from unittest.mock import AsyncMock

import httpx
import pytest

from backend.core.api.app.services.directus import account_profile_routing, items_gateway_routing
from backend.core.api.app.services.directus.api_methods import _make_api_request
from backend.core.api.app.services.directus.user.device_management import add_user_device_hash
from backend.core.api.app.services.directus.user.user_lookup import add_user_lookup_hash

TOKEN = "a" * 64


def _service():
    service = type("Service", (), {})()
    service.max_retries = 3
    service.base_url = "http://cms:8055"
    service.ensure_auth_token = AsyncMock(return_value="directus-token")
    return service


def _gateway(monkeypatch, collections, requests):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", collections)

    def handle(request):
        requests.append(request)
        return httpx.Response(200, json={"data": []})

    client = httpx.AsyncClient(
        base_url="http://data:8073",
        headers={"Authorization": f"Bearer {TOKEN}"},
        transport=httpx.MockTransport(handle),
    )
    monkeypatch.setattr(items_gateway_routing, "_client", client)
    return client


async def _directus_request(service, method, url, monkeypatch, **kwargs):
    seen = []

    def handle(request):
        seen.append(request)
        return httpx.Response(200, json={"data": []})

    async with httpx.AsyncClient(transport=httpx.MockTransport(handle)) as client:
        service._client = client
        await _make_api_request(service, method, url, **kwargs)
    return seen


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["GET", "SEARCH"])
async def test_enabled_collection_read_goes_to_gateway_with_service_token(monkeypatch, method):
    gateway_requests = []
    client = _gateway(monkeypatch, "embeds", gateway_requests)
    service = _service()
    seen = await _directus_request(
        service, method, "http://cms:8055/items/embeds/abc",
        monkeypatch, headers={"Authorization": "Bearer directus-admin"}, params={"fields": "id"},
    )
    await client.aclose()
    assert seen == []
    assert len(gateway_requests) == 1
    request = gateway_requests[0]
    assert str(request.url) == "http://data:8073/items/embeds/abc?fields=id"
    assert request.headers["Authorization"] == f"Bearer {TOKEN}"
    service.ensure_auth_token.assert_not_awaited()


@pytest.mark.asyncio
async def test_users_read_routes_through_directus_users_entry(monkeypatch):
    gateway_requests = []
    client = _gateway(monkeypatch, "directus_users", gateway_requests)
    await _directus_request(_service(), "GET", "http://cms:8055/users", monkeypatch)
    await client.aclose()
    assert [r.url.path for r in gateway_requests] == ["/users"]


@pytest.mark.asyncio
async def test_profile_writes_use_the_scoped_transport_and_keep_mixed_updates_together(monkeypatch):
    profile_requests = []
    service = _service()
    account_id = "7e46f644-197d-40c3-85cb-1cd279a21098"
    url = f"{service.base_url}/users/{account_id}"

    def handle(request):
        profile_requests.append(request)
        return httpx.Response(503)

    async with httpx.AsyncClient(
        base_url="http://data:8073",
        headers={"Authorization": f"Bearer {TOKEN}"},
        transport=httpx.MockTransport(handle),
    ) as profile:
        service._account_profile_client = profile
        seen = await _directus_request(
            service, "PATCH", url, monkeypatch, account_profile_write=True, json={"darkmode": True},
        )
        assert seen == []
        assert [request.url.path for request in profile_requests] == [f"/internal/v1/account-profiles/{account_id}"]
        service.ensure_auth_token.assert_not_awaited()

        mixed = await _directus_request(
            service, "PATCH", url, monkeypatch, account_profile_write=True,
            json={"darkmode": True, "encrypted_credit_balance": "fixture-value"},
        )
        assert [str(request.url) for request in mixed] == [url]
        assert len(profile_requests) == 1
        service.ensure_auth_token.assert_awaited_once()


@pytest.mark.asyncio
async def test_native_reads_and_worker_startup_need_no_cms_credentials(monkeypatch):
    service = _service()
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", "chats")
    await items_gateway_routing.prefetch_legacy_credentials(service)
    assert await items_gateway_routing.legacy_read_headers(
        service, f"{service.base_url}/items/chats", admin_required=True,
    ) == {}
    service.ensure_auth_token.assert_not_awaited()

    assert await items_gateway_routing.legacy_read_headers(
        service, f"{service.base_url}/items/embeds", admin_required=True,
    ) == {"Authorization": "Bearer directus-token"}
    service.ensure_auth_token.assert_awaited_once_with(admin_required=True)
    service.ensure_auth_token.reset_mock()
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "directus")
    await items_gateway_routing.prefetch_legacy_credentials(service)
    service.ensure_auth_token.assert_awaited_once_with()


@pytest.mark.asyncio
async def test_device_and_lookup_helpers_use_the_scoped_security_writer(monkeypatch):
    seen = []
    account = "7e46f644-197d-40c3-85cb-1cd279a21098"
    service = _service()
    service._make_api_request = _make_api_request.__get__(service)
    service.cache = type("Cache", (), {
        "get_user_by_id": AsyncMock(return_value={"connected_devices": "[]"}),
        "update_user": AsyncMock(return_value=True),
    })()
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", "directus_users")

    def handle(request):
        seen.append((request.url.path, json.loads(request.content)))
        return httpx.Response(204)

    def lookup(_request):
        return httpx.Response(200, json={"data": {"lookup_hashes": []}})

    async with (
        httpx.AsyncClient(base_url="http://data:8073", transport=httpx.MockTransport(lookup)) as reader,
        httpx.AsyncClient(base_url="http://data:8073", transport=httpx.MockTransport(handle)) as writer,
    ):
        monkeypatch.setattr(items_gateway_routing, "_client", reader)
        service._account_security_client = writer
        assert (await add_user_device_hash(service, account, "fixture-device"))[0]
        assert (await add_user_lookup_hash(service, account, "fixture-lookup"))[0]
    assert [path for path, _ in seen] == [f"/internal/v1/account-security-metadata/{account}"] * 2
    assert json.loads(seen[0][1]["connected_devices"])[0]["hash"] == "fixture-device"
    assert seen[1][1] == {"lookup_hashes": ["fixture-lookup"]}
    service.ensure_auth_token.assert_not_awaited()


@pytest.mark.asyncio
@pytest.mark.parametrize(
    "method,url",
    [
        ("GET", "http://cms:8055/items/chats"),
        ("POST", "http://cms:8055/items/embeds"),
        ("PATCH", "http://cms:8055/items/embeds/abc"),
        ("GET", "http://cms:8055/roles"),
        ("GET", "http://cms:8055/server/ping"),
    ],
)
async def test_other_requests_stay_on_directus(monkeypatch, method, url):
    gateway_requests = []
    client = _gateway(monkeypatch, "embeds", gateway_requests)
    seen = await _directus_request(_service(), method, url, monkeypatch, headers={"Authorization": "Bearer x"})
    await client.aclose()
    assert gateway_requests == []
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_default_backend_never_uses_gateway(monkeypatch):
    monkeypatch.delenv("OPENMATES_DATA_ITEMS_BACKEND", raising=False)
    seen = await _directus_request(_service(), "GET", "http://cms:8055/items/embeds", monkeypatch,
                                   headers={"Authorization": "Bearer x"})
    assert len(seen) == 1


@pytest.mark.asyncio
async def test_wildcard_routes_every_item_collection(monkeypatch):
    gateway_requests = []
    client = _gateway(monkeypatch, "*", gateway_requests)
    await _directus_request(_service(), "GET", "http://cms:8055/items/chats", monkeypatch)
    await client.aclose()
    assert len(gateway_requests) == 1


@pytest.mark.asyncio
async def test_gateway_failure_is_returned_not_retried_against_directus(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", "embeds")
    client = httpx.AsyncClient(base_url="http://data:8073",
                               transport=httpx.MockTransport(lambda r: httpx.Response(403, json={"errors": []})))
    monkeypatch.setattr(items_gateway_routing, "_client", client)
    service = _service()
    seen = await _directus_request(service, "GET", "http://cms:8055/items/embeds", monkeypatch)
    await client.aclose()
    assert seen == []


WRITE_TOKEN = "b" * 64


def _write_gateway(monkeypatch, write_collections, requests, status=200):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", "*")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS", write_collections)

    def handle(request):
        requests.append(request)
        return httpx.Response(status, json={"data": {"id": "x"}})

    client = httpx.AsyncClient(
        base_url="http://data:8073",
        headers={"Authorization": f"Bearer {WRITE_TOKEN}"},
        transport=httpx.MockTransport(handle),
    )
    monkeypatch.setattr(items_gateway_routing, "_write_client", client)
    return client


@pytest.mark.asyncio
@pytest.mark.parametrize("method", ["POST", "PATCH", "DELETE"])
async def test_listed_collection_write_goes_to_gateway_with_write_token(monkeypatch, method):
    gateway_requests = []
    client = _write_gateway(monkeypatch, "chats,messages", gateway_requests)
    seen = await _directus_request(
        _service(), method, "http://cms:8055/items/chats/abc",
        monkeypatch, headers={"Authorization": "Bearer directus-admin"}, json={"title": "t"},
    )
    await client.aclose()

    assert seen == []
    assert len(gateway_requests) == 1
    request = gateway_requests[0]
    assert request.method == method
    assert request.url.path == "/items/chats/abc"
    assert request.headers["authorization"] == f"Bearer {WRITE_TOKEN}"


@pytest.mark.asyncio
async def test_unlisted_collection_write_stays_on_directus(monkeypatch):
    gateway_requests = []
    client = _write_gateway(monkeypatch, "chats", gateway_requests)
    seen = await _directus_request(
        _service(), "POST", "http://cms:8055/items/invoices", monkeypatch, json={"a": 1},
    )
    await client.aclose()

    assert gateway_requests == []
    assert [request.url.path for request in seen] == ["/items/invoices"]


@pytest.mark.asyncio
async def test_billing_write_has_its_own_switch_and_never_uses_cms_on_error(monkeypatch):
    from backend.core.api.app.services.directus import billing_gateway_routing

    requests = []

    def billing_request(request):
        requests.append(request)
        return httpx.Response(503, json={"errors": []})

    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "directus")
    monkeypatch.setenv("OPENMATES_BILLING_ITEMS_BACKEND", "rust")
    async with httpx.AsyncClient(
        base_url="http://data:8073",
        headers={"Authorization": "Bearer isolated-billing-workload"},
        transport=httpx.MockTransport(billing_request),
    ) as writer:
        monkeypatch.setattr(billing_gateway_routing, "async_writer", lambda: writer)
        service = _service()
        url = f"{service.base_url}/items/invoices/invoice-id?fields=id"
        request = {"json": {"encrypted_amount": "fixture:opaque"}}
        seen = await _directus_request(service, "PATCH", url, monkeypatch, **request)
        assert seen == []
        service.ensure_auth_token.assert_not_awaited()
        (sent,) = requests
        assert sent.url.path == "/internal/v1/billing-items/invoices/invoice-id"
        assert sent.url.query == b"fields=id"
        assert sent.headers["authorization"] == "Bearer isolated-billing-workload"

        monkeypatch.setenv("OPENMATES_BILLING_ITEMS_BACKEND", "directus")
        seen = await _directus_request(service, "PATCH", url, monkeypatch, **request)
        assert [request.url.path for request in seen] == ["/items/invoices/invoice-id"]
        assert len(requests) == 1


@pytest.mark.asyncio
@pytest.mark.parametrize(("status", "expected"), [(204, True), (503, False)])
async def test_bulk_delete_uses_the_workflow_writer_without_retry(monkeypatch, status, expected):
    from backend.core.api.app.services.directus.directus import DirectusService

    requests = []
    client = _write_gateway(monkeypatch, "messages", requests, status=status)
    monkeypatch.setenv("OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS", "workflow_encrypted_blobs")
    service = _service()
    async with client:
        assert await DirectusService.bulk_delete_items(service, "workflow_encrypted_blobs", ["b1", "b2"]) is expected
    service.ensure_auth_token.assert_not_awaited()
    (request,) = requests
    assert request.method == "DELETE"
    assert request.url.path == "/items/workflow_encrypted_blobs"
    assert request.headers["authorization"] == f"Bearer {WRITE_TOKEN}"
    assert json.loads(request.content) == {"keys": ["b1", "b2"]}

    monkeypatch.setenv("OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS", "")
    assert not items_gateway_routing.routes_to_gateway_write(
        "DELETE", "http://cms:8055/items/workflow_encrypted_blobs", service.base_url,
    )
    assert items_gateway_routing.routes_to_gateway_write(
        "DELETE", "http://cms:8055/items/messages", service.base_url,
    )


@pytest.mark.asyncio
async def test_admin_required_workflow_update_uses_only_the_workload_credential(monkeypatch):
    from backend.core.api.app.services.directus.directus import DirectusService

    requests = []
    client = _write_gateway(monkeypatch, "", requests)
    monkeypatch.setenv("OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS", "workflow_chat_notifications")
    service = _service()
    service._make_api_request = _make_api_request.__get__(service)

    async with client:
        result = await DirectusService.update_item(
            service, "workflow_chat_notifications", "n1", {"push_state": "sent"}, admin_required=True,
        )

    assert result == {"id": "x"}
    service.ensure_auth_token.assert_not_awaited()
    (request,) = requests
    assert request.method == "PATCH"
    assert request.url.path == "/items/workflow_chat_notifications/n1"
    assert request.headers["authorization"] == f"Bearer {WRITE_TOKEN}"


@pytest.mark.asyncio
async def test_conditional_rust_write_keeps_scope_predicates_in_the_mutation(monkeypatch):
    from backend.core.api.app.services.directus.directus import DirectusService

    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS", "user_chat_preferences")
    service = _service()
    service._make_api_request = AsyncMock(return_value=httpx.Response(200, json={"data": []}))

    result = await DirectusService.update_item_if_version(
        service, "user_chat_preferences", "p1", {"preference_v": 3}, 2,
        version_field="preference_v", owner_hash_field="hashed_user_id", owner_hash="a" * 64,
        extra_filters={"encrypted_selected_ai_model": None}, admin_required=True,
    )

    assert result is None
    service.ensure_auth_token.assert_not_awaited()
    assert service._make_api_request.await_args.kwargs["json"] == {
        "query": {"filter": {"_and": [
            {"id": {"_eq": "p1"}},
            {"preference_v": {"_eq": 2}},
            {"hashed_user_id": {"_eq": "a" * 64}},
            {"encrypted_selected_ai_model": {"_null": True}},
        ]}, "limit": 1},
        "data": {"preference_v": 3},
    }


def test_wildcard_write_list_and_users_never_route(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS", "*,directus_users")

    assert not items_gateway_routing.routes_to_gateway_write("POST", "http://cms:8055/items/chats", "http://cms:8055")
    assert not items_gateway_routing.routes_to_gateway_write("PATCH", "http://cms:8055/users/abc", "http://cms:8055")


def test_write_switch_off_keeps_directus(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "directus")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS", "chats")

    assert not items_gateway_routing.routes_to_gateway_write("DELETE", "http://cms:8055/items/chats/a", "http://cms:8055")


@pytest.mark.asyncio
async def test_gateway_write_error_is_not_retried_or_redirected_to_directus(monkeypatch):
    gateway_requests = []
    client = _write_gateway(monkeypatch, "chats", gateway_requests, status=503)
    service = _service()
    seen = await _directus_request(service, "POST", "http://cms:8055/items/chats", monkeypatch, json={})
    await client.aclose()

    assert seen == []
    assert len(gateway_requests) == 1


_ACCOUNT = "123e4567-e89b-12d3-a456-426614174000"
_ORIGIN = "http://cms:8055"


@pytest.mark.parametrize(
    "payload,expected",
    [
        ({"language": "de"}, "profile"),
        ({"last_opened": "/chats/x"}, "settings"),
        ({"language": "de", "storage_used_bytes": 1}, "settings"),
        ({"push_notification_preferences": {}, "default_ai_model_simple": "m"}, "settings"),
        ({"encrypted_tfa_secret": "x", "language": "de"}, "security"),
        ({"encrypted_tfa_secret": "x", "last_opened": "/chats/x"}, "security"),
        ({"encrypted_tfa_secret": "x", "last_opened": "/chats/x", "tfa_last_used": 1}, "security"),
        ({"backup_reminder_interval_days": 7, "encrypted_notification_email": "x"}, "security"),
        ({"consent_recovery_key_stored_timestamp": "t", "credential_lookup_hashes": [], "last_opened": "x",
          "lookup_hashes": []}, "security"),
        ({"consent_mates_default_settings": "t", "default_app_skill_models": {}}, "settings"),
        ({"encrypted_tfa_secret": "x", "tfa_enabled": False, "last_opened": "x"}, None),
        ({"status": "suspended"}, "safety"),
        ({"status": "suspended", "safety_decision": {"stage": "s"}, "last_opened": "x"}, "safety"),
        ({"safety_suspension_state": "none", "safety_suspended_until": None}, "safety"),
        ({"status": "active"}, None),
        ({"status": ["suspended"]}, None),
        ({"status": "suspended", "password": "x"}, None),
        ({"status": "suspended", "encrypted_credit_balance": "x"}, None),
        ({"safety_decision": None, "vault_key_id": "x"}, None),
        ({"last_opened": "/chats/x", "status": "active"}, None),
        ({"last_opened": "/chats/x", "encrypted_credit_balance": "x"}, "billing"),
        ({"encrypted_credit_balance": "x", "language": "de"}, "billing"),
        ({"encrypted_credit_balance": "x", "password": "x"}, None),
        ({"encrypted_credit_balance": "x", "encrypted_tfa_secret": "x"}, None),
        ({"is_admin": True}, None),
        ({}, None),
        ({"email": "e", "password": "p", "hashed_email": "h", "encrypted_email_address": "x",
          "encrypted_email_with_master_key": "y"}, "credentials"),
        ({"vault_key_id": None}, "credentials"),
        ({"vault_key_id": "key"}, None),
        ({"email": "e", "language": "de"}, None),
        ({"password": "p", "is_admin": True}, None),
    ],
)
def test_account_patch_routes_to_narrowest_writer(payload, expected):
    clients = {name: object() for name in ("profile", "security", "settings", "billing", "safety", "credentials")}
    gateway = account_profile_routing.resolve(
        clients["profile"], f"{_ORIGIN}/users/{_ACCOUNT}", _ORIGIN, payload,
        security_client=clients["security"], settings_client=clients["settings"],
        billing_client=clients["billing"], safety_client=clients["safety"],
        credentials_client=clients["credentials"],
    )
    if expected is None:
        assert gateway is None
    else:
        assert gateway is not None and gateway[0] is clients[expected]


def test_settings_fields_stay_on_cms_without_settings_writer():
    assert account_profile_routing.resolve(
        object(), f"{_ORIGIN}/users/{_ACCOUNT}", _ORIGIN, {"last_opened": "/chats/x"},
    ) is None
    gateway = account_profile_routing.resolve(
        object(), f"{_ORIGIN}/users/{_ACCOUNT}", _ORIGIN, {"last_opened": "/chats/x"}, settings_client=object(),
    )
    assert gateway is not None and gateway[1] == f"/internal/v1/account-settings/{_ACCOUNT}"


class _CacheStub:
    USER_KEY_PREFIX = "user:"
    USER_TTL = 60

    def __init__(self):
        self.values = {}

    async def get(self, key):
        return self.values.get(key)

    async def set(self, key, value, ttl=None):
        self.values[key] = value

    async def delete(self, key):
        self.values.pop(key, None)


class _AccountWriterStub:
    base_url = "http://cms"
    _account_profile_client = object()

    def __init__(self):
        self.cache = _CacheStub()
        self.sent = []

    async def _make_api_request(self, method, url, json=None, **_routing):
        self.sent.append(json)
        return httpx.Response(204)


@pytest.mark.asyncio
async def test_update_user_keeps_cache_only_flags_out_of_the_account_write():
    from backend.core.api.app.services.directus.user.update_user import update_user

    service = _AccountWriterStub()
    assert await update_user(service, "u1", {"encrypted_tfa_secret": "OMI.x", "tfa_enabled": True})
    assert service.sent == [{"encrypted_tfa_secret": "OMI.x"}]
    assert service.cache.values["user:u1"]["tfa_enabled"] is True

    assert await update_user(service, "u1", {"tfa_enabled": False})
    assert service.sent == [{"encrypted_tfa_secret": "OMI.x"}]
    assert service.cache.values["user:u1"]["tfa_enabled"] is False


def test_invoice_ciphertext_versions_use_the_billing_writer(monkeypatch):
    from backend.core.api.app.services.directus import billing_gateway_routing

    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_BILLING_ITEMS_BACKEND", "rust")
    assert billing_gateway_routing.selects("invoice_ciphertext_versions")
    assert billing_gateway_routing.relative_path("/items/invoice_ciphertext_versions") == (
        "/internal/v1/billing-items/invoice_ciphertext_versions"
    )
    monkeypatch.setenv("OPENMATES_BILLING_ITEMS_BACKEND", "directus")
    assert not billing_gateway_routing.selects("invoice_ciphertext_versions")


class _DeleteWriterStub:
    base_url = "http://cms"
    admin_token = "admin"
    cache = None

    def __init__(self, writer):
        self._account_deletion_client = writer
        self.ensure_auth_token = AsyncMock(return_value="admin")


@pytest.mark.asyncio
async def test_delete_user_uses_rust_writer_only_when_enabled(monkeypatch):
    import importlib

    # The user package re-exports the delete_user function under the module's name.
    module = importlib.import_module("backend.core.api.app.services.directus.user.delete_user")

    monkeypatch.setattr("backend.core.api.app.services.compliance.ComplianceService.log_account_deletion",
                        lambda *_a, **_k: None)
    monkeypatch.setattr("backend.core.api.app.services.project_warm_rights_epoch.bump_user_rights",
                        AsyncMock())
    seen = []

    def handle(request):
        seen.append((request.method, request.url.path))
        return httpx.Response(204)

    writer = httpx.AsyncClient(base_url="http://data:8073", transport=httpx.MockTransport(handle))
    service = _DeleteWriterStub(writer)
    assert await module.delete_user(service, "u1")
    assert seen == [("DELETE", "/internal/v1/account-deletion/u1")]
    service.ensure_auth_token.assert_not_awaited()

    directus_seen = []

    class _Session:
        def __init__(self, *_a, **_k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_exc):
            return False

        def delete(self, url, headers=None):
            directus_seen.append(url)
            return _Response()

    class _Response:
        status = 204

        async def __aenter__(self):
            return self

        async def __aexit__(self, *_exc):
            return False

    monkeypatch.setattr(module.aiohttp, "ClientSession", _Session)
    service = _DeleteWriterStub(None)
    assert await module.delete_user(service, "u2")
    assert directus_seen == ["http://cms/users/u2"]
    assert seen == [("DELETE", "/internal/v1/account-deletion/u1")]


@pytest.mark.asyncio
async def test_rust_mode_skips_cms_credentials_for_prefetch_and_gateway_reads(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", "*")
    service = _service()
    await items_gateway_routing.prefetch_legacy_credentials(service)
    headers = await items_gateway_routing.legacy_read_headers(
        service, f"{service.base_url}/users", admin_required=True,
    )
    assert headers == {}
    service.ensure_auth_token.assert_not_called()


@pytest.mark.asyncio
async def test_directus_mode_still_prefetches_and_attaches_the_cms_credential(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "directus")
    service = _service()
    await items_gateway_routing.prefetch_legacy_credentials(service)
    headers = await items_gateway_routing.legacy_read_headers(
        service, f"{service.base_url}/users", admin_required=True,
    )
    assert headers == {"Authorization": "Bearer directus-token"}
    assert service.ensure_auth_token.await_count == 2


@pytest.mark.asyncio
async def test_directus_mode_keeps_legacy_credentials_and_bearer_reads(monkeypatch):
    """Switch unset (a release that stays on Directus): startup prefetch and reads behave as before."""
    monkeypatch.delenv("OPENMATES_DATA_ITEMS_BACKEND", raising=False)
    monkeypatch.delenv("OPENMATES_DATA_ITEMS_COLLECTIONS", raising=False)
    service = _service()
    await items_gateway_routing.prefetch_legacy_credentials(service)
    service.ensure_auth_token.assert_awaited_once_with()
    headers = await items_gateway_routing.legacy_read_headers(
        service, "http://cms:8055/items/chats", admin_required=False
    )
    assert headers == {"Authorization": "Bearer directus-token"}
