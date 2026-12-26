"""Engineering DB checks for the chat sync change log (architecture.sync@2).

Runs migrate_chat_sync_feed.sql against a disposable PostgreSQL 13 container
(same major version as the dev database) and exercises the triggers directly
and through the chat-sync Directus extension inside a disposable Directus
image. Opt-in because it starts containers: OPENMATES_DOCKER_DB_TESTS=1.
"""

from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import time
import uuid
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
MIGRATION = ROOT / "backend/core/directus/setup/migrate_chat_sync_feed.sql"
SCHEMA = ROOT / "backend/tests/fixtures/chat_sync_feed_schema.sql"
EXTENSION = ROOT / "backend/core/directus/extensions/chat-sync"
PG_IMAGE = os.getenv("CHAT_SYNC_PG_IMAGE", "postgres:13-alpine")
# Isolated CI has no locally built image; the base image of backend/core/directus/Dockerfile holds the same knex.
DIRECTUS_IMAGE = os.getenv("CHAT_SYNC_DIRECTUS_IMAGE") or (
    "directus/directus:11.5@sha256:23f2f526599bff1746121fd7e4e1101744661c7ce35d90370a738bc5c48bea3e"
    if os.getenv("GITHUB_ACTIONS") == "true" else "openmates-directus:dev"
)
KNEX_PATH = os.getenv(
    "CHAT_SYNC_KNEX_PATH",
    "/directus/node_modules/.pnpm/knex@3.1.0_pg@8.13.1/node_modules/knex/knex.js",
)

def _hosted_db_test_selected() -> bool:
    if os.getenv("GITHUB_ACTIONS") != "true" or os.getenv("CI_TEST_MODE") != "pytest":
        return False
    targets = json.loads(os.getenv("CI_SPECS_JSON", "[]"))
    return any(target.startswith("backend/tests/test_chat_sync_feed_db.py::") for target in targets)


pytestmark = pytest.mark.skipif(
    not _hosted_db_test_selected()
    and (os.getenv("OPENMATES_DOCKER_DB_TESTS") != "1" or shutil.which("docker") is None),
    reason="select this DB check in isolated CI or set OPENMATES_DOCKER_DB_TESTS=1 with Docker",
)


def _h(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


@pytest.fixture(scope="module")
def database():
    suffix = uuid.uuid4().hex[:10]
    network, container = f"chat-sync-test-{suffix}", f"chat-sync-pg-{suffix}"
    subprocess.run(["docker", "network", "create", network], check=True, capture_output=True)
    try:
        subprocess.run(
            ["docker", "run", "-d", "--rm", "--name", container, "--network", network,
             "-e", "POSTGRES_PASSWORD=test", "-e", "POSTGRES_DB=feed", PG_IMAGE],
            check=True, capture_output=True,
        )
        for _ in range(60):
            ready = subprocess.run(["docker", "exec", container, "pg_isready", "-U", "postgres", "-d", "feed"],
                                   capture_output=True)
            if ready.returncode == 0:
                break
            time.sleep(1)
        time.sleep(1)

        def psql(sql: str) -> str:
            result = subprocess.run(
                ["docker", "exec", "-i", container, "psql", "-U", "postgres", "-d", "feed",
                 "-v", "ON_ERROR_STOP=1", "-At", "-q"],
                input=sql, text=True, capture_output=True,
            )
            if result.returncode != 0:
                raise AssertionError(result.stderr)
            return result.stdout.strip()

        psql(SCHEMA.read_text())
        psql(MIGRATION.read_text())
        psql(MIGRATION.read_text())  # idempotent re-run, as setup does on every deploy
        yield {"psql": psql, "network": network, "container": container}
    finally:
        subprocess.run(["docker", "rm", "-f", container], capture_output=True)
        subprocess.run(["docker", "network", "rm", network], capture_output=True)


def _changes(psql, scope: str) -> list[tuple[int, str, int]]:
    rows = psql(f"SELECT revision, coalesce(chat_id,''), kinds FROM chat_sync_changes WHERE scope = '{scope}' ORDER BY revision")
    return [(int(r), c, int(k)) for r, c, k in (line.split("|") for line in rows.splitlines() if line)]


# contract-test: supporting surface=rest_api assertions=sync.delta.cursor-gap-free
def test_triggers_record_gap_free_revisions_per_scope(database):
    psql = database["psql"]
    user, chat = str(uuid.uuid4()), str(uuid.uuid4())
    personal = f"personal:{_h(user)}"
    psql(f"""
        INSERT INTO chats (id, hashed_user_id, messages_v, title_v, pinned) VALUES ('{chat}', '{_h(user)}', 0, 1, false);
        INSERT INTO messages (id, chat_id, hashed_user_id, encrypted_content) VALUES ('{uuid.uuid4()}', '{chat}', '{_h(user)}', 'c');
        UPDATE chats SET budget_spent = 5 WHERE id = '{chat}';
        UPDATE chats SET pinned = true WHERE id = '{chat}';
        UPDATE chats SET messages_v = 2, last_edited_overall_timestamp = 9 WHERE id = '{chat}';
        UPDATE messages SET encrypted_content = 'c' WHERE chat_id = '{chat}';
        UPDATE messages SET encrypted_content = 'edited' WHERE chat_id = '{chat}';
        BEGIN; UPDATE chats SET title_v = 7 WHERE id = '{chat}'; ROLLBACK;
    """)
    changes = _changes(psql, personal)
    assert [revision for revision, _, _ in changes] == list(range(1, len(changes) + 1))
    assert [kinds for _, _, kinds in changes] == [1, 2, 1, 3, 2]
    assert psql(f"SELECT revision FROM chat_sync_clocks WHERE scope = '{personal}'") == str(len(changes))


# contract-test: supporting surface=rest_api assertions=sync.delta.scope-revocation
def test_move_records_old_and_new_scope_and_delete_records_tombstone(database):
    psql = database["psql"]
    user, team, chat = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    psql(f"""
        INSERT INTO chats (id, hashed_user_id) VALUES ('{chat}', '{_h(user)}');
        UPDATE chats SET hashed_team_id = '{_h(team)}' WHERE id = '{chat}';
        DELETE FROM chats WHERE id = '{chat}';
        INSERT INTO chat_recovery_chat_deletion_fences (id, hashed_user_id, chat_id) VALUES ('{uuid.uuid4()}', '{_h(user)}', '{chat}');
    """)
    assert [k for _, _, k in _changes(psql, f"personal:{_h(user)}")] == [1, 128, 32]
    assert [k for _, _, k in _changes(psql, f"team:{_h(team)}")] == [1 | 2 | 8 | 128, 32]


# contract-test: supporting surface=rest_api assertions=sync.delta.cursor-gap-free
def test_a_deleted_message_is_not_announced_as_a_deleted_chat(database):
    psql = database["psql"]
    owner, chat = _h(str(uuid.uuid4())), str(uuid.uuid4())
    fence = "INSERT INTO chat_recovery_chat_deletion_fences (id, hashed_user_id, chat_id, scope, hashed_message_id) VALUES"
    psql(f"{fence} ('{uuid.uuid4()}', '{owner}', '{chat}', 'message', '{_h('answer')}');")
    assert [kinds for _, _, kinds in _changes(psql, f"personal:{owner}")] == [2]
    psql(f"{fence} ('{chat}', '{owner}', '{chat}', 'chat', NULL);")
    assert [kinds for _, _, kinds in _changes(psql, f"personal:{owner}")] == [2, 32]


# contract-test: supporting surface=rest_api assertions=sync.overview.cross-device
def test_user_lane_records_drafts_last_opened_and_due_soon_inputs(database):
    psql = database["psql"]
    user, chat = str(uuid.uuid4()), str(uuid.uuid4())
    psql(f"""
        INSERT INTO directus_users (id, last_opened) VALUES ('{user}', '/signup/one_time_codes');
        INSERT INTO chats (id, hashed_user_id) VALUES ('{chat}', '{_h(user)}');
        INSERT INTO drafts (id, chat_id, hashed_user_id, encrypted_content, version) VALUES ('{uuid.uuid4()}', '{chat}', '{_h(user)}', 'd', 1);
        UPDATE directus_users SET credits = 3 WHERE id = '{user}';
        UPDATE directus_users SET last_opened = '/chat/{chat.upper()}' WHERE id = '{user}';
        UPDATE directus_users SET last_opened = '/chat/new' WHERE id = '{user}';
        INSERT INTO reminders (id, hashed_user_id, trigger_at, status) VALUES ('{uuid.uuid4()}', '{_h(user)}', 1, 'pending');
        INSERT INTO user_app_settings_and_memories (id, hashed_user_id, app_id, item_type) VALUES ('{uuid.uuid4()}', '{_h(user)}', 'health', 'appointments');
        INSERT INTO user_app_settings_and_memories (id, hashed_user_id, app_id, item_type) VALUES ('{uuid.uuid4()}', '{_h(user)}', 'code', 'preferences');
    """)
    assert _changes(psql, f"user:{_h(user)}") == [(1, chat, 16), (2, chat, 256), (3, "", 256), (4, "", 512), (5, "", 512)]


# contract-test: supporting surface=rest_api assertions=sync.delta.metadata-only
def test_hashed_sources_resolve_chat_and_bulk_delete_coalesces(database):
    psql = database["psql"]
    user, chat = str(uuid.uuid4()), str(uuid.uuid4())
    personal = f"personal:{_h(user)}"
    psql(f"""
        INSERT INTO chats (id, hashed_user_id) VALUES ('{chat}', '{_h(user)}');
        INSERT INTO chat_key_wrappers (id, hashed_chat_id, hashed_user_id) VALUES ('{uuid.uuid4()}', '{_h(chat)}', '{_h(user)}');
        INSERT INTO embeds (id, embed_id, hashed_chat_id, status) VALUES ('{uuid.uuid4()}', 'e1', '{_h(chat)}', 'processing');
        UPDATE embeds SET status = 'finished' WHERE embed_id = 'e1';
        INSERT INTO embed_keys (id, hashed_chat_id) VALUES ('{uuid.uuid4()}', '{_h(chat)}');
        INSERT INTO embeds (id, embed_id, hashed_chat_id) VALUES ('{uuid.uuid4()}', 'orphan', '{_h('missing')}');
        INSERT INTO messages (id, chat_id, encrypted_content) SELECT gen_random_uuid(), '{chat}', 'm' FROM generate_series(1, 50);
        DELETE FROM messages WHERE chat_id = '{chat}';
    """)
    kinds = [k for _, _, k in _changes(psql, personal)]
    # One row per statement: embed insert, status update and key insert each
    # commit separately; the 50-row insert and the bulk delete coalesce.
    assert kinds == [1, 8, 4, 4, 4, 2, 2]
    stored = psql("SELECT string_agg(column_name, ',' ORDER BY column_name) FROM information_schema.columns WHERE table_name = 'chat_sync_changes'")
    assert stored == "chat_id,created_at,hashed_chat_id,kinds,revision,scope"


# contract-test: supporting surface=rest_api assertions=sync.delta.cursor-gap-free,sync.delta.reset,sync.delta.metadata-only,sync.overview.cross-device
def test_extension_pages_replay_reset_and_hydrate(database):
    result = subprocess.run(
        ["docker", "run", "--rm", "--network", database["network"], "--entrypoint", "node",
         "-v", f"{EXTENSION}:/ext:ro", "-e", f"KNEX_PATH={KNEX_PATH}",
         "-e", f"DATABASE_URL=postgres://postgres:test@{database['container']}:5432/feed",
         DIRECTUS_IMAGE, "/ext/test/db_scenarios.mjs"],
        capture_output=True, text=True, timeout=180,
    )
    assert result.returncode == 0, result.stderr[-2000:]
    out = json.loads(result.stdout.strip().splitlines()[-1])
    assert out["cold_cursor_parts"] == 2
    assert out["first"]["has_more"] is True
    # A page costs a fixed number of batched queries, independent of chat count.
    assert out["first"]["queries"] <= 16
    assert out["chat_ids_seen"] == out["expected_chat_ids"]
    assert out["last_opened"] == {"chat_id": out["expected_last_opened"]}
    assert out["due_soon_changed"] is True and out["saved_items"] == ["cipher-item"]
    assert [True, "cipher-draft", 3] in out["drafts"]
    # Wrappers accompany every page that mentions the chat (at-least-once).
    assert out["wrappers"] and all(out["wrappers"])
    assert out["message_fields_absent"] is True
    assert out["caught_up"] == {"changes": 0, "has_more": False}
    by_chat = {chat_id: kinds for chat_id, _, kinds in out["after_move_delete"]}
    assert "moved" in by_chat[out["expected_moved"]]
    assert "deleted" in by_chat[out["expected_deleted"]]
    assert out["moved_row_hidden"] is True
    assert [out["expected_moved"], ["metadata", "messages", "keys", "moved"]] in out["team_page"]
    assert out["team_rows"] == [out["expected_moved"]]
    assert out["resets"] == [True, True, True, True]
    assert out["expired_reset"] is True and out["current_not_reset"] is False
    assert out["overview"] == {"chat": True, "saved_items": 1}
    assert out["team_overview"] == {"chat": None, "saved_items": None}
    assert out["deletions"] == {
        "pages": [["one", "two"], ["three"]], "more": [True, False], "replay": ["three"],
        "second_account": ["foreign"], "team": [], "fields": ["chat_id", "hashed_message_id"],
    }


# contract-test: supporting surface=rest_api assertions=sync.startup.bounded-phases
def test_open_history_stays_ordered_after_cursor_journal_pruning(database):
    psql = database["psql"]
    user, other = str(uuid.uuid4()), str(uuid.uuid4())
    ids = [str(uuid.uuid4()) for _ in range(13)]
    foreign = str(uuid.uuid4())
    rows = ", ".join(f"('{chat_id}', '{_h(user)}', {idx})" for idx, chat_id in enumerate(ids))
    psql(f"""
        INSERT INTO directus_users (id, last_opened) VALUES ('{user}', '/chat/new'), ('{other}', '/chat/new');
        INSERT INTO chats (id, hashed_user_id, last_edited_overall_timestamp)
          VALUES {rows}, ('{foreign}', '{_h(other)}', 10000);
    """)
    # Opening a chat changes the account history without editing that chat.
    for chat_id in [*ids, ids[0], foreign]:
        psql(f"UPDATE directus_users SET last_opened = '{chat_id}' WHERE id = '{user}';")
    psql(f"DELETE FROM chat_sync_changes WHERE scope = 'user:{_h(user)}';")
    ranked = psql(f"""
        SELECT chat_id FROM chat_sync_opened_chats WHERE user_scope = 'user:{_h(user)}'
            AND chat_scope = 'personal:{_h(user)}'
            ORDER BY revision DESC, chat_id LIMIT 11;
    """)
    assert ranked.splitlines() == [ids[0], *reversed(ids[3:])]


# contract-test: supporting surface=rest_api assertions=sync.overview.cross-device
def test_reminder_writer_roles_can_save_through_the_sync_triggers(database):
    """The data layer's reminder writers are not the table owner Directus writes as."""
    psql = database["psql"]
    migrations = ROOT / "backend/core/data_layer/migrations"
    (grants,) = migrations.glob("*_reminder_sync_triggers.sql")
    user, reminder = str(uuid.uuid4()), str(uuid.uuid4())
    roles = ("om_data_reminders_create", "om_data_reminders_owner_write", "om_data_reminders_system_write")
    psql("".join(f"CREATE ROLE {role} NOLOGIN NOINHERIT; GRANT USAGE ON SCHEMA public TO {role};" for role in roles) + """
        GRANT INSERT (id, hashed_user_id, trigger_at, status) ON reminders TO om_data_reminders_create;
        GRANT SELECT (id, hashed_user_id, status), UPDATE (trigger_at, status) ON reminders TO om_data_reminders_owner_write;
        GRANT SELECT (id, status, trigger_at), UPDATE (trigger_at, status) ON reminders TO om_data_reminders_system_write;
    """)
    writes = {
        roles[0]: f"INSERT INTO public.reminders (id, hashed_user_id, trigger_at, status) VALUES ('{reminder}', '{_h(user)}', 1, 'pending')",
        roles[1]: f"UPDATE public.reminders SET trigger_at = 2 WHERE id = '{reminder}'",
        roles[2]: f"UPDATE public.reminders SET status = 'fired' WHERE id = '{reminder}'",
    }

    def write(role: str, path: str) -> None:
        psql(f"BEGIN; SET LOCAL ROLE {role}; SET LOCAL search_path TO {path}; {writes[role]}; COMMIT;")

    with pytest.raises(AssertionError, match="function chat_sync_record.* does not exist"):
        write(roles[0], "pg_catalog")
    with pytest.raises(AssertionError, match="permission denied for table chat_sync_clocks"):
        write(roles[0], "pg_catalog, public")
    psql(f"BEGIN; {grants.read_text()} COMMIT;")
    for role in roles:
        write(role, "pg_catalog, public")

    assert psql(f"SELECT trigger_at, status FROM reminders WHERE id = '{reminder}'") == "2|fired"
    assert [kinds for _, _, kinds in _changes(psql, f"user:{_h(user)}")] == [512, 512, 512]
    for role in roles:
        for table, right in (("chat_sync_changes", "SELECT"), ("chat_sync_changes", "DELETE"), ("chat_sync_clocks", "DELETE")):
            assert psql(f"SELECT has_table_privilege('{role}', '{table}', '{right}')") == "f"


# contract-test: supporting surface=rest_api assertions=sync.overview.cross-device
def test_personal_draft_and_reminder_logins_only_write_sync_entries_for_the_saved_account(database):
    """A call without an open chat first saves an empty chat; nothing may reach another account."""
    psql = database["psql"]
    migrations = ROOT / "backend/core/data_layer/migrations"
    (bound,) = migrations.glob("*_account_bound_sync_writers.sql")
    (by_login,) = migrations.glob("*_sync_guard_checks_login.sql")
    draft = "om_data_personal_chat_draft"
    reminders = ("om_data_reminders_create", "om_data_reminders_owner_write", "om_data_reminders_system_write")
    alice, bob = _h(str(uuid.uuid4())), _h(str(uuid.uuid4()))
    # Service logins inherit the role, exactly as data_layer_dev.py provisions them.
    psql(f"""
        CREATE ROLE {draft} NOLOGIN NOINHERIT;
        GRANT USAGE ON SCHEMA public TO {draft};
        GRANT INSERT (id, hashed_user_id, hashed_team_id, encrypted_chat_key) ON chats TO {draft};
        CREATE ROLE draft_login LOGIN INHERIT; GRANT {draft} TO draft_login;
        DO $$ DECLARE r text; BEGIN FOREACH r IN ARRAY ARRAY{list(reminders)} LOOP
            IF to_regrole(r) IS NULL THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT', r); END IF;
            EXECUTE format('GRANT USAGE ON SCHEMA public TO %I', r); END LOOP; END $$;
        GRANT INSERT (id, hashed_user_id, trigger_at, status) ON reminders TO {reminders[0]};
        CREATE ROLE reminder_login LOGIN INHERIT; GRANT {reminders[0]} TO reminder_login;
    """)
    (reminder_grants,) = migrations.glob("*_reminder_sync_triggers.sql")
    psql(f"BEGIN; {reminder_grants.read_text()} COMMIT;")

    def as_login(login: str, sql: str, path: str = "pg_catalog, public") -> None:
        # The whole session becomes the login, as when the service connects.
        psql(f"BEGIN; SET LOCAL SESSION AUTHORIZATION {login}; SET LOCAL search_path TO {path}; {sql}; COMMIT;")

    def chat(owner: str, chat_id: str) -> str:
        return (f"INSERT INTO public.chats (id, hashed_user_id, hashed_team_id, encrypted_chat_key) "
                f"VALUES ('{chat_id}', '{owner}', NULL, 'wrapped')")

    first, second = str(uuid.uuid4()), str(uuid.uuid4())
    with pytest.raises(AssertionError, match="function chat_sync_scope.* does not exist"):
        as_login("draft_login", chat(alice, first), "pg_catalog")
    with pytest.raises(AssertionError, match="permission denied for table chat_sync_clocks"):
        as_login("draft_login", chat(alice, first))
    # Most other writers save through a function that runs as the database owner.
    owned, other = _h(str(uuid.uuid4())), str(uuid.uuid4())
    psql(f"""
        CREATE FUNCTION public.save_as_owner() RETURNS void LANGUAGE sql SECURITY DEFINER
        SET search_path = pg_catalog, public
        AS $$ {chat(owned, other)}; UPDATE public.chats SET title_v = 1 WHERE id = '{other}' $$;
        CREATE ROLE other_login LOGIN;
        GRANT USAGE ON SCHEMA public TO other_login;
    """)
    psql(f"BEGIN; {bound.read_text()} COMMIT;")
    with pytest.raises(AssertionError, match="does not belong to the account being saved"):
        as_login("other_login", "SELECT public.save_as_owner()")
    psql(f"BEGIN; {by_login.read_text()} COMMIT;")
    as_login("other_login", "SELECT public.save_as_owner()")
    assert _changes(psql, f"personal:{owned}")[0] == (1, other, 1)
    as_login("draft_login", chat(alice, first))
    as_login("draft_login", chat(bob, second))
    assert _changes(psql, f"personal:{alice}") == [(1, first, 1)]
    assert _changes(psql, f"personal:{bob}") == [(1, second, 1)]

    def reminder(owner: str) -> str:
        return (f"INSERT INTO public.reminders (id, hashed_user_id, trigger_at, status) "
                f"VALUES ('{uuid.uuid4()}', '{owner}', 1, 'pending')")

    as_login("reminder_login", reminder(alice))
    assert _changes(psql, f"user:{alice}") == [(1, "", 512)]

    def clock(scope: str) -> str:
        return (f"INSERT INTO chat_sync_clocks (scope, revision) VALUES ('{scope}', 1) "
                f"ON CONFLICT (scope) DO UPDATE SET revision = chat_sync_clocks.revision + 1")

    def change(scope: str, chat_id: str | None) -> str:
        ids = "NULL, NULL" if chat_id is None else f"'{chat_id}', '{_h(chat_id)}'"
        return (f"INSERT INTO chat_sync_changes (scope, revision, chat_id, hashed_chat_id, kinds) "
                f"VALUES ('{scope}', 99, {ids}, 1)")

    mine = str(uuid.uuid4())
    refused = (
        ("draft_login", f"{chat(alice, mine)}; {clock('personal:' + bob)}"),
        ("draft_login", f"{chat(alice, mine)}; {change('personal:' + bob, mine)}"),
        ("draft_login", f"{chat(alice, mine)}; {change('personal:' + alice, second)}"),
        ("draft_login", clock("personal:" + alice)),
        ("draft_login", change("personal:" + alice, first)),
        ("draft_login", f"UPDATE chat_sync_clocks SET revision = 0 WHERE scope = 'personal:{bob}'"),
        ("draft_login", f"{chat(alice, mine)}; {clock('user:' + alice)}"),
        ("reminder_login", f"{reminder(alice)}; {clock('user:' + bob)}"),
        ("reminder_login", f"{reminder(alice)}; {change('user:' + bob, None)}"),
        ("reminder_login", f"{reminder(alice)}; {change('user:' + alice, second)}"),
        ("reminder_login", clock("user:" + alice)),
    )
    for login, sql in refused:
        with pytest.raises(AssertionError, match="does not belong to the account being saved"):
            as_login(login, sql)
    # An entry or chat without an account is refused or leaves no entry at all.
    with pytest.raises(AssertionError, match="does not belong to the account being saved"):
        as_login("draft_login", f"{chat('', mine)}; {clock('personal:')}")
    # Without the guard each of these writes goes through: the guard alone refuses them.
    drop = "".join(f"DROP TRIGGER openmates_{kind}_account_guard ON chat_sync_{table};"
                   for kind in ("draft", "reminder") for table in ("clocks", "changes"))
    for login, sql in refused:
        psql(f"BEGIN; {drop} SET LOCAL SESSION AUTHORIZATION {login}; SET LOCAL search_path TO pg_catalog, public; {sql}; ROLLBACK;")
    assert psql(f"SELECT count(*) FROM chats WHERE id = '{mine}'") == "0"
    assert len(_changes(psql, f"personal:{alice}")) == len(_changes(psql, f"personal:{bob}")) == 1
    assert _changes(psql, f"user:{bob}") == []

    # Directus, the table owner, keeps writing as before.
    psql(f"UPDATE chats SET title_v = 3 WHERE id = '{second}'")
    assert len(_changes(psql, f"personal:{bob}")) == 2
    for role in (draft, *reminders):
        for table, right in (("chat_sync_changes", "SELECT"), ("chat_sync_changes", "UPDATE"),
                             ("chat_sync_changes", "DELETE"), ("chat_sync_clocks", "DELETE")):
            assert psql(f"SELECT has_table_privilege('{role}', '{table}', '{right}')") == "f"
            if right != "DELETE":
                assert psql(f"SELECT has_any_column_privilege('{role}', '{table}', '{right}')") == "f"
