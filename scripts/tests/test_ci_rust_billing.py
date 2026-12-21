# contract-test-file: tooling
"""Verify that the billing candidate uses fresh isolated workload credentials."""

import subprocess

from scripts.ci_rust_billing import configure_rust_billing


def test_billing_private_cloud_candidate_configures_the_exact_source(tmp_path):
    source = tmp_path / "candidate"
    services = {
        "cms-database": {"image": "postgres:13-alpine"},
        "api": {"volumes": [f"{source}/backend:/app/backend:ro"], "environment": {}},
        "core-worker": {"volumes": [f"{source}/backend:/app/backend:ro"], "environment": {}},
        "runner-gateway": {"environment": {}},
    }
    configure_rust_billing(services, source, "fixture-db")
    assert "data-layer" not in services

    migrations = source / "backend/core/data_layer/migrations"
    migrations.mkdir(parents=True)
    (migrations / "0029_billing_item_writer.sql").touch()
    (migrations / "0034_personal_charge_receipt.sql").touch()
    configure_rust_billing(services, source, "fixture-db")

    assert services["data-layer-setup"]["depends_on"] == {"cms-setup": {"condition": "service_completed_successfully"}}
    provision = services["data-layer-setup"]["entrypoint"][2].replace("$$", "$")
    subprocess.run(["sh", "-n"], input=provision, text=True, check=True)
    rust = services["data-layer"]
    assert rust["build"]["context"] == str(migrations.parent)
    assert "ports" not in rust
    assert rust["environment"]["OPENMATES_DATA_WRITE_ACCOUNTABILITY"] == "required"
    billing_key = "OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN"
    charge_key = "OPENMATES_DATA_PERSONAL_CHARGE_READ_TOKEN"
    for service in ("api", "core-worker"):
        assert services[service]["environment"]["OPENMATES_BILLING_ITEMS_BACKEND"] == "rust"
        assert services[service]["environment"]["OPENMATES_PERSONAL_CHARGE_READ_BACKEND"] == "rust"
        assert services[service]["environment"][billing_key] == rust["environment"][billing_key]
        assert services[service]["environment"][charge_key] == rust["environment"][charge_key]
        assert "data-layer" in services[service]["depends_on"]
    assert services["runner-gateway"]["environment"] == {}
    assert rust["environment"]["OPENMATES_DATA_ITEMS_TOKEN"] != rust["environment"][billing_key]
    assert rust["environment"][billing_key] != rust["environment"][charge_key]
