"""Trigger side-effect grant check for routing writes to the Rust items writer."""

from scripts import data_layer_trigger_grants as grants

# contract-test-file: infrastructure

FUNCTIONS = {
    "task_changed": "BEGIN PERFORM record_change(NEW); UPDATE tasks SET version = 1; RETURN NEW; END",
    "record_change": (
        "BEGIN INSERT INTO public.sync_clocks (scope) VALUES (1) ON CONFLICT (scope) DO UPDATE SET revision = 2;"
        " insert into sync_changes(scope) values (1); END"
    ),
    "cleanup": "BEGIN DELETE FROM \"old_rows\" WHERE id = OLD.id; RETURN OLD; END",
}
TABLES = {"tasks", "sync_clocks", "sync_changes", "old_rows"}


def test_follows_called_functions_and_ignores_non_tables():
    writes = grants.trigger_writes(FUNCTIONS, "task_changed")
    assert ("INSERT", "sync_clocks") in writes and ("INSERT", "sync_changes") in writes
    needed = grants.required_grants(FUNCTIONS, [("tasks", "task_changed")], ["tasks"], TABLES)
    assert set(needed) == {("INSERT", "sync_clocks"), ("INSERT", "sync_changes"), ("UPDATE", "tasks")}
    assert needed[("INSERT", "sync_clocks")] == {"tasks:task_changed"}


def test_only_triggers_on_routed_tables_count():
    triggers = [("tasks", "task_changed"), ("archive", "cleanup")]
    assert set(grants.required_grants(FUNCTIONS, triggers, ["archive"], TABLES)) == {("DELETE", "old_rows")}
    assert grants.required_grants(FUNCTIONS, triggers, ["other"], TABLES) == {}


def test_reports_only_privileges_the_writer_lacks():
    answers = iter([
        '{"task_changed": "BEGIN INSERT INTO sync_clocks VALUES (1); DELETE FROM old_rows; END"}',
        '[["tasks", "task_changed"]]',
        "tasks\nsync_clocks\nold_rows",
        "INSERT sync_clocks\n",
    ])
    sent = []

    def psql(sql):
        sent.append(sql)
        return next(answers)

    assert grants.missing_grants(psql, ["tasks"]) == ["INSERT on sync_clocks (trigger tasks:task_changed)"]
    assert "has_table_privilege('om_data_items_write'" in sent[-1]  # DELETE is table-level only
    assert "('DELETE','old_rows')" in sent[-1] and "('INSERT','sync_clocks')" in sent[-1]


def test_no_trigger_writes_means_no_privilege_query():
    answers = iter(["{}", "[]", "tasks"])
    assert grants.missing_grants(lambda sql: next(answers), ["tasks"]) == []
