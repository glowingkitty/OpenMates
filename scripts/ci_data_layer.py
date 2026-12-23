"""Opt-in Rust data layer for the isolated CI stack.

``ci_environment.py start`` calls ``enable`` when the job selected
``CI_DATA_LAYER=rust`` (workflow input ``data_layer: rust``). After the normal
stack is healthy it applies every data layer migration to the isolated Postgres,
creates every area's workload logins with random per-run credentials, builds and
starts the ``data-layer`` service from the subject source, routes every area in
``data_layer_dev.AREAS`` to Rust and recreates the API-image services so they read
the new switches. Nothing is printed except one marker line. Without the opt-in
nothing in this module runs, so the default stack is unchanged.
"""

from __future__ import annotations

import re
import secrets
import sys
from copy import deepcopy
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import data_layer_dev  # noqa: E402 -- needs the script directory on sys.path first

DB_HOST = "cms-database:5432"
DB_NAME = "openmates"
DATA_URL = "http://data-layer:8073/"
IMAGE = "openmates-ci-data-layer:local"
API_IMAGE = "openmates-ci-api:local"
SERVICE = "data-layer"
RUNTIME_SETTINGS = frozenset({
    "TEAM_STORAGE_BILLING_ENABLED", "OPENMATES_DEPLOYMENT_MODE", "OPENMATES_CLOUD_OVERLAY_ENABLED",
    "OPENMATES_CLOUD_OVERLAY_PACKAGE", "CHAT_WARM_RECENT_MAIN_COUNT", "CHAT_WARM_MESSAGES_PER_CHAT",
    "CHAT_WARM_ENCRYPTED_BYTES_PER_CHAT", "CHAT_WARM_INACTIVE_DAYS",
})
PORT = 8073
RETENTION_AREA = "chat-sync-retention"


def requested(environ) -> bool:
    """True only when the job explicitly selected the Rust data layer."""
    return environ.get("CI_DATA_LAYER", "") == "rust"


def area_names() -> list[str]:
    return sorted(data_layer_dev.AREAS)


def routing_env() -> dict[str, str]:
    """Every area's Rust switches; reads route all tables, writes the cumulative lists."""
    merged: dict[str, str] = {}
    for config in data_layer_dev.AREAS.values():
        for key, value in config["rust"].items():
            if key.endswith("_WRITE_COLLECTIONS"):
                known = merged.get(key, "").split(",") if key in merged else []
                merged[key] = ",".join(known + [item for item in value.split(",") if item not in known])
            elif key.endswith("_COLLECTIONS"):
                merged[key] = "*"
            else:
                merged[key] = value
    return merged


def workloads() -> list:
    """Unique workloads across all areas, in table order."""
    seen: dict[str, object] = {}
    for config in data_layer_dev.AREAS.values():
        for workload in config["workloads"]:
            seen.setdefault(workload.login, workload)
    return list(seen.values())


def role_sql(workload, credential: str) -> str:
    """Create or update one workload login and grant it its access group."""
    if not data_layer_dev._LOGIN.match(workload.login) or not re.fullmatch(r"[a-z_]+", workload.group):
        raise ValueError("Invalid workload login or group name")
    return (
        "DO $do$ BEGIN\n"
        f"  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '{workload.login}') THEN\n"
        f"    CREATE ROLE {workload.login} LOGIN INHERIT;\n"
        "  END IF;\n"
        "END $do$;\n"
        f"ALTER ROLE {workload.login} WITH LOGIN INHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE "
        f"NOREPLICATION NOBYPASSRLS PASSWORD '{credential}';\n"
        f"GRANT {workload.group} TO {workload.login};\n"
    )


def audit_identity_sql(email: str) -> str:
    """Bind accountable writes to the CMS service actor, as the dev tool does."""
    email_hex = email.encode("utf-8").hex()
    return (
        "WITH candidates AS ("
        " SELECT id FROM public.directus_users WHERE status = 'active'"
        f" AND lower(email) = lower(convert_from(decode('{email_hex}', 'hex'), 'UTF8'))"
        "), updated AS ("
        " INSERT INTO public.openmates_data_audit_identity (singleton, actor)"
        " SELECT true, id FROM candidates WHERE (SELECT count(*) FROM candidates) = 1"
        " ON CONFLICT (singleton) DO UPDATE SET actor = excluded.actor RETURNING 1"
        ") SELECT count(*) FROM updated;"
    )


def build_plan(randomizer=secrets.token_hex) -> dict:
    """Fresh per-run credentials: role SQL, data layer env and API env."""
    data_env = {data_layer_dev.AUDIT_SETTING: "required"}
    api_env = {"OPENMATES_DATA_URL": DATA_URL, **routing_env()}
    statements = []
    for workload in workloads():
        credential = randomizer(32)
        statements.append(role_sql(workload, credential))
        data_env[workload.url_env] = f"postgres://{workload.login}:{credential}@{DB_HOST}/{DB_NAME}"
        if workload.token_env:
            service_key = randomizer(32)
            data_env[workload.token_env] = service_key
            api_env[workload.token_env] = service_key
    return {"sql": statements, "data_env": data_env, "api_env": api_env}


def apply_profile(profile: dict, plan: dict, source: str) -> list[str]:
    """Add the data-layer service and the switches to the API-image services."""
    services = profile["services"]
    # One-shot setup steps (vault-init, cms-setup) share the API image; others wait
    # for them to complete. They ran once already and fail when run again.
    one_shot = {
        dep
        for svc in services.values()
        for dep, cond in (svc.get("depends_on") or {}).items()
        if isinstance(cond, dict) and cond.get("condition") == "service_completed_successfully"
    }
    targets = [
        name for name, svc in services.items() if svc.get("image") == API_IMAGE and name not in one_shot
    ]
    if "api" not in targets:
        raise RuntimeError("The isolated API service is missing; cannot route data access")
    # The Rust ports of CMS extensions read the same non-secret runtime settings the CMS
    # reads (team billing readiness, deployment mode, warm limits), so copy them by name.
    cms_environment = services.get("cms", {}).get("environment") or {}
    runtime_settings = {
        name: value for name, value in cms_environment.items() if name in RUNTIME_SETTINGS
    }
    services[SERVICE] = {
        "build": {"context": f"{source}/backend/core/data_layer"},
        "image": IMAGE,
        "environment": {
            **plan["data_env"], **runtime_settings, "OPENMATES_DATA_BIND": f"0.0.0.0:{PORT}",
        },
        "read_only": True,
        "cap_drop": ["ALL"],
        "security_opt": ["no-new-privileges:true"],
        "mem_limit": 512 * 1024 * 1024,
        "depends_on": {"cms-database": {"condition": "service_healthy"}},
    }
    # The runtime identity gate checks every required service, the data layer
    # included, against the verified candidate source the API carries.
    source_label = (services["api"].get("labels") or {}).get("org.openmates.source")
    if source_label:
        services[SERVICE]["labels"] = {"org.openmates.source": source_label}
    # Directus is stopped in this run, so the harness writes its fixtures (invite
    # codes, gift cards, admin checks) through the data layer: the runner gateway
    # exposes it on the runner host like the API.
    gateway = services.get("runner-gateway")
    if gateway is not None:
        gateway["environment"] = {
            **(gateway.get("environment") or {}), "OPENMATES_CI_DATA_LAYER_GATEWAY": "1",
        }
        gateway["ports"] = [*gateway.get("ports", []), f"127.0.0.1:{PORT}:{PORT}"]
    else:
        # Without a gateway (plain e2e) the runner reached Directus on its published
        # port; the data layer takes that place, bound to the runner's loopback only.
        services[SERVICE]["ports"] = [f"127.0.0.1:{PORT}:{PORT}"]
    # Rust session login and refresh: the API signs the Directus-compatible access
    # token itself, with the CMS secret (on dev both read DIRECTUS_SECRET from .env).
    secret = (services.get("cms", {}).get("environment") or {}).get("SECRET")
    if not secret:
        raise RuntimeError("The isolated CMS signing secret is missing; Rust sessions cannot sign tokens")
    for name in targets:
        service = services[name]
        service["environment"] = {
            **service.get("environment", {}), **plan["api_env"], "DIRECTUS_SECRET": secret,
        }
        depends = deepcopy(service.get("depends_on", {}))
        depends[SERVICE] = {"condition": "service_started"}
        service["depends_on"] = depends
    # Recreated with the API so its new port exists; it carries no data layer token.
    return [*targets, "runner-gateway"] if gateway is not None else targets


def owner_url(profile: dict) -> str:
    """Owner connection of the throwaway isolated database, for the schema job only."""
    env = profile["services"].get("cms-database", {}).get("environment") or {}
    user, password, name = (env.get(key, "openmates") for key in ("POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB"))
    return f"postgres://{user}:{password}@{DB_HOST}/{name}"


def enable(profile: dict, source: str, *, compose, write_profile, run_sql, environ) -> int:
    """Provision, start and route; returns the number of areas on Rust.

    The schema comes from ``openmates-schema migrate`` in the freshly built data-layer image
    (committed baseline, ``/migrations``, receipts in ``openmates_schema``), not from psql.
    """
    plan = build_plan()
    email = profile["services"]["api"].get("environment", {}).get("DATABASE_ADMIN_EMAIL", "")
    if not email:
        raise RuntimeError("The CMS service actor is missing from the isolated API environment")
    targets = apply_profile(profile, plan, source)
    write_profile(profile)
    compose("build", SERVICE, timeout=900)
    compose(
        "run", "--rm", "--no-deps", "-T", "--entrypoint", "/usr/local/bin/openmates-schema",
        "-e", f"OPENMATES_SCHEMA_DATABASE_URL={owner_url(profile)}", SERVICE, "migrate",
        timeout=900,
    )
    for statement in plan["sql"]:
        run_sql(statement, False)
    if run_sql(audit_identity_sql(email), False).strip() != "1":
        raise RuntimeError("The CMS service actor did not resolve to one active account")
    if RETENTION_AREA in data_layer_dev.AREAS:
        run_sql(
            "UPDATE public.openmates_chat_sync_retention SET use_rust = true WHERE singleton;", False
        )
    compose("up", "-d", "--no-build", "--no-deps", SERVICE, timeout=120)
    # Directus really gone: stop it before the API and workers start again, so
    # the run proves a cold start and every flow without it (release gate).
    compose("stop", "cms", timeout=120)
    # --no-deps: the stack is already up; without it compose also recreates the
    # one-shot setup containers (cms-setup, vault-init), which fail on a rerun,
    # and would start Directus again for the api's cms dependency.
    compose(
        "up", "-d", "--no-build", "--no-deps", "--force-recreate", "--wait", "--wait-timeout", "300",
        *targets, timeout=420,
    )
    areas = len(data_layer_dev.AREAS)
    print(f"DATA-LAYER-RUST-ON areas={areas} directus=stopped")
    return areas


# Fixture collections the data layer writes only through its billing workload.
BILLING_FIXTURES = frozenset({"gift_cards", "referral_campaigns"})


def fixture_route(profile: dict, path: str, mutating: bool) -> tuple[str, str]:
    """URL and service token for one harness fixture request while Directus is stopped.

    `path` is the Directus-style path the harness used (`/items/<collection>`,
    `/users?...`). Reads use the items read token, writes the items write token and
    billing tables the billing writer's route and token, exactly as the API does.
    No admin identity exists without Directus, so nothing logs in.
    """
    env = (profile["services"].get(SERVICE) or {}).get("environment") or {}
    collection = path.split("?", 1)[0].removeprefix("/items/")
    if mutating and collection in BILLING_FIXTURES:
        path, token_env = path.replace("/items/", "/internal/v1/billing-items/", 1), "OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN"
    elif mutating:
        token_env = "OPENMATES_DATA_ITEMS_WRITE_TOKEN"
    else:
        token_env = "OPENMATES_DATA_ITEMS_TOKEN"
    token = env.get(token_env)
    if not token:
        raise RuntimeError(f"The isolated data layer lacks {token_env} for harness fixtures")
    return f"http://localhost:{PORT}{path}", token


PROBE = (
    "import socket,sys;"
    f"s=socket.create_connection(('{SERVICE}',{PORT}),timeout=5);s.close()"
)


def verify(compose) -> None:
    """The data layer accepts connections and the API environment carries every switch."""
    result = compose("ps", "-q", SERVICE, capture=True, timeout=20)
    if not result.stdout.strip():
        raise RuntimeError("The data layer container is not running")
    compose("exec", "-T", "api", "python", "-c", PROBE, capture=True, timeout=30)
    shown = compose("exec", "-T", "api", "env", capture=True, timeout=30).stdout
    present = {line.partition("=")[0]: line.partition("=")[2] for line in shown.splitlines()}
    missing = [key for key, value in routing_env().items() if present.get(key) != value]
    if missing:
        raise RuntimeError(f"The API environment lacks {len(missing)} data layer switches")
    if compose("ps", "-q", "--status", "running", "cms", capture=True, timeout=20).stdout.strip():
        raise RuntimeError("Directus is still running in the Rust data layer run")
    print(f"DATA-LAYER-RUST-VERIFIED switches={len(routing_env())} directus=stopped")
