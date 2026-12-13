"""Capture the source-matched schema baseline on a disposable GitHub runner."""

import argparse
import json
from pathlib import Path
import subprocess

import yaml

from scripts import ci_schema_bundle as schema_bundle

OWNED_SYSTEM_TABLES = frozenset({"directus_users", "directus_sessions"})
VENDOR_STATE = (
    "directus_access", "directus_activity", "directus_collections", "directus_extensions",
    "directus_fields", "directus_files", "directus_flows", "directus_folders",
    "directus_operations", "directus_permissions", "directus_policies", "directus_relations",
    "directus_revisions", "directus_roles", "directus_sessions", "directus_webhooks",
)
DIRECTUS_PERMISSIONS = """
SELECT coalesce(jsonb_agg(to_jsonb(grant_row) ORDER BY to_jsonb(grant_row)), '[]'::jsonb)
FROM (
    SELECT permission.collection, permission.action, policy.name AS policy,
           permission.fields, permission.permissions, permission.validation, permission.presets
      FROM public.directus_permissions AS permission
      LEFT JOIN public.directus_policies AS policy ON policy.id = permission.policy
) AS grant_row;
"""


def psql(sql: str) -> str:
    """Read from the canonical isolated schema producer."""
    return schema_bundle.compose(
        "exec", "-T", "cms-database", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1",
        "-U", "openmates", "-d", "openmates", input_bytes=sql.encode(),
    ).stdout.decode()


def expected_tables(plan_file: Path) -> set[str]:
    """Resolve the reviewed YAML and SQL-only table inventory from the plan."""
    plan = yaml.safe_load(plan_file.read_bytes())
    inventory = plan["phase_1"]["database_inventory"]
    declared = {name for names in inventory["collections_by_schema_file"].values() for name in names}
    return declared | set(inventory["sql_only_tables"]) | OWNED_SYSTEM_TABLES


def capture(output: Path) -> None:
    """Record DDL and Directus metadata counts without retaining any product rows."""
    schema_bundle.require_runner()
    source = schema_bundle.run("git", "rev-parse", "HEAD").stdout.decode().strip()
    profile = schema_bundle.producer_profile(source)
    schema_bundle.write_profile(profile)
    try:
        schema_bundle.start_producer(profile)
        catalog = json.loads(psql(Path(__file__).with_name("catalog.sql").read_text()))
        tables = {name for name, metadata in catalog["relations"].items() if metadata["kind"] in {"r", "p"}}
        expected = expected_tables(schema_bundle.ROOT / "docs/plans/replace-directus/plan.yml")
        counts = {
            name: int(psql(f'SELECT count(*) FROM public."{name}";'))
            for name in VENDOR_STATE if name in tables
        }
        missing = sorted(expected - tables)
        additional = sorted(table for table in tables - expected if not table.startswith("directus_"))
        schema_only = schema_bundle.compose(
            "exec", "-T", "cms-database", "pg_dump", "--schema-only", "--no-owner",
            "--no-privileges", "-U", "openmates", "-d", "openmates",
        ).stdout
        output.mkdir(parents=True, exist_ok=True)
        (output / "postgres-schema.sql").write_bytes(schema_only)
        (output / "catalog.json").write_text(json.dumps({
            "source": source, "catalog": catalog, "directus_metadata_count": counts,
            "directus_permissions": json.loads(psql(DIRECTUS_PERMISSIONS)),
            "missing_expected_tables": missing, "additional_openmates_tables": additional,
        }, indent=2, sort_keys=True) + "\n")
        print(f"Captured {len(tables)} tables. Missing from Postgres: {missing}. Unmapped: {additional}.")
        if missing or additional:
            raise SystemExit("Source and isolated schema catalogs differ. Review the catalog artifact.")
    finally:
        try:
            schema_bundle.compose("down", "--volumes", "--remove-orphans")
        except subprocess.CalledProcessError:
            print("Isolated schema producer teardown failed", flush=True)
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    capture(parser.parse_args().output)
