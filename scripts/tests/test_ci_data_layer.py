# contract-test-file: tooling
"""Tooling tests for the opt-in Rust data layer of the isolated CI stack.

The default stack must stay untouched; the opt-in adds the data-layer service,
routes every area and keeps credentials out of printed output.
"""

from pathlib import Path
from types import SimpleNamespace

import pytest

from scripts import ci_data_layer, data_layer_dev


def profile():
    api = {"image": ci_data_layer.API_IMAGE, "environment": {"DATABASE_ADMIN_EMAIL": "ci@example.org"}}
    return {"services": {"api": api, "core-worker": {"image": ci_data_layer.API_IMAGE},
                         "cms": {"image": "cms", "environment": {"SECRET": "ci-signing-secret"}},
                         "cms-database": {"image": "postgres"}}}


def test_requested_only_when_selected():
    assert not ci_data_layer.requested({})
    assert not ci_data_layer.requested({"CI_DATA_LAYER": "directus"})
    assert ci_data_layer.requested({"CI_DATA_LAYER": "rust"})


def test_routing_covers_every_area_and_cumulative_writes():
    env = ci_data_layer.routing_env()
    assert env["OPENMATES_DATA_ITEMS_COLLECTIONS"] == "*"
    for config in data_layer_dev.AREAS.values():
        for key, value in config["rust"].items():
            if key.endswith("_WRITE_COLLECTIONS"):
                assert set(value.split(",")) <= set(env[key].split(","))
            elif not key.endswith("_COLLECTIONS"):
                assert env[key] == value


def test_plan_has_random_logins_for_every_workload():
    plan = ci_data_layer.build_plan()
    other = ci_data_layer.build_plan()
    assert len(plan["sql"]) == len(ci_data_layer.workloads())
    assert plan["data_env"] != other["data_env"]
    for workload in ci_data_layer.workloads():
        assert workload.url_env in plan["data_env"]
        if workload.token_env:
            assert plan["api_env"][workload.token_env] == plan["data_env"][workload.token_env]


def test_profile_gets_service_and_switches_only_on_api_image_services():
    p = profile()
    plan = ci_data_layer.build_plan()
    targets = ci_data_layer.apply_profile(p, plan, "/src")
    assert sorted(targets) == ["api", "core-worker"]
    assert p["services"]["data-layer"]["build"]["context"] == "/src/backend/core/data_layer"
    assert p["services"]["api"]["environment"]["OPENMATES_DATA_URL"] == ci_data_layer.DATA_URL
    assert "OPENMATES_DATA_URL" not in p["services"]["cms-database"].get("environment", {})
    with pytest.raises(RuntimeError):
        ci_data_layer.apply_profile({"services": {}}, plan, "/src")



def test_data_layer_sees_the_cms_runtime_settings_but_not_its_secrets():
    p = profile()
    cms_environment = p["services"]["cms"]["environment"]
    cms_environment.update(TEAM_STORAGE_BILLING_ENABLED="1", OPENMATES_DEPLOYMENT_MODE="official_cloud")
    cms_environment["DB_" + "PASSWORD"] = "cms-only-value"
    ci_data_layer.apply_profile(p, ci_data_layer.build_plan(), "/src")
    environment = p["services"]["data-layer"]["environment"]
    assert environment["TEAM_STORAGE_BILLING_ENABLED"] == "1"
    assert environment["OPENMATES_DEPLOYMENT_MODE"] == "official_cloud"
    assert "DB_PASSWORD" not in environment and "SECRET" not in environment

def test_data_layer_carries_the_api_source_identity():
    p = profile()
    p["services"]["api"]["labels"] = {"org.openmates.source": "verified-source"}
    ci_data_layer.apply_profile(p, ci_data_layer.build_plan(), "/src")
    assert p["services"]["data-layer"]["labels"] == {"org.openmates.source": "verified-source"}


def test_enable_orders_steps_and_prints_marker(tmp_path, capsys):
    source = tmp_path
    sql, calls, written = [], [], []

    def run_sql(text, single):
        sql.append((text, single))
        return "1" if "directus_users" in text else ""

    areas = ci_data_layer.enable(
        profile(), str(source),
        compose=lambda *a, **k: calls.append(a), write_profile=written.append, run_sql=run_sql, environ={},
    )
    migrate = [call for call in calls if call[0] == "run"]
    assert len(migrate) == 1 and migrate[0][-2:] == ("data-layer", "migrate")
    assert "/usr/local/bin/openmates-schema" in migrate[0]
    assert not any(text.startswith("SELECT") and single for text, single in sql)
    assert areas == len(data_layer_dev.AREAS) and written
    assert calls[0][:2] == ("build", "data-layer") and "--force-recreate" in calls[-1]
    # The one-shot setup containers must not be recreated with the services.
    assert all("--no-deps" in call for call in calls if call[0] == "up")
    # Directus stops before the api and workers are recreated without it.
    stop = calls.index(("stop", "cms"))
    assert stop < len(calls) - 1 and calls[-1][0] == "up"
    out = capsys.readouterr().out
    assert out.strip() == f"DATA-LAYER-RUST-ON areas={areas} directus=stopped"


def test_enable_refuses_unresolved_service_actor(tmp_path):
    (tmp_path / "backend/core/data_layer/migrations").mkdir(parents=True)
    with pytest.raises(RuntimeError):
        ci_data_layer.enable(profile(), str(tmp_path), compose=lambda *a, **k: None,
                             write_profile=lambda p: None, run_sql=lambda t, s: "0", environ={})


def test_verify_checks_environment():
    env = "\n".join(f"{k}={v}" for k, v in ci_data_layer.routing_env().items())

    def compose(*args, **kwargs):
        if args[-1] == "cms":
            return SimpleNamespace(stdout="")
        return SimpleNamespace(stdout=env if args[-1] == "env" else "abc")

    ci_data_layer.verify(compose)
    with pytest.raises(RuntimeError):
        ci_data_layer.verify(lambda *a, **k: SimpleNamespace(stdout="abc" if a[0] == "ps" else ""))
    # A still-running Directus fails the Rust run.
    with pytest.raises(RuntimeError, match="Directus is still running"):
        ci_data_layer.verify(lambda *a, **k: SimpleNamespace(stdout=env if a[-1] == "env" else "abc"))


def test_workflow_and_submit_flag_exist():
    root = Path(__file__).resolve().parents[2]
    workflow = (root / ".github/workflows/isolated-tests.yml").read_text()
    assert "',data-layer-rust,'" in workflow and "CI_DATA_LAYER" in workflow
    assert "--data-layer" in (root / "scripts/ci_coordinator.py").read_text()


def test_isolated_workflow_stays_within_githubs_dispatch_input_limit():
    """GitHub rejects every dispatch of a workflow with more than 25 inputs."""
    import yaml

    workflow = yaml.safe_load(
        (Path(__file__).resolve().parents[2] / ".github/workflows/isolated-tests.yml").read_text()
    )
    triggers = workflow.get("on") or workflow[True]
    assert len(triggers["workflow_dispatch"]["inputs"]) <= 25


def test_rust_data_layer_rides_in_the_speedups_input_only_for_flagged_jobs():
    from scripts import ci_coordinator

    flagged = ci_coordinator._speedups_input({"owner": "", "data_layer_rust": 1})
    assert "data-layer-rust" in flagged["ci_speedups"].split(",")
    plain = ci_coordinator._speedups_input({"owner": "", "data_layer_rust": 0})
    assert "data-layer-rust" not in plain.get("ci_speedups", "").split(",")


# contract-test: tooling
def test_one_shot_setup_services_are_not_restarted():
    """vault-init shares the API image but only runs once; restarting it fails the stack."""
    p = profile()
    p["services"]["vault-init"] = {"image": ci_data_layer.API_IMAGE}
    p["services"]["api"]["depends_on"] = {"vault-init": {"condition": "service_completed_successfully"}}
    targets = ci_data_layer.apply_profile(p, ci_data_layer.build_plan(), "/src")
    assert sorted(targets) == ["api", "core-worker"]
    assert ci_data_layer.SERVICE not in p["services"]["vault-init"].get("depends_on", {})


# contract-test: tooling
def test_api_services_get_the_cms_signing_secret():
    """Rust session login signs tokens in the API, so it needs the CMS secret."""
    p = profile()
    targets = ci_data_layer.apply_profile(p, ci_data_layer.build_plan(), "/src")
    assert all(p["services"][n]["environment"]["DIRECTUS_SECRET"] == "ci-signing-secret" for n in targets)
    del p["services"]["cms"]
    with pytest.raises(RuntimeError):
        ci_data_layer.apply_profile(p, ci_data_layer.build_plan(), "/src")


def test_gateway_exposes_the_data_layer_without_any_token():
    p = profile()
    p["services"]["runner-gateway"] = {"image": "gateway", "environment": {}, "ports": ["127.0.0.1:8000:8000"]}
    plan = ci_data_layer.build_plan()
    targets = ci_data_layer.apply_profile(p, plan, "/src")
    gateway = p["services"]["runner-gateway"]
    assert targets[-1] == "runner-gateway"
    assert "127.0.0.1:8073:8073" in gateway["ports"]
    assert gateway["environment"] == {"OPENMATES_CI_DATA_LAYER_GATEWAY": "1"}
    assert "data-layer" not in gateway.get("depends_on", {})


def test_fixture_requests_use_the_api_tokens_and_billing_route():
    p = profile()
    ci_data_layer.apply_profile(p, ci_data_layer.build_plan(), "/src")
    env = p["services"]["data-layer"]["environment"]
    url, token = ci_data_layer.fixture_route(p, "/users?limit=2", False)
    assert (url, token) == ("http://localhost:8073/users?limit=2", env["OPENMATES_DATA_ITEMS_TOKEN"])
    url, token = ci_data_layer.fixture_route(p, "/items/invite_codes", True)
    assert (url, token) == ("http://localhost:8073/items/invite_codes", env["OPENMATES_DATA_ITEMS_WRITE_TOKEN"])
    url, token = ci_data_layer.fixture_route(p, "/items/gift_cards", True)
    assert url == "http://localhost:8073/internal/v1/billing-items/gift_cards"
    assert token == env["OPENMATES_DATA_BILLING_ITEMS_WRITE_TOKEN"]
    with pytest.raises(RuntimeError, match="lacks"):
        ci_data_layer.fixture_route({"services": {}}, "/items/invite_codes", True)


def test_without_gateway_the_data_layer_listens_on_runner_loopback_only():
    p = profile()
    targets = ci_data_layer.apply_profile(p, ci_data_layer.build_plan(), "/src")
    assert p["services"]["data-layer"]["ports"] == ["127.0.0.1:8073:8073"]
    assert "runner-gateway" not in targets
