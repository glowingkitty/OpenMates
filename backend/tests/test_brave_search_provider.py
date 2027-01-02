# backend/tests/test_brave_search_provider.py
#
# Unit tests for Brave Search provider request handling.
# Covers free-key quota exhaustion fallback (production only), transient 429
# retry behavior, and the per-environment daily usage counter, alert and cap.
# Tests use mocked HTTP responses only; no live Brave API calls are made.
#
# Architecture: docs/architecture/apps/app-skills.md

import asyncio
from contextlib import asynccontextmanager
import time
from unittest.mock import AsyncMock

import httpx
import pytest

from backend.apps.images.skills import search_skill as images_search
from backend.apps.news.skills import search_skill as news_search
from backend.apps.videos.skills import search_skill as videos_search
from backend.apps.web.skills import search_skill as web_search
from backend.shared.providers.brave import brave_search
from backend.shared.providers.brave.brave_search import (
    SEARCH_QUOTA_USED_UP,
    _get_brave_api_key_candidates,
    _is_monthly_quota_limited,
    _parse_retry_after_seconds,
    _request_with_429_retry,
    search_web,
)
from backend.shared.providers.brave import usage as brave_usage
from backend.shared.providers.brave.usage import BraveDailyLimitReached
from backend.shared.providers.brave.rate_limit import (
    BraveRateGate, LEARN_LIMIT, RESERVE_SLOT, MAX_QUEUE_WAIT_MS,
)
from backend.shared.testing.mock_context import activate_mock_mode, deactivate_mock_mode

pytestmark = pytest.mark.anyio


@pytest.fixture
def anyio_backend() -> str:
    return "asyncio"


@pytest.fixture(autouse=True)
def isolated_rate_cache(monkeypatch: pytest.MonkeyPatch) -> None:
    """Unit checks never open a connection to a product cache."""
    @asynccontextmanager
    async def gate():
        yield BraveRateGate(None)

    monkeypatch.setattr("backend.shared.providers.brave.brave_search.brave_rate_gate", gate)


class _FakeSecretsManager:
    def __init__(self, values: dict[tuple[str, str], str]) -> None:
        self.values = values

    async def get_secret(self, secret_path: str, secret_key: str) -> str | None:
        return self.values.get((secret_path, secret_key))


def _response(status_code: int, json_body: dict | None = None) -> httpx.Response:
    return httpx.Response(
        status_code,
        json=json_body or {},
        request=httpx.Request("GET", "https://api.search.brave.com/res/v1/web/search"),
    )


class _FakeClient:
    def __init__(self, responses: list[httpx.Response]) -> None:
        self.responses = responses
        self.calls: list[dict[str, str]] = []

    async def get(self, url: str, params: dict, headers: dict) -> httpx.Response:
        self.calls.append(headers)
        return self.responses.pop(0)


# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible
async def test_monthly_quota_exhaustion_uses_paid_fallback() -> None:
    free_quota_response = _response(
        429,
        {
            "error": {
                "code": "QUOTA_LIMITED",
                "detail": "Request quota limit exceeded for plan.",
                "meta": {"plan": "Free AI", "quota_limit": 2000, "quota_current": 2001},
            }
        },
    )
    paid_success_response = _response(200, {"web": {"results": []}})
    client = _FakeClient([free_quota_response, paid_success_response])

    response = await _request_with_429_retry(
        client=client,
        url="https://api.search.brave.com/res/v1/web/search",
        params={"q": "OpenMates"},
        headers={"X-Subscription-Token": "free-key"},
        query="OpenMates",
        search_type="web",
        fallback_headers=[("paid", {"X-Subscription-Token": "paid-key"})],
    )

    assert response.status_code == 200
    assert [call["X-Subscription-Token"] for call in client.calls] == ["free-key", "paid-key"]


# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible
async def test_monthly_quota_exhaustion_without_fallback_fails_without_retry(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    free_quota_response = _response(
        429,
        {
            "error": {
                "code": "QUOTA_LIMITED",
                "detail": "Request quota limit exceeded for plan.",
                "meta": {"plan": "Free AI", "quota_limit": 2000, "quota_current": 2001},
            }
        },
    )
    client = _FakeClient([free_quota_response])
    sleep_mock = AsyncMock()
    monkeypatch.setattr("backend.shared.providers.brave.brave_search.asyncio.sleep", sleep_mock)

    with pytest.raises(httpx.HTTPStatusError):
        await _request_with_429_retry(
            client=client,
            url="https://api.search.brave.com/res/v1/web/search",
            params={"q": "OpenMates"},
            headers={"X-Subscription-Token": "free-key"},
            query="OpenMates",
            search_type="web",
        )

    assert [call["X-Subscription-Token"] for call in client.calls] == ["free-key"]
    sleep_mock.assert_not_awaited()


# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible
async def test_transient_rate_limit_retries_without_paid_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    transient_response = _response(
        429,
        {
            "error": {
                "code": "RATE_LIMITED",
                "detail": "Request rate limit exceeded for plan",
                "meta": {
                    "rate_limit": 1,
                    "rate_current": 1,
                    "quota_limit": 2000,
                    "quota_current": 1195,
                },
            }
        },
    )
    success_response = _response(200, {"web": {"results": []}})
    client = _FakeClient([transient_response, success_response])
    sleep_mock = AsyncMock()
    monkeypatch.setattr("backend.shared.providers.brave.brave_search.asyncio.sleep", sleep_mock)

    response = await _request_with_429_retry(
        client=client,
        url="https://api.search.brave.com/res/v1/web/search",
        params={"q": "OpenMates"},
        headers={"X-Subscription-Token": "free-key"},
        query="OpenMates",
        search_type="web",
        fallback_headers=[("paid", {"X-Subscription-Token": "paid-key"})],
    )

    assert response.status_code == 200
    assert [call["X-Subscription-Token"] for call in client.calls] == ["free-key", "free-key"]
    sleep_mock.assert_awaited_once()


@pytest.mark.parametrize(
    ("code", "quota_limit", "quota_current", "expected"),
    [
        ("RATE_LIMITED", 2000, 2000, False),
        ("QUOTA_LIMITED", 2000, 1195, True),
        (None, 2000, 2000, True),
        (None, False, True, False),
    ],
)
# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible
async def test_monthly_quota_classification(
    code: str | None,
    quota_limit: int | bool,
    quota_current: int | bool,
    expected: bool,
) -> None:
    response = _response(
        429,
        {
            "error": {
                "code": code,
                "meta": {
                    "quota_limit": quota_limit,
                    "quota_current": quota_current,
                },
            }
        },
    )

    assert _is_monthly_quota_limited(response) is expected


# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible
async def test_exhausted_transient_rate_limit_uses_paid_fallback(monkeypatch: pytest.MonkeyPatch) -> None:
    transient_responses = [
        _response(
            429,
            {
                "error": {
                    "code": "RATE_LIMITED",
                    "detail": "Too many requests.",
                    "meta": {"rate_limit": 1, "rate_current": 1},
                }
            },
        )
        for _ in range(6)
    ]
    paid_success_response = _response(200, {"web": {"results": []}})
    client = _FakeClient([*transient_responses, paid_success_response])
    sleep_mock = AsyncMock()
    monkeypatch.setattr("backend.shared.providers.brave.brave_search.asyncio.sleep", sleep_mock)

    response = await _request_with_429_retry(
        client=client,
        url="https://api.search.brave.com/res/v1/web/search",
        params={"q": "OpenMates"},
        headers={"X-Subscription-Token": "free-key"},
        query="OpenMates",
        search_type="web",
        fallback_headers=[("paid", {"X-Subscription-Token": "paid-key"})],
    )

    assert response.status_code == 200
    assert [call["X-Subscription-Token"] for call in client.calls] == [
        "free-key",
        "free-key",
        "free-key",
        "free-key",
        "free-key",
        "free-key",
        "paid-key",
    ]
    assert sleep_mock.await_count == 5


# contract-test: supporting surface=rest_api assertions=web-search.provider-spend.bounded
async def test_candidate_order_uses_one_default_then_explicit_paid(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    monkeypatch.setenv("SECRET__BRAVE__API_KEY", "placeholder-env-key")
    secrets_manager = _FakeSecretsManager(
        {
            ("kv/data/providers/brave", "api_key"): "free-vault-key",
            ("kv/data/providers/brave", "paid_api_key"): "paid-vault-key",
        }
    )

    candidates = await _get_brave_api_key_candidates(secrets_manager)

    assert candidates == [
        ("vault:brave:default", "free-vault-key"),
        ("vault:brave:paid", "paid-vault-key"),
    ]


# contract-test: supporting surface=rest_api assertions=web-search.no-results.explicit
async def test_live_mock_zero_result_group_forces_empty_web_results(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    monkeypatch.setenv("MOCK_EXTERNAL_APIS", "true")
    activate_mock_mode("mock", "web_search_zero_results")
    secrets_manager = _FakeSecretsManager({})

    try:
        result = await search_web(
            "xyznonexistentproduct123456 lokale API MQTT",
            secrets_manager=secrets_manager,
        )
    finally:
        deactivate_mock_mode()

    assert result == {
        "query": "xyznonexistentproduct123456 lokale API MQTT",
        "results": [],
        "web": {"total_results": 0, "count": 0},
        "error": None,
        "sanitize_output": True,
    }


class _UsageHashes:
    """In-memory stand-in for the Redis hash/flag commands the usage counter uses."""
    def __init__(self) -> None:
        self.hashes: dict[str, dict[str, int]] = {}
        self.flags: set[str] = set()

    async def hget(self, key: str, field: str) -> bytes | None:
        value = self.hashes.get(key, {}).get(field)
        return None if value is None else str(value).encode()

    async def hincrby(self, key: str, field: str, amount: int) -> int:
        bucket = self.hashes.setdefault(key, {})
        bucket[field] = bucket.get(field, 0) + amount
        return bucket[field]

    async def expire(self, key: str, seconds: int) -> bool:
        return True

    async def set(self, key: str, value: str, ex: int | None = None, nx: bool = False) -> bool:
        if nx and key in self.flags:
            return False
        self.flags.add(key)
        return True


class _RateCache(_UsageHashes):
    """Virtual-time cache boundary; isolated E2E also executes the real Lua in Redis."""
    def __init__(self) -> None:
        super().__init__()
        self.values: dict[str, tuple[int, float]] = {}
        self.keys: set[str] = set()

    @staticmethod
    def now_ms() -> float:
        return time.monotonic() * 100_000

    async def eval(self, script: str, count: int, interval_key: str, queue_key: str, *args) -> int:
        assert count == 2
        self.keys.update((interval_key, queue_key))
        now = self.now_ms()
        period, expiry = self.values.get(interval_key, (0, 0))
        remaining = max(0, self.values.get(queue_key, (0, now))[1] - now)
        if script == RESERVE_SLOT:
            if expiry <= now:
                return 0
            if remaining > args[0]:
                return -1
            self.values[queue_key] = (1, now + remaining + period)
            return int(remaining)
        assert script == LEARN_LIMIT
        period, cooldown, ttl = args
        self.values[interval_key] = (period, now + ttl * 1000)
        self.values[queue_key] = (1, now + max(remaining, cooldown))
        return 1


# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible,web-search.secrets.never-exposed
async def test_concurrent_requests_share_actual_credential_rate(monkeypatch: pytest.MonkeyPatch) -> None:
    """Eight competing callers must not exhaust six synchronized retry waves."""
    cache = _RateCache()
    original_sleep = asyncio.sleep

    async def fast_sleep(seconds: float) -> None:
        await original_sleep(seconds / 100)

    @asynccontextmanager
    async def gate():
        # Separate gate objects represent independent provider clients/workers.
        yield BraveRateGate(cache)

    monkeypatch.setattr("backend.shared.providers.brave.brave_search.brave_rate_gate", gate)
    monkeypatch.setattr("backend.shared.providers.brave.brave_search.asyncio.sleep", fast_sleep)
    accepted_at: list[float] = []
    attempts: list[int] = []

    class Provider:
        async def get(self, url, params, headers):
            attempts.append(params["id"])
            now = cache.now_ms()
            if accepted_at and now - accepted_at[-1] < 1000:
                return _response(429, {"error": {"code": "RATE_LIMITED", "meta": {"rate_limit": 1}}})
            accepted_at.append(now)
            response = _response(200)
            response.headers["X-RateLimit-Limit"] = "1, 2000"
            return response

    responses = await asyncio.gather(*[
        _request_with_429_retry(
            Provider(), "https://fixture.invalid/search", {"id": index},
            {"X-Subscription-Token": "private-unit-key"}, "synthetic query",
        )
        for index in range(8)
    ])
    assert len(responses) == len(accepted_at) == 8
    assert all(response.status_code == 200 for response in responses)
    assert all(attempts.count(index) <= 2 for index in range(8))
    assert all(right - left >= 1000 for left, right in zip(accepted_at, accepted_at[1:]))
    assert all("private-unit-key" not in key for key in cache.keys)


# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible
async def test_rate_queue_is_credential_scoped_and_bounded() -> None:
    cache = _RateCache()
    gate = BraveRateGate(cache)
    first = {"X-Subscription-Token": "first-placeholder"}
    other = {"X-Subscription-Token": "second-placeholder"}
    response = _response(429, {"error": {"code": "RATE_LIMITED", "meta": {"rate_limit": 1}}})
    await gate.observe(first, response, 1.1)
    interval_key, queue_key = gate._keys(first)
    cache.values[queue_key] = (1, cache.now_ms() + MAX_QUEUE_WAIT_MS + 1000)
    await gate.wait(other)
    assert gate._keys(other)[0] not in cache.values
    with pytest.raises(httpx.TimeoutException, match="queue is temporarily full"):
        await gate.wait(first)
    assert cache.values[interval_key][0] == 1100


@pytest.mark.parametrize("reset,expected", [("1, 1419704", 1), ("2", 2), ("invalid", 1.1)])
# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible
async def test_brave_reset_headers_are_relative_seconds(reset: str, expected: float) -> None:
    response = _response(429)
    response.headers["X-RateLimit-Reset"] = reset
    assert _parse_retry_after_seconds(response) == expected


# contract-test: supporting surface=rest_api assertions=web-search.provider-spend.bounded,web-search.secrets.never-exposed
@pytest.mark.parametrize("environment", ["development", "staging", ""])
async def test_non_production_never_loads_paid_keys(monkeypatch: pytest.MonkeyPatch, environment: str) -> None:
    """Dev, CI and E2B use only their default key; a configured paid key is ignored."""
    monkeypatch.setenv("SERVER_ENVIRONMENT", environment)
    monkeypatch.setenv("SECRET__BRAVE__PRO_API_KEY", "paid-env-placeholder")
    secrets_manager = _FakeSecretsManager(
        {
            ("kv/data/providers/brave", "api_key"): "free-vault-key",
            ("kv/data/providers/brave", "pro_api_key"): "pro-vault-key",
            ("kv/data/providers/brave", "paid_api_key"): "paid-vault-key",
        }
    )

    candidates = await _get_brave_api_key_candidates(secrets_manager)

    assert candidates == [("vault:brave:default", "free-vault-key")]


def _usage_gate(monkeypatch: pytest.MonkeyPatch, cache: _UsageHashes) -> None:
    @asynccontextmanager
    async def gate():
        yield BraveRateGate(cache)

    monkeypatch.setattr("backend.shared.providers.brave.brave_search.brave_rate_gate", gate)


# contract-test: supporting surface=rest_api assertions=web-search.provider-spend.bounded
async def test_daily_usage_counts_attempts_per_environment_key_and_status(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    cache = _UsageHashes()
    _usage_gate(monkeypatch, cache)
    client = _FakeClient([_response(400), _response(200, {"web": {"results": []}})])

    with pytest.raises(httpx.HTTPStatusError):
        await _request_with_429_retry(
            client=client, url="https://fixture.invalid/search", params={},
            headers={"X-Subscription-Token": "free-key"}, query="synthetic", key_label="vault:brave:default",
        )
    await _request_with_429_retry(
        client=client, url="https://fixture.invalid/search", params={},
        headers={"X-Subscription-Token": "free-key"}, query="synthetic", key_label="vault:brave:default",
    )

    (key, counts), = cache.hashes.items()
    assert key.startswith("brave_usage:development:")
    assert counts == {"total": 2, "key:vault:brave:default": 2, "status:400": 1, "status:200": 1, "billable": 1}
    assert not any("free-key" in field for field in counts)


# contract-test: supporting surface=rest_api assertions=web-search.provider-spend.bounded
async def test_non_production_daily_cap_refuses_before_sending(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    monkeypatch.setenv("BRAVE_DAILY_REQUEST_LIMIT", "3")
    cache = _UsageHashes()
    cache.hashes[brave_usage.usage_key("development")] = {"billable": 3}
    _usage_gate(monkeypatch, cache)
    client = _FakeClient([_response(200, {"web": {"results": []}})])

    with pytest.raises(BraveDailyLimitReached):
        await _request_with_429_retry(
            client=client, url="https://fixture.invalid/search", params={},
            headers={"X-Subscription-Token": "free-key"}, query="synthetic",
        )
    assert client.calls == []

    secrets_manager = _FakeSecretsManager({("kv/data/providers/brave", "api_key"): "free-vault-key"})
    result = await search_web("synthetic", secrets_manager, sanitize_output=False)
    assert result["results"] == []
    assert "daily request limit reached" in result["error"]


# contract-test: supporting surface=rest_api assertions=web-search.provider-spend.bounded
async def test_production_is_never_capped_and_alerts_once_per_stage(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SERVER_ENVIRONMENT", "production")
    monkeypatch.setenv("BRAVE_DAILY_REQUEST_LIMIT", "5")
    cache = _UsageHashes()
    _usage_gate(monkeypatch, cache)
    alerts: list[tuple[str, str]] = []

    async def capture(environment: str, message: str) -> None:
        alerts.append((environment, message))

    monkeypatch.setattr(brave_usage, "_send_discord_alert", capture)
    client = _FakeClient([_response(200) for _ in range(7)])

    for _ in range(7):
        response = await _request_with_429_retry(
            client=client, url="https://fixture.invalid/search", params={},
            headers={"X-Subscription-Token": "prod-key"}, query="synthetic",
        )
        assert response.status_code == 200

    assert len(client.calls) == 7
    assert [message.split(":")[1].split(" of")[0].strip() for _, message in alerts] == ["4", "5"]
    assert all(environment == "production" for environment, _ in alerts)
    assert all("prod-key" not in message for _, message in alerts)


# contract-test: supporting surface=rest_api assertions=web-search.provider-spend.bounded
async def test_mocked_requests_are_not_counted(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("SERVER_ENVIRONMENT", "development")
    monkeypatch.setenv("BRAVE_DAILY_REQUEST_LIMIT", "0")
    monkeypatch.setattr("backend.shared.providers.brave.brave_search.is_mock_active", lambda: True)
    cache = _UsageHashes()
    _usage_gate(monkeypatch, cache)
    client = _FakeClient([_response(200)])

    await _request_with_429_retry(
        client=client, url="https://fixture.invalid/search", params={},
        headers={"X-Subscription-Token": "free-key"}, query="synthetic",
    )
    assert cache.hashes == {}


SEARCH_KINDS = {
    "web": (web_search, "search_web"),
    "news": (news_search, "search_news"),
    "videos": (videos_search, "search_videos"),
    "images": (images_search, "search_images"),
}


def _refused(status: int, code: str) -> AsyncMock:
    response = _response(status, {"error": {"code": code, "detail": "raw provider detail"}})
    return AsyncMock(side_effect=httpx.HTTPStatusError("refused", request=response.request, response=response))


@pytest.mark.parametrize("kind", SEARCH_KINDS)
@pytest.mark.parametrize(
    ("status", "code", "used_up"),
    [(429, "QUOTA_LIMITED", True), (429, "RATE_LIMITED", False), (500, "INTERNAL", False)],
)
# contract-test: supporting surface=rest_api assertions=web-search.provider-error.visible
async def test_only_a_used_up_quota_is_named_by_every_search(
    monkeypatch: pytest.MonkeyPatch, kind: str, status: int, code: str, used_up: bool,
) -> None:
    """Several searches at once, through the real skill: each group carries the plain sentence."""
    module, function = SEARCH_KINDS[kind]
    monkeypatch.setattr(brave_search, "_get_brave_api_key_candidates", AsyncMock(return_value=[("default", "test-key")]))
    monkeypatch.setattr(brave_search, "_request_with_429_retry", _refused(status, code))
    if hasattr(module, "check_rate_limit"):
        monkeypatch.setattr(module, "check_rate_limit", AsyncMock(return_value=(True, None)))

    direct = await getattr(brave_search, function)(query="weather", secrets_manager=object())
    assert (direct["error"] == SEARCH_QUOTA_USED_UP) is used_up

    skill = module.SearchSkill(app=None, app_id=kind, skill_id="search", skill_name="Search", skill_description="Search")
    requests = [{"id": number, "query": f"question {number}"} for number in (1, 2)]
    payload = module.SearchRequest(requests=requests) if kind in ("images", "news") else None
    response = await (
        skill.execute(payload, secrets_manager=object()) if payload
        else skill.execute(requests=requests, secrets_manager=object())
    )
    assert [group["results"] for group in response.results] == [[], []]
    assert response.error.count(SEARCH_QUOTA_USED_UP) == (2 if used_up else 0)
    if kind == "web":
        assert "raw provider detail" not in response.error
        assert ("Please try again" in response.error) is not used_up
