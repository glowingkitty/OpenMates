"""The synchronous workflow store reads routed collections from the Rust items gateway (TASK-5733)."""
# contract-test-file: infrastructure
import json

import httpx
import pytest

from backend.core.api.app.services import data_layer_client
from backend.core.api.app.services.directus import items_gateway_routing
from backend.core.api.app.services.workflow_service import DirectusWorkflowRepository

TOKEN = "b" * 64
DIRECTUS_PLACEHOLDER = "c" * 64


def _store(requests):
    store = DirectusWorkflowRepository(base_url="http://cms:8055", token=DIRECTUS_PLACEHOLDER)

    def directus(request):
        requests.append(("directus", request))
        return httpx.Response(200, json={"data": [{"id": "from-directus"}]})

    store._client = httpx.Client(transport=httpx.MockTransport(directus))
    return store


def _gateway(monkeypatch, requests, collections="*", write_collections=""):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", collections)
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS", write_collections)

    def gateway(request):
        requests.append(("gateway", request))
        return httpx.Response(200, json={"data": [{"id": "from-rust"}]})

    client = httpx.Client(base_url="http://data:8073", headers={"Authorization": f"Bearer {TOKEN}"},
                          transport=httpx.MockTransport(gateway))
    monkeypatch.setattr(items_gateway_routing, "_sync_client", client)
    monkeypatch.setattr(items_gateway_routing, "_sync_write_client", client)


def test_routed_read_goes_to_the_gateway_without_a_directus_token(monkeypatch):
    requests = []
    _gateway(monkeypatch, requests)
    store = _store(requests)
    store._token = lambda: pytest.fail("a routed read must not log in to Directus")

    response = store._request("GET", "/items/workflow_runs", params={"filter[workflow_id][_eq]": "w1"})

    assert response.json() == {"data": [{"id": "from-rust"}]}
    (target, request), = requests
    assert target == "gateway"
    assert request.url.path == "/items/workflow_runs" and request.url.params["filter[workflow_id][_eq]"] == "w1"
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert request.headers["cache-control"] == "no-store"


def test_unrouted_collection_and_unlisted_writes_stay_on_directus(monkeypatch):
    requests = []
    _gateway(monkeypatch, requests, collections="chats")
    store = _store(requests)

    store._request("GET", "/items/workflow_runs")
    store._request("POST", "/items/workflow_runs", json={"id": "r1"})

    assert [target for target, _ in requests] == ["directus", "directus"]
    assert all(request.headers["authorization"] == f"Bearer {DIRECTUS_PLACEHOLDER}" for _, request in requests)


def test_listed_write_uses_the_write_client(monkeypatch):
    requests = []
    _gateway(monkeypatch, requests, write_collections="workflow_runs")
    store = _store(requests)
    store._token = lambda: pytest.fail("a routed write must not log in to Directus")

    store._request("PATCH", "/items/workflow_runs/r1", json={"status": "done"})

    (target, request), = requests
    assert target == "gateway" and request.method == "PATCH" and request.url.path == "/items/workflow_runs/r1"


def test_directus_backend_keeps_the_workflow_store_on_directus(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "directus")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_COLLECTIONS", "*")
    requests = []
    store = _store(requests)

    assert store._request("GET", "/items/workflows").json() == {"data": [{"id": "from-directus"}]}
    assert [target for target, _ in requests] == ["directus"]


def test_sync_client_fails_loudly_on_incomplete_configuration(monkeypatch):
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_URL", "http://data-layer:8073/")
    monkeypatch.delenv("OPENMATES_DATA_ITEMS_TOKEN", raising=False)
    with pytest.raises(ValueError, match="OPENMATES_DATA_ITEMS_TOKEN"):
        data_layer_client.create_sync_client("OPENMATES_DATA_ITEMS_BACKEND", "OPENMATES_DATA_ITEMS_TOKEN")
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_TOKEN", TOKEN)
    client = data_layer_client.create_sync_client("OPENMATES_DATA_ITEMS_BACKEND", "OPENMATES_DATA_ITEMS_TOKEN")
    assert isinstance(client, httpx.Client) and str(client.base_url) == "http://data-layer:8073/"


def test_assistant_transition_sends_owner_status_and_expiry_as_write_predicates(monkeypatch):
    from backend.core.api.app.services.workflow_assistant_service import DirectusWorkflowAssistantProposalRepository
    from backend.core.api.app.services.workflow_models import WorkflowAssistantProposalStatus

    requests = []
    monkeypatch.setenv("OPENMATES_DATA_ITEMS_BACKEND", "rust")
    monkeypatch.setenv("OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS", "workflow_assistant_proposals")
    owner_hash = "a" * 64
    repository = DirectusWorkflowAssistantProposalRepository(base_url="http://cms:8055")
    repository.get = lambda *_: {
        "proposal_id": "p1",
        "owner_hash": owner_hash,
        "action": "update",
        "risk_level": "elevated",
        "expires_at": 100,
        "encrypted_payload_ref": "parity-encrypted-proposal",
        "created_at": 10,
        "updated_at": 10,
    }
    repository._token = lambda: pytest.fail("the routed transition must not log in to Directus")

    def handle(request):
        requests.append(request)
        payload = json.loads(request.content)
        return httpx.Response(200, json={"data": [{"record_json": payload["data"]["record_json"]}]})

    try:
        with httpx.Client(base_url="http://data:8073", transport=httpx.MockTransport(handle),
                          headers={"Authorization": f"Bearer {TOKEN}"}) as writer:
            monkeypatch.setattr(items_gateway_routing, "_sync_write_client", writer)
            result = repository.transition(
                "p1", owner_hash, WorkflowAssistantProposalStatus.PENDING,
                WorkflowAssistantProposalStatus.EXECUTING, now=50, require_unexpired=True,
            )
    finally:
        repository._client.close()

    assert result["status"] == "executing"
    (request,) = requests
    assert request.method == "PATCH" and request.url.path == "/items/workflow_assistant_proposals"
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert json.loads(request.content)["query"] == {
        "filter": {"_and": [
            {"proposal_id": {"_eq": "p1"}},
            {"hashed_user_id": {"_eq": owner_hash}},
            {"status": {"_eq": "pending"}},
            {"expires_at": {"_gt": 50}},
        ]}, "limit": 1,
    }


def test_chat_delivery_reads_go_to_the_gateway_without_a_directus_login(monkeypatch):
    from backend.core.api.app.services.workflow_chat_delivery_service import DirectusWorkflowChatDeliveryRepository

    requests = []
    _gateway(monkeypatch, requests)
    repository = DirectusWorkflowChatDeliveryRepository(base_url="http://cms:8055", token=DIRECTUS_PLACEHOLDER)

    def directus(request):
        requests.append(("directus", request))
        return httpx.Response(200, json={"data": [{"id": "from-directus"}]})

    repository._client = httpx.Client(transport=httpx.MockTransport(directus))
    repository._token = lambda: pytest.fail("a routed delivery read must not log in to Directus")

    assert repository._get_items({"chat_id": {"_eq": "c1"}}) == [{"id": "from-rust"}]
    (target, request), = requests
    assert target == "gateway"
    assert request.url.path == "/items/workflow_chat_deliveries"
    assert request.headers["authorization"] == f"Bearer {TOKEN}"
    assert request.headers["cache-control"] == "no-store"


def test_unlisted_chat_delivery_writes_stay_on_directus(monkeypatch):
    from backend.core.api.app.services.workflow_chat_delivery_service import DirectusWorkflowChatDeliveryRepository

    requests = []
    _gateway(monkeypatch, requests, write_collections="chats")
    repository = DirectusWorkflowChatDeliveryRepository(base_url="http://cms:8055", token=DIRECTUS_PLACEHOLDER)

    def directus(request):
        requests.append(("directus", request))
        return httpx.Response(200, json={"data": {}})

    repository._client = httpx.Client(transport=httpx.MockTransport(directus))
    repository._patch_item("d1", {"status": "acknowledged"})
    (target, request), = requests
    assert target == "directus"
    assert request.headers["authorization"] == f"Bearer {DIRECTUS_PLACEHOLDER}"
