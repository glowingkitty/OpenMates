"""Verify the timing-only request contract and the first-party consent gate."""

from types import SimpleNamespace
from unittest.mock import AsyncMock, MagicMock

import pytest
from fastapi import FastAPI, HTTPException, Request
from fastapi.testclient import TestClient

from backend.core.api.app.routes import apple_startup_timings as pilot

PAYLOAD = {"timings": [{"step": "cached-profile-ready", "elapsed_ms": 42}]}
PATH = "/v1/settings/apple-startup-timings"


@pytest.fixture
def api(monkeypatch):
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    app = FastAPI()
    app.include_router(pilot.router)
    redis = MagicMock()
    pipe = MagicMock()
    redis.pipeline.return_value.__aenter__.return_value = pipe
    pipe.get.return_value = pipe
    pipe.ttl.return_value = pipe
    pipe.execute = AsyncMock(return_value=[b"pilot-owner", 300])
    redis.eval = AsyncMock(return_value=1)

    def authenticate(request: Request):
        account = request.headers.get("test-account")
        if not account:
            raise HTTPException(status_code=401)
        return SimpleNamespace(id=account)

    async def cache():
        return redis

    app.dependency_overrides[pilot.get_current_user] = authenticate
    app.dependency_overrides[pilot.get_cache_service] = lambda: SimpleNamespace(client=cache())
    return TestClient(app), redis, pipe


# contract-test: supporting surface=rest_api assertions=issue-reporting.logs.apple-startup-pilot
def test_only_consented_development_account_can_submit_or_read_lease(api, monkeypatch):
    client, redis, pipe = api
    owner = {"test-account": "pilot-owner"}
    assert client.post(PATH, json=PAYLOAD).status_code == 401
    for action in (client.get, lambda path, **kwargs: client.post(path, json=PAYLOAD, **kwargs)):
        assert action(PATH, headers={"test-account": "another-account"}).status_code == 403
    assert client.get(PATH, headers=owner).json() == {"remaining_seconds": 300}
    assert client.post(PATH, json=PAYLOAD, headers=owner).status_code == 204
    stored = redis.eval.await_args.args
    assert stored[-2] == '{"timings":[{"step":"cached-profile-ready","elapsed_ms":42}]}'
    assert stored[-1] == pilot.RETENTION_SECONDS
    pipe.execute.return_value = [None, -2]
    assert client.post(PATH, json=PAYLOAD, headers=owner).status_code == 403
    monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    assert client.get(PATH, headers=owner).status_code == 404
    assert redis.eval.await_count == 1


@pytest.mark.parametrize("data", [
    {"timings": [{"step": "cached-profile-ready", "elapsed_ms": 42, "chat": "ignored?"}]},
    {"timings": [{"step": "typed-message", "elapsed_ms": 42}]},
    {"timings": [{"step": "cached-profile-ready", "elapsed_ms": "42"}]},
    {"timings": PAYLOAD["timings"] * 2},
])
# contract-test: supporting surface=rest_api assertions=issue-reporting.logs.apple-startup-pilot
def test_timing_contract_rejects_unexpected_data(api, data):
    client, redis, _ = api
    response = client.post(PATH, json=data, headers={"test-account": "pilot-owner"})
    assert response.status_code == 422
    redis.eval.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=issue-reporting.logs.apple-startup-pilot
def test_pilot_accepts_resume_and_sanitized_metrickit_while_rejecting_raw_frames(api):
    client, redis, _ = api
    owner = {"test-account": "pilot-owner"}
    frame = {"binary_uuid": "1c14e66d-6030-4ba1-a462-751c5284fe13", "depth": 0, "offset": 42}
    payload = {
        "timings": [{"step": "resume-main-queue-turn", "elapsed_ms": 173}],
        "hangs": [{"duration_ms": 602, "frames": [frame]}],
        "launch_metrics": [{"kind": "resume", "start_ms": 100, "end_ms": 200, "count": 3}],
    }
    assert client.post(PATH, json=payload, headers=owner).status_code == 204
    frame["binary_path"] = "/private/Containers/filename"
    assert client.post(PATH, json=payload, headers=owner).status_code == 422
    redis.eval.assert_awaited_once()


# contract-test: supporting surface=rest_api assertions=issue-reporting.logs.apple-startup-pilot,apple-web-interface.shell.cold-start-timeline
def test_pilot_accepts_web_interface_cold_and_warm_start_steps(api):
    client, redis, _ = api
    owner = {"test-account": "pilot-owner"}
    cold = {"timings": [
        {"step": "shell-app-init", "elapsed_ms": 180},
        {"step": "shell-webview-created", "elapsed_ms": 240},
        {"step": "shell-html-received", "elapsed_ms": 410},
        {"step": "shell-language-ready", "elapsed_ms": 700},
        {"step": "shell-chat-visible", "elapsed_ms": 930},
        {"step": "shell-sync-complete", "elapsed_ms": 1900},
    ]}
    warm = {"timings": [{"step": "shell-resume-painted", "elapsed_ms": 60}]}
    assert client.post(PATH, json=cold, headers=owner).status_code == 204
    assert client.post(PATH, json=warm, headers=owner).status_code == 204
    assert redis.eval.await_count == 2
    unknown = {"timings": [{"step": "shell-chat-title", "elapsed_ms": 1}]}
    assert client.post(PATH, json=unknown, headers=owner).status_code == 422
