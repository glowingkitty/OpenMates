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
_TRANSACTION_WRITERS = (
    ("0040_personal_refund_writer", "PERSONAL_REFUND", "billing_fixture_personal_refund"),
    ("0050_personal_charge_writer", "PERSONAL_CHARGE_WRITE", "billing_fixture_personal_charge"),
)
_BILLING_ACCOUNT_KEY_MIGRATION = "0051_billing_account_key"
# Later grants to the billing item writer; an older candidate may lack them.
_BILLING_GRANT_MIGRATIONS = ("0102_billing_invoice_versions", "0108_billing_purchase_settlement_writer")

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
    if [ -n "${BILLING_FIXTURE_PERSONAL_REFUND:-}" ]; then
        case "$BILLING_FIXTURE_PERSONAL_REFUND" in *[!0-9a-f]*) exit 1;; esac
        printf "CREATE ROLE billing_fixture_personal_refund LOGIN PASSWORD '%s';\n" "$BILLING_FIXTURE_PERSONAL_REFUND"
        printf 'GRANT om_data_personal_refund TO billing_fixture_personal_refund;\n'
    fi
    if [ -n "${BILLING_FIXTURE_PERSONAL_CHARGE_WRITE:-}" ]; then
        case "$BILLING_FIXTURE_PERSONAL_CHARGE_WRITE" in *[!0-9a-f]*) exit 1;; esac
        printf "CREATE ROLE billing_fixture_personal_charge LOGIN PASSWORD '%s';\n" "$BILLING_FIXTURE_PERSONAL_CHARGE_WRITE"
        printf 'GRANT om_data_personal_charge_write TO billing_fixture_personal_charge;\n'
    fi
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
    transaction_migrations = []
    transaction_setup = {}
    transaction_server = {}
    transaction_apps = {}
    for migration, workload, login in _TRANSACTION_WRITERS:
        if not (migrations / f"{migration}.sql").is_file():
            continue
        password, token = secrets.token_hex(32), secrets.token_hex(32)
        transaction_migrations.append(migration)
        transaction_setup[f"BILLING_FIXTURE_{workload}"] = password
        transaction_server[f"OPENMATES_DATA_{workload}_DATABASE_URL"] = (
            f"postgres://{login}:{password}@cms-database:5432/openmates"
        )
        transaction_server[f"OPENMATES_DATA_{workload}_TOKEN"] = token
        transaction_apps[f"OPENMATES_{workload}_BACKEND"] = "rust"
        transaction_apps[f"OPENMATES_DATA_{workload}_TOKEN"] = token
    if (migrations / f"{_BILLING_ACCOUNT_KEY_MIGRATION}.sql").is_file():
        transaction_migrations.append(_BILLING_ACCOUNT_KEY_MIGRATION)
    transaction_migrations.extend(
        name for name in _BILLING_GRANT_MIGRATIONS if (migrations / f"{name}.sql").is_file()
    )
    services["data-layer-setup"] = {
        "image": services["cms-database"]["image"],
        "entrypoint": ["/bin/sh", "-ec", _PROVISION.replace("$", "$$"), "billing-fixtures",
                       *_MIGRATIONS, *transaction_migrations],
        "environment": {
            "PGHOST": "cms-database",
            "PGUSER": "openmates",
            "PGDATABASE": "openmates",
            "PGPASSWORD": database_password,
            "BILLING_FIXTURE_READER": reader_password,
            "BILLING_FIXTURE_WRITER": writer_password,
            "BILLING_FIXTURE_CHARGE_READER": charge_reader_password,
            **transaction_setup,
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
            **transaction_server,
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
            **transaction_apps,
        )
        service.setdefault("depends_on", {})["data-layer"] = {"condition": "service_started"}


def remove_rust_billing(services: dict) -> None:
    """Undo configure_rust_billing so the full Rust data layer can provision from scratch.

    Its migrations are not re-runnable, and the full switch (scripts/ci_data_layer.py)
    covers these billing workloads too with its own logins and tokens.
    """
    services.pop("data-layer-setup", None)
    services.pop("data-layer", None)
    workloads = ["BILLING_ITEMS", "PERSONAL_CHARGE_READ", *(w for _m, w, _l in _TRANSACTION_WRITERS)]
    keys = {"OPENMATES_DATA_URL", "OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN"}
    for workload in workloads:
        keys.update({f"OPENMATES_{workload}_BACKEND", f"OPENMATES_DATA_{workload}_TOKEN"})
    for service in services.values():
        environment = service.get("environment")
        if isinstance(environment, dict):
            for key in keys:
                environment.pop(key, None)
        depends = service.get("depends_on")
        if isinstance(depends, dict):
            depends.pop("data-layer", None)
            depends.pop("data-layer-setup", None)
            if not depends:
                service.pop("depends_on")
