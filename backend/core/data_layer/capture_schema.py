"""Capture the source-matched schema baseline on a disposable GitHub runner."""

import argparse
import json
import os
from pathlib import Path
import subprocess
from urllib.parse import quote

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
    snapshot = f"""
        BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY;
        SET LOCAL search_path TO pg_catalog;
        SET LOCAL TIME ZONE 'UTC';
        {sql}
        COMMIT;
    """
    return schema_bundle.compose(
        "exec", "-T", "cms-database", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1",
        "-U", "openmates", "-d", "openmates", input_bytes=snapshot.encode(),
    ).stdout.decode()


def expected_tables(plan_file: Path) -> set[str]:
    """Resolve the reviewed YAML and SQL-only table inventory from the plan."""
    plan = yaml.safe_load(plan_file.read_bytes())
    inventory = plan["phase_1"]["database_inventory"]
    declared = {name for names in inventory["collections_by_schema_file"].values() for name in names}
    return declared | set(inventory["sql_only_tables"]) | OWNED_SYSTEM_TABLES


def verify_schema_tool(schema_tool: Path, reference: Path, database: dict) -> None:
    """Prove read-only verification, idempotent stamping and drift refusal."""
    host_port = schema_bundle.compose("port", "cms-database", "5432").stdout.decode().strip()
    if not host_port.startswith("127.0.0.1:"):
        raise RuntimeError("The schema fixture must bind its database to loopback")
    user, password, name = (quote(database[field], safe="") for field in (
        "POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB",
    ))
    env = {**os.environ, "OPENMATES_SCHEMA_DATABASE_URL": f"postgresql://{user}:{password}@{host_port}/{name}"}
    for mode in ("verify", "stamp", "stamp"):
        subprocess.run([schema_tool, mode, reference], env=env, timeout=60, check=True)
    if psql("SELECT count(*) FROM openmates_schema.baseline;").strip() != "1":
        raise RuntimeError("The schema tool must write exactly one baseline receipt")
    schema_bundle.compose(
        "exec", "-T", "cms-database", "psql", "-XAtq", "-v", "ON_ERROR_STOP=1",
        "-U", "openmates", "-d", "openmates",
        input_bytes=b"CREATE TABLE public.openmates_ci_schema_drift (extra integer);",
    )
    failure = subprocess.run(
        [schema_tool, "stamp", reference], env=env, timeout=60,
        capture_output=True, text=True, check=False,
    )
    if failure.returncode == 0 or "installed schema differs" not in failure.stderr:
        raise RuntimeError("The schema tool failed to report unexpected database drift")


def capture(output: Path, schema_tool: Path) -> None:
    """Record DDL and Directus metadata counts without retaining any product rows."""
    schema_bundle.require_runner()
    source = schema_bundle.run("git", "rev-parse", "HEAD").stdout.decode().strip()
    profile = schema_bundle.producer_profile(source)
    profile["services"]["cms-database"]["ports"] = ["127.0.0.1::5432"]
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
        reference = output / "catalog.json"
        reference.write_text(json.dumps({
            "source": source, "catalog": catalog, "directus_metadata_count": counts,
            "directus_permissions": json.loads(psql(DIRECTUS_PERMISSIONS)),
            "missing_expected_tables": missing, "additional_openmates_tables": additional,
        }, indent=2, sort_keys=True) + "\n")
        print(f"Captured {len(tables)} tables. Missing from Postgres: {missing}. Unmapped: {additional}.")
        if missing or additional:
            raise SystemExit("Source and isolated schema catalogs differ. Review the catalog artifact.")
        verify_schema_tool(schema_tool, reference, profile["services"]["cms-database"]["environment"])
    finally:
        try:
            schema_bundle.compose("down", "--volumes", "--remove-orphans")
        except subprocess.CalledProcessError:
            print("Isolated schema producer teardown failed", flush=True)
            raise


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--schema-tool", type=Path, required=True)
    args = parser.parse_args()
    capture(args.output, args.schema_tool)
