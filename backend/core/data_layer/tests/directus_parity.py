"""Compare both inspiration defaults adapters against the same isolated Postgres."""

import argparse
import asyncio
import importlib.util
import json
import math
import os
from pathlib import Path
import statistics
import sys
import time

import httpx

from backend.core.directus.setup import setup_schemas

ROOT = Path(__file__).resolve().parents[4]
COLLECTION = "daily_inspiration_defaults"
DAY = "2026-01-03"
INTERNAL_PATH = "/internal/v1/inspiration-defaults"


def load_adapter():
    """Load the Python adapter without starting unrelated API dependencies."""
    source = ROOT / f"backend/core/api/app/services/directus/{COLLECTION}_methods.py"
    spec = importlib.util.spec_from_file_location("inspiration_defaults_adapter", source)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.DailyInspirationDefaultsMethods


class DirectusRead:
    """Issue the selected collection, filter, sort and limit over real Directus HTTP."""

    def __init__(self, client: httpx.AsyncClient):
        self.client = client

    async def get_items(self, name: str, query: dict, *, admin_required: bool) -> list:
        assert name == COLLECTION and admin_required
        response = await self.client.get(f"/items/{name}", params={
            "filter": json.dumps(query["filter"]),
            "sort": ",".join(query["sort"]),
            "limit": query["limit"],
        })
        response.raise_for_status()
        return response.json()["data"]


def configure_schema() -> None:
    """Create the pilot table with the checked-in setup and seed through Directus."""
    setup_schemas.CMS_URL = os.environ["OM_PARITY_DIRECTUS_URL"]
    token = setup_schemas.login()
    assert token
    schema = ROOT / f"backend/core/directus/schemas/{COLLECTION}.yml"
    ok, _ = setup_schemas.create_collection(token, schema)
    assert ok
    headers = {"Authorization": f"Bearer {token}"}
    with httpx.Client(base_url=setup_schemas.CMS_URL, headers=headers, trust_env=False) as client:
        for day, language, count in ((DAY, "en", 12), (DAY, "de", 1), ("2026-01-02", "en", 3)):
            for position in range(count, 0, -1):
                response = client.post(f"/items/{COLLECTION}", json={
                    "date": day,
                    "language": language,
                    "position": position,
                    "pool_entry_id": f"00000000-0000-4000-8000-{position:012d}",
                    "phrase": "How do tides work? 🌊",
                    "title": None,
                    "category": "general_knowledge",
                    "content_type": "wiki",
                    "wiki_metadata": json.dumps({"page": "Tide", "language": language}),
                    "follow_up_suggestions": '["When is high tide?"]',
                    "generated_at": 1767398400,
                    "created_at": "2026-01-03T00:00:00+00:00",
                })
                response.raise_for_status()


async def verify_internal_access() -> None:
    """Reject missing and wrong credentials, invalid inputs and writes."""
    token = os.environ["OPENMATES_DATA_INSPIRATIONS_TOKEN"]
    headers = {"Authorization": f"Bearer {token}"}
    async with httpx.AsyncClient(base_url=os.environ["OPENMATES_DATA_URL"], trust_env=False) as client:
        params = {"date": DAY, "language": "en"}
        assert (await client.get(INTERNAL_PATH, params=params)).status_code == 401
        wrong = {"Authorization": "Bearer " + "0" * 64}
        assert (await client.get(INTERNAL_PATH, params=params, headers=wrong)).status_code == 401
        bad = {"date": "2026-02-31", "language": "en"}
        assert (await client.get(INTERNAL_PATH, params=bad, headers=headers)).status_code == 400
        assert (await client.post(INTERNAL_PATH, headers=headers)).status_code == 405


async def verify_adapter_failure(adapter) -> None:
    """Keep the caller's empty-result contract when the Rust workload token is rejected."""
    valid_token = os.environ["OPENMATES_DATA_INSPIRATIONS_TOKEN"]
    os.environ["OPENMATES_DATA_INSPIRATIONS_TOKEN"] = "0" * 64
    try:
        rejected = adapter(None)
        try:
            assert await rejected.get_defaults_for_date(DAY, "en") == []
        finally:
            await rejected.close()
    finally:
        os.environ["OPENMATES_DATA_INSPIRATIONS_TOKEN"] = valid_token


def process_rss(pid: int) -> int:
    """Measure resident bytes for the named process on the Linux runner."""
    for line in Path(f"/proc/{pid}/status").read_text().splitlines():
        if line.startswith("VmRSS:"):
            return int(line.split()[1]) * 1024
    raise RuntimeError("The isolated service process did not report resident memory")


async def compare(output_file: Path, directus_pid: int, rust_pid: int) -> None:
    """Compare exact records and measure each warm read on an identical fixture."""
    setup_schemas.CMS_URL = os.environ["OM_PARITY_DIRECTUS_URL"]
    token = setup_schemas.login()
    assert token
    adapter = load_adapter()
    async with httpx.AsyncClient(
        base_url=setup_schemas.CMS_URL,
        headers={"Authorization": f"Bearer {token}"},
        trust_env=False,
    ) as directus_client:
        os.environ["OPENMATES_INSPIRATION_DEFAULTS_BACKEND"] = "directus"
        old = adapter(DirectusRead(directus_client))
        os.environ["OPENMATES_INSPIRATION_DEFAULTS_BACKEND"] = "rust"
        new = adapter(None)
        try:
            for day, language, count in (
                (DAY, "en", 10), (DAY, "de", 1), ("2026-01-02", "en", 3), (DAY, "fr", 0)
            ):
                old_rows = await old.get_defaults_for_date(day, language)
                new_rows = await new.get_defaults_for_date(day, language)
                assert len(old_rows) == count
                assert [row["position"] for row in old_rows] == list(range(1, count + 1))
                assert new_rows == old_rows

            await verify_internal_access()
            await verify_adapter_failure(adapter)
            samples = {"directus": [], "rust": []}
            for _ in range(50):
                for name, reader in (("directus", old), ("rust", new)):
                    start = time.perf_counter_ns()
                    rows = await reader.get_defaults_for_date(DAY, "en")
                    assert len(rows) == 10
                    samples[name].append((time.perf_counter_ns() - start) / 1e6)
        finally:
            await new.close()

    summary = {"measurement_scope": "paired warm reads and per-process RSS on the same runner"}
    for name, durations in samples.items():
        durations.sort()
        summary[name] = {
            "samples": len(durations), "p50_ms": statistics.median(durations),
            "p95_ms": durations[math.ceil(len(durations) * 0.95) - 1],
            "p99_ms": durations[math.ceil(len(durations) * 0.99) - 1],
        }
    await asyncio.sleep(10)
    summary["directus"]["warm_idle_process_rss_bytes"] = process_rss(directus_pid)
    summary["rust"]["warm_idle_process_rss_bytes"] = process_rss(rust_pid)
    output_file.write_text(json.dumps(summary, indent=2) + "\n")
    print("Inspiration defaults parity passed for dates, languages, ordering, nulls and limits.")
    print(json.dumps(summary))


if __name__ == "__main__":
    if sys.argv[1:] == ["seed"]:
        configure_schema()
    else:
        parser = argparse.ArgumentParser(description=__doc__)
        parser.add_argument("--output", type=Path, required=True)
        parser.add_argument("--directus-pid", type=int, required=True)
        parser.add_argument("--rust-pid", type=int, required=True)
        args = parser.parse_args()
        asyncio.run(compare(args.output, args.directus_pid, args.rust_pid))
