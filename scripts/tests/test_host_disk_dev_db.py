"""Rule dev-db-history: old dev database revisions go in batches, nothing else is touched."""
from scripts import host_disk_dev_db as dev_db


def _fake(monkeypatch, *, eligible, batches, sizes, counts=()):
    sent = []
    counts = list(counts)
    sizes = list(sizes)
    batches = list(batches)

    def psql(sql):
        sent.append(sql)
        if "pg_total_relation_size" in sql:
            return str(sizes.pop(0))
        if "select count(*) from directus_revisions r join" in sql:
            return str(eligible)
        if sql.strip() == dev_db.COUNT:
            return str(counts.pop(0))
        if "returning 1" in sql:
            return f"BEGIN\nSET\n{batches.pop(0)}\nCOMMIT"
        return ""

    monkeypatch.setattr(dev_db, "_available", lambda: "")
    monkeypatch.setattr(dev_db, "_psql", psql)
    return sent


# contract-test: tooling
def test_old_revisions_go_in_batches_then_the_table_is_vacuumed(monkeypatch):
    sent = _fake(monkeypatch, eligible=45_000, batches=[20_000, 20_000, 5_000],
                 sizes=[14 * 1024 ** 3, 3 * 1024 ** 3, 200 * 1024 ** 2])
    report = dev_db.run(apply=True)
    assert report["deleted_rows"] == 45_000 and report["vacuum_full"] is True
    assert report["reclaimed_bytes"] == 14 * 1024 ** 3 - 200 * 1024 ** 2
    deletes = [sql for sql in sent if "returning 1" in sql]
    assert len(deletes) == 3 and all("interval '7 days'" in sql and "limit 20000" in sql for sql in deletes)
    assert all("directus_revisions" in sql for sql in sent if sql.lstrip().lower().startswith(("delete", "vacuum", "update")))


# contract-test: tooling
def test_dry_run_and_nothing_old_change_nothing(monkeypatch):
    sent = _fake(monkeypatch, eligible=10, batches=[], sizes=[100])
    assert dev_db.run(apply=False) == {"rule": "dev-db-history", "applied": False, "deleted_rows": 0,
                                       "reclaimed_bytes": 0, "eligible_rows": 10}
    assert not any("returning 1" in sql or "vacuum" in sql for sql in sent)
    _fake(monkeypatch, eligible=0, batches=[], sizes=[100])
    assert dev_db.run(apply=True)["applied"] is False


# contract-test: tooling
def test_rule_does_nothing_off_the_dev_host_or_without_the_table(monkeypatch):
    monkeypatch.setattr(dev_db, "_available", lambda: "no directus_revisions table")
    monkeypatch.setattr(dev_db, "_psql", lambda sql: (_ for _ in ()).throw(AssertionError(sql)))
    assert dev_db.run(apply=True)["skipped"] == "no directus_revisions table"


# contract-test: tooling
def test_a_large_backlog_rebuilds_the_table_instead_of_deleting_row_by_row(monkeypatch):
    sent = _fake(monkeypatch, eligible=3_000_000, batches=[], sizes=[14 * 1024 ** 3, 229 * 1024 ** 2, 229 * 1024 ** 2],
                 counts=[3_042_000, 42_000])
    report = dev_db.run(apply=True)
    assert report["rebuilt"] is True and report["deleted_rows"] == 3_000_000
    assert not any("returning 1" in sql for sql in sent) and "vacuum_full" not in report
    rebuild = next(sql for sql in sent if "truncate directus_revisions" in sql)
    assert "interval '7 days'" in rebuild and "keep_rev" in rebuild and rebuild.index("lock table") < rebuild.index("truncate")
