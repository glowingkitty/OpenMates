"""Workflow repositories share one Directus admin login instead of one per instance."""
from __future__ import annotations

import httpx
import pytest

from backend.core.api.app.services.directus import sync_admin_token
from backend.core.api.app.services.workflow_assistant_service import DirectusWorkflowAssistantProposalRepository
from backend.core.api.app.services.workflow_chat_delivery_service import DirectusWorkflowChatDeliveryRepository
from backend.core.api.app.services.workflow_service import DirectusWorkflowRepository
from backend.tests.directus_sync_token_fakes import reset_shared_token

ADMIN_EMAIL = "admin@example.test"
ADMIN_SECRET = "test-" + "secret"
STALE_STATIC = "stale-" + "static"


class FakeDirectus:
    """Directus answering item reads for one valid token and issuing it on login."""

    def __init__(self, valid: str = "fresh-token") -> None:
        self.valid = valid
        self.logins = 0
        self.seen: list[str | None] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        if request.url.path == "/auth/login":
            self.logins += 1
            return httpx.Response(200, json={"data": {"access_token": self.valid}})
        self.seen.append(request.headers.get("Authorization"))
        if request.headers.get("Authorization") != f"Bearer {self.valid}":
            return httpx.Response(401, json={"errors": [{"extensions": {"code": "INVALID_CREDENTIALS"}}]})
        return httpx.Response(200, json={"data": []})


def _repository(kind, directus: FakeDirectus, token: str | None = None):
    repository = kind(base_url="http://cms.example", token=token)
    repository.token = token
    repository.admin_email = ADMIN_EMAIL
    repository.admin_password = ADMIN_SECRET
    repository._client.close()
    repository._client = httpx.Client(transport=httpx.MockTransport(directus.handle))
    return repository


def _read(repository) -> None:
    if isinstance(repository, DirectusWorkflowRepository):
        repository._get_items("workflow_runs", {})
    else:
        repository._get_items({})


KINDS = [DirectusWorkflowRepository, DirectusWorkflowChatDeliveryRepository, DirectusWorkflowAssistantProposalRepository]


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible
def test_new_repository_instances_share_one_admin_login(monkeypatch):
    cache = reset_shared_token(monkeypatch)
    directus = FakeDirectus()
    repositories = [_repository(kind, directus) for kind in KINDS for _ in range(3)]
    try:
        for repository in repositories:
            _read(repository)
    finally:
        for repository in repositories:
            repository._client.close()
    assert directus.logins == 1
    assert cache.values[sync_admin_token.CACHE_KEY] == "fresh-token"
    assert cache.ttls[sync_admin_token.CACHE_KEY] == sync_admin_token._TOKEN_TTL_SECONDS


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible
def test_token_cached_by_the_async_service_is_used_without_a_login(monkeypatch):
    cache = reset_shared_token(monkeypatch)
    cache.values[sync_admin_token.CACHE_KEY] = b"fresh-token"
    directus = FakeDirectus()
    repository = _repository(DirectusWorkflowRepository, directus)
    try:
        _read(repository)
    finally:
        repository._client.close()
    assert directus.logins == 0
    assert directus.seen == ["Bearer fresh-token"]


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible
@pytest.mark.parametrize("kind", KINDS)
def test_a_rejected_static_token_is_not_sent_again_by_new_instances(monkeypatch, kind):
    reset_shared_token(monkeypatch)
    directus = FakeDirectus()
    first = _repository(kind, directus, token=STALE_STATIC)
    second = _repository(kind, directus, token=STALE_STATIC)
    try:
        _read(first)
        _read(second)
    finally:
        first._client.close()
        second._client.close()
    assert directus.seen == [f"Bearer {STALE_STATIC}", "Bearer fresh-token", "Bearer fresh-token"]
    assert directus.logins == 1


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible
def test_an_expired_shared_token_is_replaced_for_everyone(monkeypatch):
    cache = reset_shared_token(monkeypatch)
    cache.values[sync_admin_token.CACHE_KEY] = "expired-token"
    directus = FakeDirectus()
    repository = _repository(DirectusWorkflowChatDeliveryRepository, directus)
    try:
        _read(repository)
    finally:
        repository._client.close()
    assert directus.seen == ["Bearer expired-token", "Bearer fresh-token"]
    assert directus.logins == 1
    assert cache.values[sync_admin_token.CACHE_KEY] == "fresh-token"
