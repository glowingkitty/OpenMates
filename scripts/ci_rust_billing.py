"""Use Rust billing records and charge receipts in disposable private-cloud journeys."""

import secrets
from pathlib import Path

_BILLING_ITEMS_MIGRATION = "0029_billing_item_writer"
_MIGRATIONS = (
    "0008_items_gateway",
    "0011_items_gateway_writer",
    "0012_items_gateway_user_policies",
    "0021_server_admin_grants",
    "0024_items_write_accountability",
    _BILLING_ITEMS_MIGRATION,
    "0034_personal_charge_receipt",
)

_PROVISION = r'''
set -eu
for migration in "$@"; do
    psql -X -v ON_ERROR_STOP=1 --single-transaction --file "/migrations/$migration.sql"
done
for credential in "$BILLING_FIXTURE_READER" "$BILLING_FIXTURE_WRITER" "$BILLING_FIXTURE_CHARGE_READER"; do
    case "$credential" in
        ''|*[!0-9a-f]*) exit 1;;
    esac
done
{
    printf "CREATE ROLE billing_fixture_reader LOGIN PASSWORD '%s';\n" "$BILLING_FIXTURE_READER"
    printf "CREATE ROLE billing_fixture_writer LOGIN PASSWORD '%s';\n" "$BILLING_FIXTURE_WRITER"
    printf "CREATE ROLE billing_fixture_charge_reader LOGIN PASSWORD '%s';\n" "$BILLING_FIXTURE_CHARGE_READER"
    cat <<'SQL'
GRANT om_data_items_read TO billing_fixture_reader;
GRANT om_data_billing_items_write TO billing_fixture_writer;
GRANT om_data_personal_charge_read TO billing_fixture_charge_reader;
INSERT INTO public.openmates_data_audit_identity (actor)
SELECT id FROM public.directus_users WHERE email = 'runtime@example.com' AND status = 'active';
DO $check$
BEGIN
    IF (SELECT count(*) FROM public.openmates_data_audit_identity) <> 1 THEN
        RAISE EXCEPTION 'Isolated billing workload requires one audit actor';
    END IF;
END;
$check$;
SQL
} | psql -X -v ON_ERROR_STOP=1 --single-transaction
'''


def configure_rust_billing(services: dict, source: Path, database_password: str) -> None:
    """Provision private Rust workloads only when the exact candidate has billing writes."""
    data_layer = source / "backend/core/data_layer"
    migrations = data_layer / "migrations"
    if not (migrations / f"{_BILLING_ITEMS_MIGRATION}.sql").is_file():
        return
    reader_password, writer_password = secrets.token_hex(32), secrets.token_hex(32)
    charge_reader_password = secrets.token_hex(32)
    billing_token = secrets.token_hex(32)
    charge_reader_token = secrets.token_hex(32)
    services["data-layer-setup"] = {
        "image": services["cms-database"]["image"],
        "entrypoint": ["/bin/sh", "-ec", _PROVISION.replace("$", "$$"), "billing-fixtures", *_MIGRATIONS],
        "environment": {
            "PGHOST": "cms-database",
            "PGUSER": "openmates",
            "PGDATABASE": "openmates",
            "PGPASSWORD": database_password,
            "BILLING_FIXTURE_READER": reader_password,
            "BILLING_FIXTURE_WRITER": writer_password,
            "BILLING_FIXTURE_CHARGE_READER": charge_reader_password,
        },
        "volumes": [f"{migrations}:/migrations:ro"],
        "depends_on": {"cms-setup": {"condition": "service_completed_successfully"}},
    }
    services["data-layer"] = {
        "build": {"context": str(data_layer)},
        "image": "openmates-ci-data-layer:local",
        "read_only": True,
        "cap_drop": ["ALL"],
        "security_opt": ["no-new-privileges:true"],
        "environment": {
            "OPENMATES_DATA_ITEMS_DATABASE_URL":
                f"postgres://billing_fixture_reader:{reader_password}@cms-database:5432/openmates",
            "OPENMATES_DATA_ITEMS_TOKEN": secrets.token_hex(32),
            "OPENMATES_DATA_BILLING_ITEMS_WRITE_DATABASE_URL":
                f"postgres://billing_fixture_writer:{writer_password}@cms-database:5432/openmates",
            "OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN": billing_token,
            "OPENMATES_DATA_PERSONAL_CHARGE_READ_DATABASE_URL":
                f"postgres://billing_fixture_charge_reader:{charge_reader_password}@cms-database:5432/openmates",
            "OPENMATES_DATA_PERSONAL_CHARGE_READ_TOKEN": charge_reader_token,
            "OPENMATES_DATA_WRITE_ACCOUNTABILITY": "required",
        },
        "depends_on": {"data-layer-setup": {"condition": "service_completed_successfully"}},
    }
    for service in services.values():
        if f"{source}/backend:/app/backend:ro" not in service.get("volumes", []):
            continue
        service["environment"].update(
            OPENMATES_DATA_URL="http://data-layer:8073/",
            OPENMATES_BILLING_ITEMS_BACKEND="rust",
            OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN=billing_token,
            OPENMATES_PERSONAL_CHARGE_READ_BACKEND="rust",
            OPENMATES_DATA_PERSONAL_CHARGE_READ_TOKEN=charge_reader_token,
        )
        service.setdefault("depends_on", {})["data-layer"] = {"condition": "service_started"}
