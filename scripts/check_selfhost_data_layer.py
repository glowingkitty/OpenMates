#!/usr/bin/env python3
"""Measure the additive Rust data service on the isolated self-host Lite stack."""

import argparse
import json
import os
from pathlib import Path
import platform
import secrets
import subprocess
import time
from urllib.error import URLError
from urllib.parse import quote
from urllib.request import ProxyHandler, Request, build_opener

from check_selfhost_worker_memory import docker, measure

DB_SERVICE = "cms-database"
SERVICE = "rust-data-layer"
PROJECT = "openmates-core"


def psql(sql: str) -> None:
    """Execute fixture-only role changes without emitting generated credentials."""
    result = subprocess.run(
        [
            "docker", "exec", "-i", DB_SERVICE, "sh", "-c",
            'exec psql -X -U "$POSTGRES_USER" -d "$POSTGRES_DB" -v ON_ERROR_STOP=1',
        ],
        input=sql, text=True, capture_output=True, timeout=30, check=False,
    )
    if result.returncode:
        raise RuntimeError("The isolated Postgres fixture could not update the overlap role")


def probe_reader(container: str, token: str) -> None:
    """Confirm the optional reader answers through SQL on the installed database."""
    address = docker("port", container, "8073/tcp").strip()
    request = Request(
        f"http://{address}/internal/v1/inspiration-defaults?date=2026-01-03&language=en",
        headers={"Authorization": f"Bearer {token}"},
    )
    opener = build_opener(ProxyHandler({}))
    deadline = time.monotonic() + 30
    while True:
        try:
            with opener.open(request, timeout=2) as response:
                body = json.load(response)
            if not isinstance(body, list):
                raise ValueError("The Lite overlap reader returned an invalid response")
            return
        except (URLError, TimeoutError):
            if time.monotonic() >= deadline:
                raise RuntimeError("The Lite overlap reader never became usable") from None
            time.sleep(1)


def sample_overlap(image: str) -> dict:
    """Add the Rust reader while keeping the installed Directus Lite stack running."""
    if os.environ.get("GITHUB_ACTIONS") != "true":
        raise RuntimeError("The overlap check runs only on GitHub Actions")
    owner = docker("inspect", "--format", '{{index .Config.Labels "com.docker.compose.project"}}', DB_SERVICE)
    if owner.strip() != PROJECT:
        raise RuntimeError("The overlap check requires the disposable GitHub self-host fixture")
    networks = json.loads(docker("inspect", "--format", "{{json .NetworkSettings.Networks}}", DB_SERVICE))
    network, = networks
    database = docker("exec", DB_SERVICE, "sh", "-c", 'printf "%s" "$POSTGRES_DB"')
    suffix = secrets.token_hex(5)
    role = f"openmates_lite_reader_{suffix}"
    container = f"openmates-lite-rust-{suffix}"
    password, token = secrets.token_hex(32), secrets.token_hex(32)
    psql(f"""
        BEGIN;
        CREATE ROLE {role} LOGIN PASSWORD '{password}';
        GRANT USAGE ON SCHEMA public TO {role};
        GRANT SELECT ON public.daily_inspiration_defaults TO {role};
        COMMIT;
    """)
    try:
        subprocess.run(
            [
                "docker", "run", "--detach", "--name", container, "--network", network,
                "--label", f"com.docker.compose.project={PROJECT}",
                "--label", f"com.docker.compose.service={SERVICE}",
                "--publish", "127.0.0.1::8073", "--read-only", "--cap-drop=ALL",
                "--security-opt=no-new-privileges",
                "-e", "OPENMATES_DATA_INSPIRATIONS_TOKEN", "-e", "OPENMATES_DATA_DATABASE_URL",
                image,
            ],
            env={
                **os.environ,
                "OPENMATES_DATA_INSPIRATIONS_TOKEN": token,
                "OPENMATES_DATA_DATABASE_URL": f"postgres://{role}:{password}@{DB_SERVICE}:5432/{quote(database, safe='')}",
            },
            stdout=subprocess.DEVNULL, check=True, timeout=60,
        )
        probe_reader(container, token)
        return measure("lite", extra_services=frozenset({SERVICE}))
    finally:
        subprocess.run(
            ["docker", "rm", "-f", container],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=30, check=False,
        )
        psql(f"""
            BEGIN;
            REVOKE SELECT ON public.daily_inspiration_defaults FROM {role};
            REVOKE USAGE ON SCHEMA public FROM {role};
            DROP ROLE {role};
            COMMIT;
        """)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--baseline", type=Path, required=True)
    args = parser.parse_args()
    baseline = json.loads(args.baseline.read_text())
    overlap = sample_overlap(args.image)
    print(json.dumps({
        "architecture": platform.machine(),
        "scope": "installed Lite with Directus, before and after adding the Rust reader",
        "directus_stack": baseline,
        "overlap_stack": overlap,
        "overlap_within_lite_budget": overlap["peak_working_set_bytes"] <= baseline["budget_bytes"],
    }, indent=2))


if __name__ == "__main__":
    main()
