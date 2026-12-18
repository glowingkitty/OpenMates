"""Contracts for the dev data-layer provisioning and switch helper."""

import ast
import stat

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
        assert backends == set(config["directus"])
        assert all(value == "directus" for value in config["directus"].values())


def test_chat_area_routes_the_parity_tested_write_collections():
    source = (helper.REPO / "backend/core/data_layer/tests/items_gateway_write_cases.py").read_text()
    assignment = next(node for node in ast.parse(source).body
                      if isinstance(node, ast.Assign) and node.targets[0].id == "WRITE_COLLECTIONS")
    WRITE_COLLECTIONS = ast.literal_eval(assignment.value)
    chat = helper.AREAS["chat"]["rust"]
    assert chat["OPENMATES_DATA_ITEMS_WRITE_COLLECTIONS"].split(",") == list(WRITE_COLLECTIONS)
    assert "*" not in chat["OPENMATES_DATA_ITEMS_COLLECTIONS"]


def test_migration_ledger_refuses_a_changed_applied_file(tmp_path, monkeypatch):
    migrations = tmp_path / "migrations"
    migrations.mkdir()
    (migrations / "0001_a.sql").write_text("SELECT 1;")
    ledger = tmp_path / "ledger.json"
    calls = []
    monkeypatch.setattr(helper, "MIGRATIONS", migrations)
    monkeypatch.setattr(helper, "LEDGER", ledger)
    monkeypatch.setattr(helper, "psql", lambda sql, single_transaction=False: calls.append(sql) or "")
    assert helper.apply_migrations() == ["0001_a.sql"]
    assert helper.apply_migrations() == []
    assert calls == ["SELECT 1;"]
    (migrations / "0001_a.sql").write_text("SELECT 2;")
    with pytest.raises(RuntimeError, match="changed after it was applied"):
        helper.apply_migrations()
