"""Directus helpers reuse the shared admin token instead of a fresh login per call.

A Directus login costs ~500 ms of argon2. The image enhancement sweep (three
delete_items calls every 10 minutes) and every email delivery reservation used
to log in on each call; the request helper now supplies the cached admin token
or the Rust gateway's own service token.
"""
from __future__ import annotations

from types import SimpleNamespace

import pytest

from backend.core.api.app.services.directus import api_methods
from backend.core.api.app.services.email_delivery_guard import reserve_delivery


class NoLoginDirectus:
    base_url = "https://directus.example.test"

    def __init__(self, items=None):
        self.items = items or []
        self.calls: list[tuple[str, str, dict]] = []

    async def login_admin(self):
        pytest.fail("a fresh Directus login per call is not allowed; reuse the shared admin token")

    async def _make_api_request(self, method, url, headers=None, **kwargs):
        self.calls.append((method, url, dict(headers or {})))
        if method == "GET":
            return SimpleNamespace(status_code=200, text="ok", json=lambda: {"data": self.items})
        return SimpleNamespace(status_code=204 if method == "DELETE" else 200, text="ok")


# contract-test: supporting surface=rest_api assertions=notifications.delivery.idempotent
@pytest.mark.asyncio
async def test_email_delivery_reservation_does_not_log_in():
    directus = NoLoginDirectus()
    reserved, _, _ = await reserve_delivery(
        directus, email_type="daily_notification", campaign_key="workflowRuns",
        recipient_kind="user", recipient_id="user-1",
    )
    assert reserved
    (method, url, headers), = directus.calls
    assert method == "POST" and url.endswith("/items/email_deliveries")
    assert "Authorization" not in headers


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible
@pytest.mark.asyncio
async def test_filtered_delete_reuses_the_shared_token():
    directus = NoLoginDirectus(items=[{"id": "job-1"}, {"id": "job-2"}])
    deleted = await api_methods.delete_items(
        directus, "image_enhance_jobs", {"state": {"_eq": "expired"}}, admin_required=True,
    )
    assert deleted == 2
    assert [call[0] for call in directus.calls] == ["GET", "DELETE", "DELETE"]
    assert all("Authorization" not in headers for _, _, headers in directus.calls)


# contract-test: supporting surface=rest_api assertions=workflows.execution.lifecycle-visible
@pytest.mark.asyncio
async def test_single_delete_reuses_the_shared_token():
    directus = NoLoginDirectus()
    assert await api_methods.delete_item(directus, "image_enhance_jobs", "job-1", admin_required=True)
    (method, url, headers), = directus.calls
    assert method == "DELETE" and url.endswith("/items/image_enhance_jobs/job-1")
    assert "Authorization" not in headers
