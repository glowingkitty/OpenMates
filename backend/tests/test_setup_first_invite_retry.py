"""
backend/tests/test_setup_first_invite_retry.py

Self-host first signup invite across an interrupted first setup (GitHub #548).
Runs the real setup_schemas() entry point with Directus replaced by a small
store: run 1 creates `invite_codes` and stops before the invite is stored, run 2
retries. The installer invite must then exist, and once someone has signed up
with it, a further setup run must never issue it again.

The store is in memory by default. With OPENMATES_TEST_FIRST_INVITE_DSN set it
is a throwaway PostgreSQL schema, so implementations that write the invite with
SQL are judged by the same scenario.
"""

from __future__ import annotations

# contract-test-file: infrastructure

import os
import uuid

import pytest

from backend.tests.test_setup_schemas import load_setup_schemas_module

INSTALLER_CODE = "1111-2222-3333"


class MemoryStore:
    def __init__(self) -> None:
        self.collection = False
        self.invites: dict[str, int] = {}
        self.accounts = 0

    def create_invite_collection(self) -> bool:
        created = not self.collection
        self.collection = True
        return created

    def add_invite(self, code: str) -> None:
        self.invites[code] = 1

    def invite_codes(self) -> list[str]:
        return sorted(self.invites)

    def sign_up_with(self, code: str) -> None:
        del self.invites[code]
        self.accounts += 1

    def close(self) -> None:
        return None


class PostgresStore(MemoryStore):
    """Invites live in a real table, under the `public.` name the setup SQL uses."""

    def __init__(self, dsn: str) -> None:
        super().__init__()
        psycopg = pytest.importorskip("psycopg")
        self.psycopg = psycopg
        self.dsn = dsn
        self.schema = f"invite_retry_{uuid.uuid4().hex}"
        with psycopg.connect(dsn, autocommit=True) as db:
            db.execute(f"CREATE SCHEMA {self.schema}")

    def connect(self):
        schema = self.schema

        class SchemaCursor(self.psycopg.Cursor):
            def execute(self, query, params=None, **kwargs):
                return super().execute(query.replace("public.", f"{schema}."), params, **kwargs)

        return self.psycopg.connect(self.dsn, cursor_factory=SchemaCursor)

    def create_invite_collection(self) -> bool:
        if self.collection:
            return False
        with self.connect() as db, db.cursor() as cur:
            cur.execute(
                "CREATE TABLE public.invite_codes (id uuid PRIMARY KEY, code varchar(32) NOT NULL UNIQUE,"
                " remaining_uses integer, is_admin boolean)"
            )
        self.collection = True
        return True

    def add_invite(self, code: str) -> None:
        with self.connect() as db, db.cursor() as cur:
            cur.execute(
                "INSERT INTO public.invite_codes (id, code, remaining_uses, is_admin) VALUES (%s, %s, 1, false)",
                (uuid.uuid4(), code),
            )

    def invite_codes(self) -> list[str]:
        if not self.collection:
            return []
        with self.connect() as db, db.cursor() as cur:
            cur.execute("SELECT code FROM public.invite_codes ORDER BY code")
            return [row[0] for row in cur.fetchall()]

    def sign_up_with(self, code: str) -> None:
        with self.connect() as db, db.cursor() as cur:
            cur.execute("DELETE FROM public.invite_codes WHERE code = %s", (code,))
        self.accounts += 1

    def close(self) -> None:
        with self.psycopg.connect(self.dsn, autocommit=True) as db:
            db.execute(f"DROP SCHEMA {self.schema} CASCADE")


@pytest.fixture
def setup_run(monkeypatch, tmp_path):
    module = load_setup_schemas_module()
    dsn = os.getenv("OPENMATES_TEST_FIRST_INVITE_DSN")
    store = PostgresStore(dsn) if dsn else MemoryStore()
    (tmp_path / "invite_codes.yml").write_text("invite_codes:\n  type: collection\n  fields: {}\n")

    monkeypatch.setenv("SELF_HOST_SIGNUP_MODE", "invite_only")
    monkeypatch.setenv("SELF_HOST_FIRST_INVITE_CODE", INSTALLER_CODE)
    monkeypatch.setattr(module, "SCHEMAS_DIR", str(tmp_path))
    for name in dir(module):
        if name.startswith(("apply_and_verify_", "verify_")) or name == "ensure_backend_collection_permissions":
            monkeypatch.setattr(module, name, lambda *_a, **_k: None)
    monkeypatch.setattr(module, "wait_for_directus", lambda: None)
    monkeypatch.setattr(module, "login", lambda: "token")
    monkeypatch.setattr(module, "create_collection", lambda _t, _f: (True, store.create_invite_collection()))
    monkeypatch.setattr(module, "store_invite_code", lambda _t, code, is_admin=False: store.add_invite(code) or True)
    # Directus lookups, for implementations that read state over REST.
    monkeypatch.setattr(module, "account_exists", lambda _t: store.accounts > 0, raising=False)
    monkeypatch.setattr(module, "invite_code_exists", lambda _t, code: code in store.invite_codes(), raising=False)
    monkeypatch.setattr(module, "any_invite_code_exists", lambda _t: bool(store.invite_codes()), raising=False)
    if dsn:
        monkeypatch.setattr(module, "connect_database", store.connect)

    def run(*, interrupted: bool = False) -> None:
        if interrupted:
            def expired_token():
                raise RuntimeError("Directus token expired")
            monkeypatch.setattr(module, "apply_and_verify_embed_hash_contract", expired_token)
            with pytest.raises(SystemExit):
                module.setup_schemas()
            monkeypatch.setattr(module, "apply_and_verify_embed_hash_contract", lambda: None)
        else:
            module.setup_schemas()

    yield run, store
    store.close()


# contract-test: supporting surface=rest_api assertions=auth.signup.access-gates
def test_retry_after_interrupted_first_setup_registers_the_installer_invite(setup_run):
    run, store = setup_run
    run(interrupted=True)
    assert store.invite_codes() == []

    run()
    assert store.invite_codes() == [INSTALLER_CODE]

    # Another restart keeps exactly one invite.
    run()
    assert store.invite_codes() == [INSTALLER_CODE]


# contract-test: supporting surface=rest_api assertions=auth.signup.access-gates
def test_used_installer_invite_is_never_issued_again(setup_run):
    run, store = setup_run
    run()
    assert store.invite_codes() == [INSTALLER_CODE]

    store.sign_up_with(INSTALLER_CODE)
    run()
    assert store.invite_codes() == []
