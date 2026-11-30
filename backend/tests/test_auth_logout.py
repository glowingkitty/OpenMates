"""
Focused logout route regression tests.

These tests protect session teardown ordering around encrypted chat completion
recovery. They intentionally inspect source structure instead of importing the
route because lightweight host pytest gates do not install the full FastAPI task
and auth-schema dependency graph.
"""

from __future__ import annotations

import ast
from pathlib import Path


REPO_ROOT = Path(__file__).resolve().parents[2]


def _logout_source() -> str:
    source = (REPO_ROOT / "backend/core/api/app/routes/auth_routes/auth_logout.py").read_text(
        encoding="utf-8",
    )
    tree = ast.parse(source)
    node = next(
        item for item in tree.body
        if isinstance(item, ast.AsyncFunctionDef) and item.name == "logout"
    )
    return ast.get_source_segment(source, node) or ""


# contract-test: infrastructure reason=logout_route_source_structure
def test_logout_invalidates_recovery_lease_before_session_removal() -> None:
    source = _logout_source()

    assert "invalidate_recovery_leases_for_device" in source
    assert "directus_service.logout_user" in source
    assert "delete(cache_key)" in source
    assert source.index("invalidate_recovery_leases_for_device") < source.index(
        "directus_service.logout_user",
    )
    assert source.index("invalidate_recovery_leases_for_device") < source.index(
        "delete(cache_key)",
    )


# contract-test: infrastructure reason=logout_route_source_structure
def test_logout_recovery_invalidation_failure_is_visible_but_non_blocking() -> None:
    source = _logout_source()

    assert "except ChatRecoveryProtocolError as recovery_error" in source
    assert "recovery_error.status_code == 404" in source
    assert "logger.warning" in source
    assert "Failed to invalidate recovery leases during logout" in source


# contract-test: supporting surface=rest_api assertions=video-call.guest-calls
def test_logout_expires_the_domain_login_cookie_too() -> None:
    """Login sets ``Domain=.<site>``; a host-only deletion left it in the browser (30 Nov)."""
    from starlette.requests import Request
    from starlette.responses import Response

    from backend.core.api.app.routes.auth_routes.auth_utils import clear_auth_cookie

    request = Request({"type": "http", "headers": [(b"origin", b"https://app.openmates.org")]})
    response = Response()
    clear_auth_cookie(response, request, "auth_refresh_token")
    cookies = [v.decode() for k, v in response.raw_headers if k == b"set-cookie"]
    assert len(cookies) == 2
    cookie_prefix = "auth_refresh_token" + "="
    assert all(c.startswith(cookie_prefix) for c in cookies)
    assert all("Max-Age=0" in c for c in cookies)
    assert any("Domain=.openmates.org" in c for c in cookies)
    assert any("Domain=" not in c for c in cookies)


# contract-test: infrastructure reason=logout_route_source_structure
def test_logout_routes_clear_cookies_through_the_domain_aware_helper() -> None:
    for name in ("auth_logout.py", "auth_sessions.py"):
        source = (REPO_ROOT / "backend/core/api/app/routes/auth_routes" / name).read_text(encoding="utf-8")
        assert "clear_auth_cookie(" in source
        assert "response.delete_cookie(" not in source
