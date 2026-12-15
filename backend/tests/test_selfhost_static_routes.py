# contract-test-file: tooling
"""The self-hosted web app is a static build: app routes must not need a server load.

frontend/apps/web_app/Dockerfile swaps in svelte.config.docker.js (adapter-static,
SPA fallback). A +page.server.ts / +layout.server.ts load cannot run there: client
navigation fetches __data.json, gets the HTML shell back and the page shows a 500
(this broke /new, the Project quick-create entry, on self-hosted installs).
Only public SEO, marketing and publication pages, which a self-hosted instance
does not use, may keep server loads.
"""
from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ROUTES = ROOT / "frontend/apps/web_app/src/routes"
SERVER_ONLY_GROUPS = ("(seo)", "(marketing)", "(publications)")


def test_app_routes_have_no_server_only_loads() -> None:
    offenders = sorted(
        str(path.relative_to(ROUTES))
        for pattern in ("+page.server.ts", "+layout.server.ts", "+page.server.js", "+layout.server.js")
        for path in ROUTES.rglob(pattern)
        if path.relative_to(ROUTES).parts[0] not in SERVER_ONLY_GROUPS
    )
    assert offenders == [], (
        "These routes need a server and break on the static self-hosted web app; "
        f"use a universal +page.ts load instead: {offenders}"
    )


def test_docker_build_uses_the_static_adapter() -> None:
    dockerfile = (ROOT / "frontend/apps/web_app/Dockerfile").read_text()
    assert "cp svelte.config.docker.js svelte.config.js" in dockerfile
    assert "adapter-static" in (ROOT / "frontend/apps/web_app/svelte.config.docker.js").read_text()
