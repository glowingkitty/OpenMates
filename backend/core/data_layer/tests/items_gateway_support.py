"""Shared transport, comparison and timing helpers for the items gateway parity harness.

Environment (all read here so the harness also runs standalone, for example in E2B):
  OM_PARITY_DIRECTUS_URL       Directus 11.5 reference, default http://127.0.0.1:8055
  OM_PARITY_DIRECTUS_TOKEN     static admin token; else DATABASE_ADMIN_EMAIL/PASSWORD login
  OPENMATES_DATA_URL           Rust gateway origin, default http://127.0.0.1:8073
  OPENMATES_DATA_ITEMS_TOKEN   bearer token of the gateway
  OM_PARITY_DATABASE_URL       optional admin database URL for the SQL seed fallback
  OM_PARITY_ITEMS_REPEATS      warm repeats per hot-path timing, default 30
  OM_PARITY_ITEMS_SUMMARY      path of the JSON summary artifact
"""

from __future__ import annotations

import ast
import hashlib
import json
import os
import re
import statistics
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx

ROOT = Path(__file__).resolve().parents[4]
SERVICES = ROOT / "backend/core/api/app/services"
DIRECTUS_URL = os.environ.get("OM_PARITY_DIRECTUS_URL", "http://127.0.0.1:8055").rstrip("/")
GATEWAY_URL = os.environ.get("OPENMATES_DATA_URL", "http://127.0.0.1:8073").rstrip("/")
REPEATS = int(os.environ.get("OM_PARITY_ITEMS_REPEATS", "30"))
TIMEOUT = 60.0


def admin_token() -> str:
    """Return the Directus administrator token (static or by login)."""
    token = os.environ.get("OM_PARITY_DIRECTUS_TOKEN")
    if token:
        return token
    response = httpx.post(f"{DIRECTUS_URL}/auth/login", json={
        "email": os.environ["DATABASE_ADMIN_EMAIL"],
        "password": os.environ["DATABASE_ADMIN_PASSWORD"],
    }, timeout=TIMEOUT, trust_env=False)
    response.raise_for_status()
    return response.json()["data"]["access_token"]


def make_clients(directus_token: str) -> tuple[httpx.Client, httpx.Client]:
    """Build the Directus and gateway clients; both bypass proxies."""
    directus = httpx.Client(base_url=DIRECTUS_URL, timeout=TIMEOUT, trust_env=False,
                            headers={"Authorization": f"Bearer {directus_token}"})
    gateway = httpx.Client(base_url=GATEWAY_URL, timeout=TIMEOUT, trust_env=False,
                           headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ITEMS_TOKEN']}"})
    return directus, gateway


def encode_params(params: dict | None) -> dict:
    """Serialize like the Python adapter: dict filters as JSON, lists as repeated keys."""
    encoded: dict[str, Any] = {}
    for key, value in (params or {}).items():
        if isinstance(value, dict):
            encoded[key] = json.dumps(value, separators=(",", ":"))
        elif isinstance(value, bool):
            encoded[key] = "true" if value else "false"
        else:
            encoded[key] = value
    return encoded


@dataclass
class Case:
    """One request shape sent unchanged to both services."""

    name: str
    group: str
    path: str
    params: dict | None = None
    method: str = "GET"
    body: dict | None = None
    token: str | None = None  # override bearer for auth cases
    status_only: bool = False
    expect_gateway_status: int | None = None
    hot: bool = False  # timed for the latency table
    note: str = ""


def send(client: httpx.Client, case: Case, *, bearer: str | None = None) -> httpx.Response:
    """Issue the case on one client."""
    headers = {}
    if case.token is not None:
        # An empty token is sent as "Bearer" alone: HTTP header values cannot
        # end in whitespace, so "Bearer " never reaches a server either.
        headers["Authorization"] = f"Bearer {case.token}" if case.token else "Bearer"
    elif bearer == "":
        headers["Authorization"] = ""
    return client.request(case.method, case.path, params=encode_params(case.params),
                          json=case.body, headers=headers)


def first_difference(left: Any, right: Any, path: str = "$") -> str | None:
    """Return the first JSON path where the values differ, strict about types."""
    if type(left) is not type(right):
        return f"{path}: type {type(left).__name__} != {type(right).__name__} ({left!r:.80} vs {right!r:.80})"
    if isinstance(left, dict):
        for key in left.keys() | right.keys():
            if key not in left or key not in right:
                return f"{path}.{key}: key only on {'directus' if key in left else 'gateway'}"
        for key in left:
            found = first_difference(left[key], right[key], f"{path}.{key}")
            if found:
                return found
        return None
    if isinstance(left, list):
        if len(left) != len(right):
            return f"{path}: length {len(left)} != {len(right)}"
        for index, (a, b) in enumerate(zip(left, right)):
            found = first_difference(a, b, f"{path}[{index}]")
            if found:
                return found
        return None
    return None if left == right else f"{path}: {left!r:.80} != {right!r:.80}"


def ciphertext_digests(payload: Any, path: str = "$") -> dict[str, str]:
    """sha256 of every encrypted_* string value, keyed by JSON path."""
    found: dict[str, str] = {}
    if isinstance(payload, dict):
        for key, value in payload.items():
            if key.startswith("encrypted_") and isinstance(value, str):
                found[f"{path}.{key}"] = hashlib.sha256(value.encode()).hexdigest()
            else:
                found.update(ciphertext_digests(value, f"{path}.{key}"))
    elif isinstance(payload, list):
        for index, value in enumerate(payload):
            found.update(ciphertext_digests(value, f"{path}[{index}]"))
    return found


def align_database_rejection(directus: Any, gateway: Any) -> Any:
    """Return the Directus body with a database rejection's SQL prefix removed, else unchanged.

    For a Postgres error it does not translate, Directus answers admin callers with
    knex's ``<rendered sql> - <postgres message>``; the gateway renders no SQL and
    returns ``<postgres message>``. Only that exact shape is aligned: one error, code
    INTERNAL_SERVER_ERROR on both sides, and the Directus message ending in
    `` - `` plus the gateway's full message. Status, code, extensions and the
    Postgres text itself stay strictly compared by the caller.
    """
    try:
        (left,), (right,) = directus["errors"], gateway["errors"]
    except (KeyError, TypeError, ValueError):
        return directus
    codes = (left.get("extensions", {}).get("code"), right.get("extensions", {}).get("code"))
    message, gateway_message = left.get("message"), right.get("message")
    if (codes == ("INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR") and isinstance(message, str)
            and isinstance(gateway_message, str) and gateway_message
            and message.endswith(f" - {gateway_message}")):
        return {**directus, "errors": [{**left, "message": gateway_message}]}
    return directus


_KNEX_INSERT = re.compile(r'^insert into "([^"]+)" \(([^)]*)\) values \(([^)]*)\) returning "([^"]+)" - (.*)$', re.S)


def align_insert_column_order(directus: Any, gateway: Any) -> Any:
    """Return the gateway body with its knex insert columns in Directus' order, else unchanged.

    Directus lists insert columns in its schema field order, which comes from an
    unordered ``information_schema.columns`` query (``@directus/schema`` overview), so
    that order is not reproducible. Only the column order is aligned, and only when
    both sides render the same table, the same column set, the same placeholders,
    the same returning key and the same Postgres message, with one
    INTERNAL_SERVER_ERROR each.
    """
    try:
        (left,), (right,) = directus["errors"], gateway["errors"]
    except (KeyError, TypeError, ValueError):
        return gateway
    codes = (left.get("extensions", {}).get("code"), right.get("extensions", {}).get("code"))
    if codes != ("INTERNAL_SERVER_ERROR", "INTERNAL_SERVER_ERROR"):
        return gateway
    ours, theirs = (_KNEX_INSERT.match(str(side.get("message"))) for side in (right, left))
    if not (ours and theirs):
        return gateway
    columns = lambda match: [name.strip() for name in match.group(2).split(",")]  # noqa: E731
    same = (ours.group(1, 3, 4, 5) == theirs.group(1, 3, 4, 5)
            and sorted(columns(ours)) == sorted(columns(theirs)) and len(set(columns(ours))) == len(columns(ours)))
    if not same:
        return gateway
    return {**gateway, "errors": [{**right, "message": left["message"]}]}


def compare_responses(case: Case, directus: httpx.Response, gateway: httpx.Response) -> str | None:
    """Return None when identical, else a one-line description of the first difference."""
    if case.expect_gateway_status is not None and gateway.status_code != case.expect_gateway_status:
        return f"gateway status {gateway.status_code} != expected {case.expect_gateway_status}"
    if case.status_only:
        return None
    if directus.status_code != gateway.status_code:
        return (f"status directus={directus.status_code} gateway={gateway.status_code}: "
                f"directus={directus.text[:300]} gateway={gateway.text[:160]}")
    try:
        left, right = directus.json(), gateway.json()
    except ValueError:
        return None if directus.content == gateway.content else "non-JSON bodies differ"
    if ciphertext_digests(left) != ciphertext_digests(right):
        return "ciphertext sha256 differs"
    if directus.status_code == 500:
        left = align_database_rejection(left, right)
    return first_difference(left, right)


@dataclass
class Timing:
    """Warm latency of one hot-path case on both services, in milliseconds."""

    directus_ms: list[float] = field(default_factory=list)
    gateway_ms: list[float] = field(default_factory=list)

    def summary(self) -> dict:
        def pct(values: list[float], q: float) -> float:
            ordered = sorted(values)
            return round(ordered[min(len(ordered) - 1, int(q * len(ordered)))], 2)
        return {
            "directus_p50": round(statistics.median(self.directus_ms), 2), "directus_p95": pct(self.directus_ms, 0.95),
            "rust_p50": round(statistics.median(self.gateway_ms), 2), "rust_p95": pct(self.gateway_ms, 0.95),
        }


def time_case(directus: httpx.Client, gateway: httpx.Client, case: Case) -> dict:
    """Warm both services once, then alternate REPEATS timed requests."""
    timing = Timing()
    send(directus, case)
    send(gateway, case)
    for _ in range(REPEATS):
        for client, bucket in ((directus, timing.directus_ms), (gateway, timing.gateway_ms)):
            started = time.perf_counter()
            send(client, case)
            bucket.append((time.perf_counter() - started) * 1000)
    return timing.summary()


def source_constant(module: str, name: str) -> str:
    """Evaluate a module-level string constant of a backend service module without importing it.

    The hot-path field lists live in the Python adapters; reading them with ast keeps the
    harness on the exact shapes the backend sends, without the adapters' runtime imports.
    """
    tree = ast.parse((SERVICES / "directus" / f"{module}.py").read_text())
    namespace: dict[str, Any] = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            try:
                namespace[node.targets[0].id] = eval(  # noqa: S307 - repository source, constants only
                    compile(ast.Expression(node.value), module, "eval"), {"__builtins__": {}}, dict(namespace))
            except (NameError, TypeError, AttributeError):
                continue
    value = namespace[name]
    return value if isinstance(value, str) else ",".join(value)
