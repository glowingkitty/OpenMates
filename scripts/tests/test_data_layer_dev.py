"""Contracts for the dev data-layer provisioning and switch helper."""

import ast
import stat
from types import SimpleNamespace

import pytest

from scripts import data_layer_dev as helper

# contract-test-file: infrastructure


def test_update_env_replaces_in_place_keeps_other_lines_and_mode(tmp_path):
    path = tmp_path / ".env"
    path.write_text("# comment\nKEEP=1\nOPENMATES_DATA_ITEMS_BACKEND=directus\nOPENMATES_DATA_ITEMS_BACKEND=old\n")
    path.chmod(0o640)
    helper.update_env(path, {"OPENMATES_DATA_ITEMS_BACKEND": "rust", "NEW_KEY": "x"})
    assert path.read_text() == "# comment\nKEEP=1\nOPENMATES_DATA_ITEMS_BACKEND=rust\nNEW_KEY=x\n"
    assert stat.S_IMODE(path.stat().st_mode) == 0o640
    assert helper.read_env(path)["OPENMATES_DATA_ITEMS_BACKEND"] == "rust"


def test_update_env_refuses_values_that_would_inject_lines(tmp_path):
    with pytest.raises(ValueError):
        helper.update_env(tmp_path / ".env", {"A": "1\nB=2"})


def test_rollback_flips_every_rust_switch_of_the_area_back_to_directus():
    for config in helper.AREAS.values():
        backends = {key for key, value in config["rust"].items() if value == "rust"}
        directus_backends = {key for key in config["directus"] if "COLLECTIONS" not in key}
        assert backends == directus_backends
        assert all(config["directus"][key] == "directus" for key in directus_backends)


# Routed, but not compared with Directus: the table has no schema in this repository.
# It exists only on servers where it was added by hand, for a manual backfill script.
UNCOMPARED_WRITE_COLLECTIONS = {"newsletter_deliveries"}


def _parity_write_collections() -> list[str]:
    source = (helper.REPO / "backend/core/data_layer/tests/items_gateway_write_cases.py").read_text()
    assignment = next(node for node in ast.parse(source).body
                      if isinstance(node, ast.Assign) and node.targets[0].id == "WRITE_COLLECTIONS")
    return list(ast.literal_eval(assignment.value))


def test_areas_route_only_parity_tested_write_collections():
    tested = _parity_write_collections()
    chat = helper.AREAS["chat"]["rust"]["OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS"].split(",")
    voice = helper.AREAS["voice"]["rust"]["OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS"].split(",")
    files = helper.AREAS["files"]["rust"]["OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS"].split(",")
    everyday = helper.AREAS["writes"]["rust"]["OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS"].split(",")
    workflow = helper.AREAS["workflow-writes"]["rust"]["OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS"].split(",")
    routed = everyday + workflow
    assert [name for name in routed if name not in UNCOMPARED_WRITE_COLLECTIONS] == tested
    assert UNCOMPARED_WRITE_COLLECTIONS <= set(routed)
    schemas = "\n".join(path.read_text() for path in (helper.REPO / "backend/core/directus/schemas").glob("*.yml"))
    assert not [name for name in UNCOMPARED_WRITE_COLLECTIONS if name in schemas], "compare it now that it has a schema"
    assert files == tested[:len(files)] and voice == tested[:len(voice)] and chat == tested[:len(chat)]
    assert len(chat) < len(voice) < len(files) < len(everyday)
    # Billing records, admin grants and /users never move with the everyday writes.
    assert not {"invoices", "credit_notes", "gift_cards", "redeemed_gift_cards", "server_admins",
                "directus_users"} & set(everyday)
    for area, config in helper.AREAS.items():
        # Writes never use the wildcard; only the dedicated reads area routes every read.
        for key, value in config["rust"].items():
            if key.endswith("_WRITE_COLLECTIONS"):
                assert "*" not in value
        if area != "reads":
            assert "*" not in config["rust"].get("OPENMATES_DATA_ITEMS_COLLECTIONS", "")


def test_voice_rollback_keeps_chat_on_rust_and_drops_only_speech_tables():
    voice = helper.AREAS["voice"]
    assert "OPENMATES_DATA_ITEMS_BACKEND" not in voice["directus"]
    assert voice["directus"]["OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS"] == helper.CHAT_COLLECTIONS


def test_workflow_rollback_leaves_everyday_writes_on_rust():
    workflow = helper.AREAS["workflow-writes"]
    assert workflow["directus"] == {"OPENMATES_DATA_WORKFLOW_WRITE_COLLECTIONS": ""}


def test_server_admins_use_a_separate_write_credential_and_switch():
    admins = helper.AREAS["server-admins"]
    assert admins["requires"] == ("reads", "rust")
    assert admins["directus"] == {"OPENMATES_SERVER_ADMIN_WRITE_BACKEND": "directus"}
    (writer,) = admins["workloads"]
    assert writer.group == "om_data_server_admin_write"
    assert writer.token_env == "OPENMATES_DATA_SERVER_ADMIN_TOKEN"


def test_voice_switch_is_refused_while_chat_is_on_directus(tmp_path, monkeypatch):
    env = tmp_path / ".env"
    env.write_text("OPENMATES_DATA_URL=http://data-layer:8073/\nOPENMATES_DATA_ITEMS_TOKEN=a\n"
                   "OPENMATES_DATA_ITEMS_WRITE_TOKEN=b\nOPENMATES_DATA_ITEMS_BACKEND=directus\n")
    monkeypatch.setattr(helper, "ROOT_ENV", env)
    monkeypatch.setattr(helper, "pending_migrations", lambda: [])
    monkeypatch.setattr(helper, "python_services", lambda: pytest.fail("must refuse before touching services"))
    with pytest.raises(RuntimeError, match="Switch chat to rust before voice"):
        helper.switch("voice", "rust", "s1", dry_run=True)


def test_apply_migrations_runs_the_schema_tool_and_reports_applied_files(monkeypatch):
    calls = []

    def fake(args, **kwargs):
        calls.append((args, kwargs.get("env")))
        if args[1] == "exec":
            return "owner\nsecret\nopenmates"
        return "adopted an existing database\napplied 0105_x.sql\nschema is current: 1 applied, 0 recorded\n"

    monkeypatch.setattr(helper, "_docker_output", fake)
    monkeypatch.setenv("OPENMATES_DATA_LAYER_IMAGE", "data-layer:test")
    assert helper.apply_migrations() == ["0105_x.sql"]
    args, env = calls[-1]
    assert args[-2:] == ["data-layer:test", "migrate"] or args[-3:] == ["data-layer:test", "migrate"][-3:]
    assert "secret" not in " ".join(args) and "secret" in env["OPENMATES_SCHEMA_DATABASE_URL"]

def _root_env(tmp_path, monkeypatch, **switches):
    """Root env with chat fully on Rust, overridden by ``switches``."""
    switches = {**helper.AREAS["chat"]["rust"], **switches}
    lines = ["OPENMATES_DATA_URL=http://data-layer:8073/", "OPENMATES_DATA_ITEMS_TOKEN=a",
             "OPENMATES_DATA_ITEMS_WRITE_TOKEN=b", *(f"{k}={v}" for k, v in switches.items())]
    env = tmp_path / ".env"
    env.write_text("\n".join(lines) + "\n")
    monkeypatch.setattr(helper, "ROOT_ENV", env)
    # The trigger grant check reads the dev database; tests decide its answer.
    monkeypatch.setattr(helper.data_layer_trigger_grants, "missing_grants", lambda psql, tables: [])
    monkeypatch.setattr(helper, "pending_migrations", lambda: [])


def test_files_switch_is_refused_until_voice_tables_are_routed(tmp_path, monkeypatch):
    _root_env(tmp_path, monkeypatch, OPENMATES_DATA_ITEMS_BACKEND="rust",
              OPENMATES_DATA_ITEMS_COLLECTIONS=helper.CHAT_COLLECTIONS,
              OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS=helper.CHAT_COLLECTIONS)
    monkeypatch.setattr(helper, "python_services", lambda: pytest.fail("must refuse before touching services"))
    with pytest.raises(RuntimeError, match="Switch voice to rust before files"):
        helper.switch("files", "rust", "s1", dry_run=True)


def test_switching_an_active_area_again_is_allowed(tmp_path, monkeypatch):
    _root_env(tmp_path, monkeypatch, OPENMATES_DATA_ITEMS_BACKEND="rust",
              OPENMATES_DATA_ITEMS_COLLECTIONS=helper.FILES_COLLECTIONS,
              OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS=helper.FILES_COLLECTIONS)
    monkeypatch.setattr(helper, "python_services", lambda: ["api"])
    helper.switch("files", "rust", "s1", dry_run=True)
    helper.switch("voice", "rust", "s1", dry_run=True)


def test_several_areas_share_one_restart_and_one_env_write(tmp_path, monkeypatch):
    """Each restart rebuilds every Python service, so a batch restarts once."""
    _root_env(tmp_path, monkeypatch, OPENMATES_ACCOUNT_SESSION_LOGIN_TOKEN="t",
              OPENMATES_SPECIFICATION_WRITE_TOKEN="t")
    monkeypatch.setattr(helper, "python_services", lambda: ["api", "task-scheduler"])
    monkeypatch.setattr(helper, "AREAS", {
        **helper.AREAS,
        "first": {"workloads": [], "rust": {"OPENMATES_FIRST_BACKEND": "rust"}, "directus": {}},
        "second": {"workloads": [], "rust": {"OPENMATES_SECOND_BACKEND": "rust"}, "directus": {},
                   "requires": ("first", "rust")},
    })
    restarts = []
    monkeypatch.setattr(helper.subprocess, "run", lambda command, **kw: restarts.append(command))
    helper.switch(["first", "second"], "rust", "s1", dry_run=False)
    assert len(restarts) == 1 and restarts[0].count("--service") == 2
    env = helper.read_env(helper.ROOT_ENV)
    assert env["OPENMATES_FIRST_BACKEND"] == env["OPENMATES_SECOND_BACKEND"] == "rust"


def test_a_refused_area_in_a_batch_changes_nothing(tmp_path, monkeypatch):
    _root_env(tmp_path, monkeypatch)
    monkeypatch.setattr(helper, "AREAS", {
        **helper.AREAS,
        "first": {"workloads": [], "rust": {"OPENMATES_FIRST_BACKEND": "rust"}, "directus": {}},
        "second": {"workloads": [], "rust": {"OPENMATES_SECOND_BACKEND": "rust"}, "directus": {},
                   "requires": ("first", "rust")},
    })
    monkeypatch.setattr(helper, "python_services", lambda: pytest.fail("must refuse before touching services"))
    # The prerequisite must come first in the batch.
    with pytest.raises(RuntimeError, match="Switch first to rust before second"):
        helper.switch(["second", "first"], "rust", "s1", dry_run=False)
    assert "OPENMATES_FIRST_BACKEND" not in helper.read_env(helper.ROOT_ENV)


def test_all_reads_keep_write_lists_and_roll_back_to_files(tmp_path, monkeypatch):
    rust = helper.AREAS["reads"]["rust"]
    assert rust == {"OPENMATES_DATA_ITEMS_COLLECTIONS": "*"}
    assert helper.AREAS["reads"]["directus"] == {"OPENMATES_DATA_ITEMS_COLLECTIONS": helper.FILES_COLLECTIONS}
    # With every read routed, re-running an earlier area's switch is still allowed.
    _root_env(tmp_path, monkeypatch, OPENMATES_DATA_ITEMS_BACKEND="rust",
              OPENMATES_DATA_ITEMS_COLLECTIONS="*",
              OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS=helper.FILES_COLLECTIONS)
    monkeypatch.setattr(helper, "python_services", lambda: ["api"])
    helper.switch("reads", "rust", "s1", dry_run=True)
    helper.switch("files", "rust", "s1", dry_run=True)


def test_writes_require_all_reads_and_roll_back_to_the_files_list(tmp_path, monkeypatch):
    writes = helper.AREAS["writes"]
    assert writes["requires"] == ("reads", "rust")
    assert writes["directus"] == {"OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS": helper.FILES_COLLECTIONS}
    _root_env(tmp_path, monkeypatch, OPENMATES_DATA_ITEMS_BACKEND="rust",
              OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS=helper.FILES_COLLECTIONS)
    monkeypatch.setattr(helper, "python_services", lambda: ["api"])
    with pytest.raises(RuntimeError, match="Switch reads to rust before writes"):
        helper.switch("writes", "rust", "s1", dry_run=True)


def test_writes_switch_is_refused_while_a_trigger_needs_a_missing_grant(tmp_path, monkeypatch):
    _root_env(tmp_path, monkeypatch, OPENMATES_DATA_ITEMS_BACKEND="rust", OPENMATES_DATA_ITEMS_COLLECTIONS="*",
              OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS=helper.FILES_COLLECTIONS)
    seen = []

    def gaps(psql, tables):
        seen.append(tables)
        return ["INSERT on project_task_sync_clocks (trigger user_tasks:project_task_sync_task_changed)"]

    monkeypatch.setattr(helper.data_layer_trigger_grants, "missing_grants", gaps)
    monkeypatch.setattr(helper, "python_services", lambda: ["api"])
    with pytest.raises(RuntimeError, match="lacks grants that triggers need: INSERT on project_task_sync_clocks"):
        helper.switch("writes", "rust", "s1", dry_run=True)
    assert "user_tasks" in seen[0]


def test_writes_require_accountability_on_the_running_gateway(tmp_path, monkeypatch):
    _root_env(tmp_path, monkeypatch, OPENMATES_DATA_ITEMS_BACKEND="rust", OPENMATES_DATA_ITEMS_COLLECTIONS="*",
              OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS=helper.FILES_COLLECTIONS)
    monkeypatch.setattr(helper.data_layer_trigger_grants, "missing_grants", lambda psql, tables: [])
    monkeypatch.setattr(helper, "python_services", lambda: ["api"])
    monkeypatch.setattr(helper.subprocess, "run", lambda *args, **kwargs: SimpleNamespace(stdout=""))
    with pytest.raises(RuntimeError, match="restart the data layer with write accountability"):
        helper.switch("writes", "rust", "s1", dry_run=True)

    monkeypatch.setattr(helper.subprocess, "run", lambda *args, **kwargs: SimpleNamespace(stdout="enabled\n"))
    helper.switch("writes", "rust", "s1", dry_run=True)


def test_audit_identity_requires_one_active_account(monkeypatch):
    monkeypatch.setattr(helper, "psql", lambda sql: "0\n")
    with pytest.raises(RuntimeError, match="did not resolve to one active account"):
        helper.provision_audit_identity({"DATABASE_ADMIN_EMAIL": "fixture@example.org"})


def test_privacy_switch_checks_its_own_migration(tmp_path, monkeypatch):
    _root_env(tmp_path, monkeypatch, OPENMATES_DATA_ITEMS_BACKEND="rust", OPENMATES_DATA_ITEMS_COLLECTIONS="*",
              OPENMATES_DATA_PRIVACY_SNAPSHOT_TOKEN="fixture")
    monkeypatch.setattr(helper, "python_services", lambda: ["api"])
    monkeypatch.setattr(helper, "pending_migrations", lambda: ["0024_items_write_accountability.sql"])
    helper.switch("privacy-snapshot", "rust", "s1", dry_run=True)

    monkeypatch.setattr(helper, "pending_migrations", lambda: ["0023_personal_privacy_snapshot.sql"])
    with pytest.raises(RuntimeError, match="pending migrations: 0023_personal_privacy_snapshot.sql"):
        helper.switch("privacy-snapshot", "rust", "s1", dry_run=True)


def test_switch_to_rust_is_refused_while_a_migration_is_not_applied(tmp_path, monkeypatch):
    # A newly routed table gets its grant from a migration; switching first would send
    # its writes to a gateway role that may not touch it yet (permission denied).
    _root_env(tmp_path, monkeypatch, OPENMATES_DATA_ITEMS_BACKEND="rust", OPENMATES_DATA_ITEMS_COLLECTIONS="*",
              OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS=helper.FILES_COLLECTIONS)
    monkeypatch.setattr(helper, "pending_migrations", lambda: ["0019_items_gateway_stats_delivery_writer.sql"])
    monkeypatch.setattr(helper, "python_services", lambda: pytest.fail("must refuse before touching services"))
    with pytest.raises(RuntimeError, match="Run provision --area writes first .pending migrations: 0019_"):
        helper.switch("writes", "rust", "s1", dry_run=True)


def test_pending_migrations_lists_files_missing_from_the_database_ledger(tmp_path, monkeypatch):
    migrations = tmp_path / "migrations"
    migrations.mkdir()
    for name in ("0001_a.sql", "0002_b.sql"):
        (migrations / name).write_text("SELECT 1;")
    monkeypatch.setattr(helper, "MIGRATIONS", migrations)
    monkeypatch.setattr(helper, "psql", lambda sql, **k: "1")
    assert helper.pending_migrations() == ["0002_b.sql"]


def test_a_database_without_the_ledger_never_names_the_missing_table_in_from(monkeypatch):
    statements = []
    monkeypatch.setattr(helper, "psql", lambda sql, **k: statements.append(sql) or "\n")
    assert helper.recorded_versions() == set()
    assert statements and all("FROM openmates_schema" not in sql for sql in statements)


def test_area_catalog_is_current_and_lists_every_migration():
    assert helper.catalog(write=False), "run: python3 scripts/data_layer_dev.py catalog --write"
    built = helper.build_catalog()
    assert built["migrations"] == sorted(built["migrations"]) and built["migrations"][0].startswith("0001_")
    for area in built["areas"].values():
        assert area["migration_through"] is None or area["migration_through"] in built["migrations"]
