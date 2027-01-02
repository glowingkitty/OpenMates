"""Compare everyday account settings writes against the pinned account API."""

import os
import secrets
from uuid import uuid4

import httpx
import psycopg

from items_gateway_support import GATEWAY_URL, admin_token, first_difference, make_clients

GROUPS = {
    "ui_and_learning": {
        "last_opened": "/chats/fixture-chat",
        "signup_completed": True,
        "learning_mode_enabled": True,
        "learning_mode_failed_attempts": 2,
    },
    "email_notifications": {
        "email_notifications_enabled": False,
        "email_notification_preferences": {"newsletter": True, "content_preview": False},
        "email_notification_preference_choices": {"content_preview": "off"},
        "backup_reminder_interval_days": 14,
    },
    "consents": {
        "e2b_upload_consent_v2": "allow",
        "e2b_upload_consent_v2_at": 1767225600,
        "voice_processing_ack_v3_at": 1767225601,
        "consent_withdrawal_waiver_timestamp": "2026-02-01T10:00:00.000Z",
    },
    "push": {
        "push_notification_enabled": True,
        "push_notification_subscription": "fixture-opaque-subscription",
        "push_notification_preferences": {"newMessages": False, "serverEvents": True, "softwareUpdates": True},
        "push_notification_banner_shown": True,
    },
    "counters_and_models": {
        "storage_used_bytes": 123456,
        "last_export_at": "2026-02-01T10:00:00.000Z",
        "default_ai_model_simple": "fixture-simple",
        "default_ai_model_complex": "fixture-complex",
        "default_ai_model_most_demanding": "fixture-demanding",
        "default_ai_model_voice_call": "fixture-voice-call",
    },
    "mixed_with_profile": {"language": "de", "darkmode": True, "last_opened": "/chats/fixture-mixed"},
}
REFUSED = ("status", "role", "password", "token", "is_admin", "vault_key_id", "encrypted_credit_balance",
           "encrypted_gifted_credits_for_signup", "encrypted_tfa_secret", "hashed_email")


def revisions(db: psycopg.Connection, account: str) -> list[tuple]:
    """Return audit user, snapshot and delta for each update of one account."""
    return db.execute(
        """
        SELECT a."user", r.data, r.delta FROM directus_activity AS a
        JOIN directus_revisions AS r ON r.activity = a.id
        WHERE a.collection = 'directus_users' AND a.item = %s AND a.action = 'update'
        ORDER BY a.id
        """,
        (account,),
    ).fetchall()


def main() -> None:
    """Write each field group through both data layers and compare columns and revisions."""
    legacy, read_only = make_clients(admin_token())
    with (
        legacy,
        read_only,
        psycopg.connect(os.environ["OM_PARITY_DATABASE_URL"], autocommit=True) as db,
        httpx.Client(
            base_url=GATEWAY_URL, trust_env=False, timeout=30,
            headers={"Authorization": f"Bearer {os.environ['OPENMATES_DATA_ACCOUNT_SETTINGS_TOKEN']}"},
        ) as writer,
    ):
        def new_account() -> str:
            created = legacy.post("/users", json={
                "email": f"fixture-{uuid4().hex}@example.org", "password": secrets.token_urlsafe(24),
            })
            assert created.status_code == 200
            return created.json()["data"]["id"]

        for name, patch in GROUPS.items():
            account = new_account()
            assert read_only.patch(f"/internal/v1/account-settings/{account}", json=patch).status_code == 401
            assert writer.patch(f"/internal/v1/account-settings/{account}", json=patch).status_code == 204, name
            assert legacy.patch(f"/users/{account}", json=patch).status_code == 200, name
            fields = ",".join(patch)
            via_rust = db.execute(
                f"SELECT {fields} FROM directus_users WHERE id = %s", (account,)
            ).fetchone()
            first, second = revisions(db, account)
            assert first[0] and first[0] == second[0], name
            assert (difference := first_difference(first[1], second[1])) is None, (name, difference)
            assert (difference := first_difference(first[2], second[2])) is None, (name, difference)
            assert via_rust is not None

        account = new_account()
        item = f"/internal/v1/account-settings/{account}"
        before = db.execute("SELECT count(*) FROM directus_revisions WHERE item = %s", (account,)).fetchone()
        for field in REFUSED:
            mixed = {"last_opened": "/chats/refused", field: None}
            assert writer.patch(item, json=mixed).status_code == 403, field
        assert writer.patch(item, json={"no_such_account_column": 1}).status_code == 400
        assert writer.patch(item, json={}).status_code == 400
        assert writer.patch(f"/internal/v1/account-settings/{uuid4()}", json=GROUPS["push"]).status_code == 404
        after = db.execute("SELECT count(*) FROM directus_revisions WHERE item = %s", (account,)).fetchone()
        assert before == after, "A refused request left a revision behind"
        row = db.execute("SELECT last_opened FROM directus_users WHERE id = %s", (account,)).fetchone()
        assert row == (None,), "A refused request changed a column"

    with psycopg.connect(os.environ["OPENMATES_DATA_ACCOUNT_SETTINGS_DATABASE_URL"]) as writer_db:
        try:
            writer_db.execute("SELECT password FROM directus_users LIMIT 1")
        except psycopg.errors.InsufficientPrivilege:
            writer_db.rollback()
        else:
            raise AssertionError("The settings writer can read account credentials")

    print("Account settings parity passed (field groups, mixed profile, refusals, no credential access)")


if __name__ == "__main__":
    main()
