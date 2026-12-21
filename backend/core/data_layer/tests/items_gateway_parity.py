"""Prove the Rust Directus-compatible items gateway returns what Directus 11.5 returns.

Layers (all against the same database; Directus stays the reference):
  1. raw differential of the backend's real hot-path query shapes and edge cases;
  2. generic schema sweep: ``GET /items/<collection>?limit=-1&fields=*`` on every
     exposed collection plus ``/users`` after seeding every table;
  3. the real Python adapter methods once with OPENMATES_DATA_ITEMS_BACKEND=directus and
     once with =rust (each in its own process so import-time switches are honored).

Write cases can be added to ``items_gateway_cases`` as ``Case(method="POST", body=...)``
with a ``write=True`` runner step; the differential runner already compares status + JSON.

Usage: python3 items_gateway_parity.py [--seed-only|--skip-seed|--skip-adapter] [--summary FILE]
"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import httpx  # noqa: E402

import items_gateway_seed as seed  # noqa: E402
from items_gateway_cases import edge_cases, hot_path_cases  # noqa: E402
from items_gateway_write_cases import run_write_cases, verify_workflow_blob_switch, write_token_configured  # noqa: E402
from items_gateway_support import (  # noqa: E402
    ROOT, Case, admin_token, ciphertext_digests, compare_responses, first_difference, make_clients, send, time_case,
)


def run_cases(directus: httpx.Client, gateway: httpx.Client, cases: list[Case], timings: dict) -> list[dict]:
    """Send each case to both services and record pass/fail with the first difference."""
    results = []
    for case in cases:
        try:
            left, right = send(directus, case), send(gateway, case)
            problem = compare_responses(case, left, right)
        except httpx.HTTPError as error:
            problem = f"transport error: {error!r}"
        results.append({"name": case.name, "group": case.group, "ok": problem is None, "difference": problem})
        if problem is None and case.hot:
            timings[case.name] = time_case(directus, gateway, case)
        print(f"{'PASS' if problem is None else 'FAIL'} [{case.group}] {case.name}" + (f": {problem}" if problem else ""))
    return results


def sweep_cases(collections: list[dict]) -> list[Case]:
    """Full dump of every exposed collection, sorted by primary key and in natural order."""
    cases = []
    for collection in collections:
        name = collection["collection"]
        path = "/users" if name == "directus_users" else f"/items/{name}"
        cases.append(Case(f"sweep:{name}", "sweep", path, {"limit": -1, "fields": "*"}))
    return cases


def verify_private_operational_tables(gateway: httpx.Client) -> list[dict]:
    """The Items credential must not expose internal audit identity or scheduler state."""
    results = []
    for name in seed.PRIVATE_OPERATIONAL_TABLES:
        response = gateway.get(f"/items/{name}", params={"fields": "*"})
        problem = None if response.status_code == 403 else f"expected 403, got {response.status_code}"
        results.append({"name": f"private:{name}", "group": "permissions", "ok": problem is None,
                        "difference": problem})
        print(f"{'PASS' if problem is None else 'FAIL'} [permissions] private:{name}")
    return results


def run_sweep(directus: httpx.Client, gateway: httpx.Client, collections: list[dict], schema: seed.Schema) -> list[dict]:
    """Compare full dumps; ordered by primary key so only serialization can differ, then natural order."""
    results = []
    for case in sweep_cases(collections):
        name = case.name.removeprefix("sweep:")
        pk = next((n for n, f in schema.column_fields(name).items() if f["schema"].get("is_primary_key")), None)
        for label, params in (("sorted", {**case.params, **({"sort": pk} if pk else {})}), ("natural", case.params)):
            attempt = Case(f"{case.name}[{label}]", "sweep", case.path, params)
            try:
                left, right = send(directus, attempt), send(gateway, attempt)
                problem = compare_responses(attempt, left, right)
                rows = len(left.json().get("data", [])) if left.status_code == 200 else None
            except httpx.HTTPError as error:
                problem, rows = f"transport error: {error!r}", None
            digests = ciphertext_digests(left.json()) if problem is None and left.status_code == 200 else {}
            results.append({"name": attempt.name, "group": "sweep", "ok": problem is None, "difference": problem,
                            "rows": rows, "ciphertext_values_checked": len(digests)})
            print(f"{'PASS' if problem is None else 'FAIL'} [sweep] {attempt.name} rows={rows}" + (f": {problem}" if problem else ""))
    return results


def adapter_child(backend: str) -> None:
    """Run real DirectusService methods and print their JSON-serializable results."""
    os.environ["OPENMATES_DATA_ITEMS_BACKEND"] = backend
    os.environ["OPENMATES_DATA_ITEMS_COLLECTIONS"] = "*"
    os.environ["CMS_URL"] = os.environ.get("OM_PARITY_DIRECTUS_URL", "http://127.0.0.1:8055")
    os.environ["DIRECTUS_TOKEN"] = os.environ["OM_PARITY_DIRECTUS_TOKEN_RESOLVED"]
    sys.path.insert(0, str(ROOT))
    from backend.core.api.app.services.directus.directus import DirectusService

    class NullCache:
        """Cache stand-in: every read misses, every write is dropped."""

        @property
        def client(self):
            """Like CacheServiceBase.client, an awaitable; None means no Redis, so no refresh lock."""
            async def no_redis():
                return None
            return no_redis()

        def __getattr__(self, _name):
            async def call(*_args, **_kwargs):
                return None
            return call

    async def collect() -> dict:
        service = DirectusService(cache_service=NullCache(), encryption_service=object())
        try:
            return {
                "embed_by_id": await service.embed.get_embed_by_id("embed-example-1"),
                "chat_metadata": await service.chat.get_chat_metadata(seed.LONG_CHAT, admin_required=True),
                "chat_metadata_missing": await service.chat.get_chat_metadata("99999999-0000-4000-8000-000000000000", admin_required=True),
                "user_chats_metadata": await service.chat.get_user_chats_metadata(seed.USER_ID, limit=100, offset=0),
                "user_chats_metadata_offset": await service.chat.get_user_chats_metadata(seed.USER_ID, limit=2, offset=2),
                "message_count": await service.chat.get_message_count_for_chat(seed.LONG_CHAT),
                "chats_metadata_batch": await service.chat.get_chats_metadata_batch(seed.CHAT_IDS, admin_required=True),
            }
        finally:
            await service._client.aclose()

    print(json.dumps(asyncio.run(collect()), sort_keys=True, default=str))


def run_adapter_layer(token: str) -> list[dict]:
    """Run the child once per backend and compare the returned values."""
    outputs = {}
    logs: dict[str, str] = {}
    for backend in ("directus", "rust"):
        env = {**os.environ, "OM_PARITY_DIRECTUS_TOKEN_RESOLVED": token, "PYTHONPATH": str(ROOT)}
        done = subprocess.run([sys.executable, __file__, "--adapter-child", backend], env=env,
                              capture_output=True, text=True, timeout=300, check=False)
        if done.returncode != 0:
            return [{"name": f"adapter:{backend}", "group": "adapter", "ok": False,
                     "difference": f"child failed: {done.stderr[-400:]}"}]
        outputs[backend] = json.loads(done.stdout.strip().splitlines()[-1])
        logs[backend] = done.stderr
    results = []
    for key in outputs["directus"]:
        problem = first_difference(outputs["directus"][key], outputs["rust"].get(key), key)
        results.append({"name": f"adapter:{key}", "group": "adapter", "ok": problem is None, "difference": problem})
        print(f"{'PASS' if problem is None else 'FAIL'} [adapter] {key}" + (f": {problem}" if problem else ""))
    if any(not result["ok"] for result in results):
        # A None on either side usually means the service call itself failed; show
        # why, so a harness or login failure is never mistaken for a parity result.
        for backend, text in logs.items():
            lines = text.splitlines()
            # A traceback's last unindented line is the exception itself; keep it with the markers.
            notable = [line for index, line in enumerate(lines)
                       if "ERROR" in line or "WARNING" in line
                       or (line and not line.startswith(" ") and index > 0 and lines[index - 1].startswith("  "))]
            print(f"adapter {backend} log ({len(notable)} notable lines):")
            for line in notable[-25:]:
                print(f"  {line[:400]}")
    return results


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--adapter-child")
    parser.add_argument("--seed-only", action="store_true")
    parser.add_argument("--skip-seed", action="store_true")
    parser.add_argument("--skip-adapter", action="store_true")
    parser.add_argument("--write-collection", action="append", default=[],
                        help="Run only write comparisons for the named collection (repeatable)")
    parser.add_argument("--summary", default=os.environ.get("OM_PARITY_ITEMS_SUMMARY", "items-gateway-summary.json"))
    options = parser.parse_args()
    if options.adapter_child:
        adapter_child(options.adapter_child)
        return 0
    token = admin_token()
    directus, gateway = make_clients(token)
    if options.write_collection:
        with directus, gateway, httpx.Client(
            base_url=gateway.base_url, timeout=30, trust_env=False,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ITEMS_WRITE_TOKEN']}"},
        ) as writer:
            results = run_write_cases(directus, writer, list(dict.fromkeys(options.write_collection)))
            if "workflow_encrypted_blobs" in options.write_collection:
                verify_workflow_blob_switch(directus, gateway, writer)
        failed = [result for result in results if not result["ok"]]
        seed.dump_summary(options.summary, {"cases": len(results), "failed": len(failed), "failures": failed})
        print(f"items gateway write parity: {len(results)} cases, {len(failed)} failed")
        return int(not results or bool(failed))
    with directus, gateway:
        schema = seed.Schema(directus)
        collections = seed.exposed_collections(directus)
        seeding: dict = {}
        if not options.skip_seed:
            seeding = {"sweep": seed.seed_schema_sweep(directus, schema, collections), "hot_path": seed.seed_hot_path(directus, schema)}
            print(json.dumps(seeding, indent=1)[:4000])
        if options.seed_only:
            return 0
        timings: dict = {}
        results = run_cases(directus, gateway, hot_path_cases() + edge_cases(), timings)
        results += verify_private_operational_tables(gateway)
        results += run_sweep(directus, gateway, collections, schema)
        if write_token_configured():
            # Writes use their own workload token; Directus stays the reference.
            with httpx.Client(base_url=gateway.base_url, timeout=30, trust_env=False, headers={
                "Authorization": f"Bearer {os.environ['OPENMATES_DATA_ITEMS_WRITE_TOKEN']}"}) as writer:
                results += run_write_cases(directus, writer)
                verify_workflow_blob_switch(directus, gateway, writer)
        if not options.skip_adapter:
            results += run_adapter_layer(token)
    groups: dict[str, dict] = {}
    for item in results:
        group = groups.setdefault(item["group"], {"cases": 0, "failed": 0})
        group["cases"] += 1
        group["failed"] += 0 if item["ok"] else 1
    summary = {"cases": len(results), "failed": sum(g["failed"] for g in groups.values()), "groups": groups,
               "seeding": seeding, "latency_ms": timings, "failures": [r for r in results if not r["ok"]],
               "collections_swept": len(collections)}
    seed.dump_summary(options.summary, summary)
    print(f"items gateway parity: {summary['cases']} cases, {summary['failed']} failed; groups={groups}")
    return 1 if summary["failed"] else 0


if __name__ == "__main__":
    sys.exit(main())
