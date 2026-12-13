"""Capture the source-matched schema baseline on a disposable GitHub runner."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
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


def psql(sql: str, *, database: str = "openmates") -> str:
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
        "-U", "openmates", "-d", database, input_bytes=snapshot.encode(),
    ).stdout.decode()


def expected_tables(plan_file: Path) -> set[str]:
    """Resolve the reviewed YAML and SQL-only table inventory from the plan."""
    plan = yaml.safe_load(plan_file.read_bytes())
    inventory = plan["phase_1"]["database_inventory"]
    declared = {name for names in inventory["collections_by_schema_file"].values() for name in names}
    return declared | set(inventory["sql_only_tables"]) | OWNED_SYSTEM_TABLES


def restore_reference(ddl: bytes, read_catalog: str) -> dict:
    """Derive the exact fresh catalog through PostgreSQL's own restore parser."""
    database = "openmates_ci_reference_restore"
    schema_bundle.compose(
        "exec", "-T", "cms-database", "createdb", "-U", "openmates",
        "--template=template0", database,
    )
    schema_bundle.compose(
        "exec", "-T", "cms-database", "psql", "-Xq", "-v", "ON_ERROR_STOP=1",
        "-U", "openmates", "-d", database, input_bytes=ddl,
    )
    return json.loads(psql(read_catalog, database=database))


def canonical_indexes(indexes: list[dict]) -> list[dict]:
    """Normalize the known PostgreSQL cast and BETWEEN renderings."""
    original = "((warning_count >= 1) AND (warning_count <= 3))"
    restored = "(warning_count >= 1) AND (warning_count <= 3)"
    known_predicate = f" WHERE ({original} AND (closed_at IS NULL) AND (warning_manual_review_at IS NULL))"
    restored_predicate = f" WHERE ({restored} AND (closed_at IS NULL) AND (warning_manual_review_at IS NULL))"
    normalized = []
    for index in indexes:
        definition = schema_bundle.canonicalize_pg_dump_sql(index["definition"].encode()).decode()
        # PostgreSQL lowers BETWEEN to two comparisons and flattens the inner AND on restore.
        if index["name"] == "storage_billing_owner_dunning_due_idx" and definition.endswith(known_predicate):
            definition = definition.removesuffix(known_predicate) + restored_predicate
        normalized.append({**index, "definition": definition})
    return normalized


def verify_schema_tool(schema_tool: Path, reference: Path, database: dict) -> None:
    """Prove baseline verification, idempotent stamping, drift and fresh initialization."""
    host_port = schema_bundle.compose("port", "cms-database", "5432").stdout.decode().strip()
    if not host_port.startswith("127.0.0.1:"):
        raise RuntimeError("The schema fixture must bind its database to loopback")
    user, password, name = (quote(database[field], safe="") for field in (
        "POSTGRES_USER", "POSTGRES_PASSWORD", "POSTGRES_DB",
    ))
    db_origin = f"postgresql://{user}:{password}@{host_port}"
    env = {**os.environ, "OPENMATES_SCHEMA_DATABASE_URL": f"{db_origin}/{name}"}
    for mode in ("verify", "stamp", "stamp"):
        subprocess.run([schema_tool, mode, reference], env=env, timeout=60, check=True)
    if psql("SELECT count(*) FROM openmates_schema.baseline;").strip() != "1":
        raise RuntimeError("The schema tool must write exactly one baseline receipt")
    init_command = [schema_tool, "init-empty", reference, reference.with_name("postgres-schema.sql")]
    existing = subprocess.run(
        init_command, env=env, timeout=60, capture_output=True, text=True, check=False,
    )
    if existing.returncode == 0 or "initialization requires an empty database" not in existing.stderr:
        raise RuntimeError("Schema initialization must refuse any populated database")

    fresh_db = "openmates_ci_rust_empty"
    schema_bundle.compose(
        "exec", "-T", "cms-database", "createdb", "-U", "openmates",
        "--template=template0", fresh_db,
    )
    fresh_env = {**env, "OPENMATES_SCHEMA_DATABASE_URL": f"{db_origin}/{fresh_db}"}
    subprocess.run(init_command, env=fresh_env, timeout=90, check=True)
    if psql("SELECT count(*) FROM public.directus_users;", database=fresh_db).strip() != "0":
        raise RuntimeError("Fresh schema initialization unexpectedly created product rows")
    subprocess.run([schema_tool, "verify", reference], env=fresh_env, timeout=60, check=True)
    verify_versioned_migrations(schema_tool, reference, fresh_env, fresh_db)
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


def verify_versioned_migrations(tool: Path, reference: Path, env: dict, database: str) -> None:
    """Prove ordered, repeatable and atomic DDL against the fresh fixture."""
    with TemporaryDirectory() as directory:
        first = Path(directory) / "0001_create_probe.sql"
        second = Path(directory) / "0002_rollback_probe.sql"
        first.write_text("CREATE TABLE public.openmates_ci_version_probe (id integer PRIMARY KEY);")
        second.write_text(
            "CREATE TABLE public.openmates_ci_rollback_probe (id integer);\n"
            "ALTER TABLE public.openmates_ci_missing ADD COLUMN fails integer;\n"
        )

        def apply(path: Path, expected_failure: str | None = None) -> None:
            result = subprocess.run(
                [tool, "apply", reference, path], env=env, timeout=60,
                capture_output=True, text=True, check=False,
            )
            if expected_failure:
                if result.returncode == 0 or expected_failure not in result.stderr:
                    raise RuntimeError(f"Expected {path.name} to fail with {expected_failure!r}: {result.stderr}")
            elif result.returncode:
                raise RuntimeError(f"Could not apply {path.name}: {result.stderr}")

        apply(second, "out of sequence")
        apply(first)
        apply(first)
        subprocess.run([tool, "verify", reference], env=env, timeout=60, check=True)
        first.write_text("CREATE TABLE public.openmates_ci_version_probe (id bigint PRIMARY KEY);")
        apply(first, "different checksum")
        apply(second, "failed and was rolled back")
        if psql("SELECT count(*) FROM openmates_schema.migrations;", database=database).strip() != "1":
            raise RuntimeError("Expected exactly one committed migration receipt")
        if psql(
            "SELECT to_regclass('public.openmates_ci_rollback_probe') IS NULL;", database=database
        ).strip() != "t":
            raise RuntimeError("A failed migration left a partial table")
        second.write_text("CREATE TABLE public.openmates_ci_commit_probe (id integer);\nCOMMIT;\n")
        apply(second, "failed and was rolled back")
        if psql(
            "SELECT to_regclass('public.openmates_ci_commit_probe') IS NULL;", database=database
        ).strip() != "t":
            raise RuntimeError("A migration committed before its receipt")
        subprocess.run([tool, "verify", reference], env=env, timeout=60, check=True)


def capture(output: Path, schema_tool: Path) -> None:
    """Record DDL and Directus metadata counts without retaining any product rows."""
    schema_bundle.require_runner()
    source = schema_bundle.run("git", "rev-parse", "HEAD").stdout.decode().strip()
    profile = schema_bundle.producer_profile(source)
    profile["services"]["cms-database"]["ports"] = ["127.0.0.1::5432"]
    schema_bundle.write_profile(profile)
    try:
        schema_bundle.start_producer(profile)
        read_catalog = Path(__file__).with_name("catalog.sql").read_text()
        catalog = json.loads(psql(read_catalog))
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
            "-U", "openmates", "-d", "openmates",
        ).stdout
        output.mkdir(parents=True, exist_ok=True)
        (output / "postgres-schema.sql").write_bytes(schema_only)
        fresh_catalog = restore_reference(schema_only, read_catalog)
        reference = output / "catalog.json"
        reference.write_text(json.dumps({
            "source": source, "catalog": catalog, "fresh_catalog": fresh_catalog,
            "directus_metadata_count": counts,
            "ddl_sha256": hashlib.sha256(schema_only).hexdigest(),
            "directus_permissions": json.loads(psql(DIRECTUS_PERMISSIONS)),
            "missing_expected_tables": missing, "additional_openmates_tables": additional,
        }, indent=2, sort_keys=True) + "\n")
        print(f"Captured {len(tables)} tables. Missing from Postgres: {missing}. Unmapped: {additional}.")
        if missing or additional:
            raise SystemExit("Source and isolated schema catalogs differ. Review the catalog artifact.")
        expected = {**catalog, "indexes": canonical_indexes(catalog["indexes"])}
        actual = {**fresh_catalog, "indexes": canonical_indexes(fresh_catalog["indexes"])}
        changed = sorted(key for key in expected if expected[key] != actual[key])
        if changed:
            raise SystemExit(f"Schema-only restore changed catalog sections: {', '.join(changed)}. Review the catalog artifact.")
        schema_bundle.compose("stop", "cms")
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
