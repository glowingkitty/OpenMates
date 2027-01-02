"""Compare roleless account signup, revision masking and legacy login after rollback."""

import base64
import os
from concurrent.futures import ThreadPoolExecutor
from secrets import token_bytes, token_urlsafe
from uuid import uuid4

import httpx
import psycopg


def main() -> None:
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], timeout=30, trust_env=False) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], timeout=30, trust_env=False,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_ACCOUNT_SIGNUP_TOKEN']}"}) as native,
    ):
        admin = legacy.post('/auth/login', json={'email': os.environ['DATABASE_ADMIN_EMAIL'],
                                                'password': os.environ['DATABASE_ADMIN_PASSWORD']})
        assert admin.status_code == 200
        admin_headers = {'Authorization': f"Bearer {admin.json()['data']['access_token']}"}

        def fixture():
            identity = base64.b64encode(token_bytes(32)).decode()
            return token_urlsafe(24), {
                'email': f'{identity}@example.com', 'hashed_email': identity, 'hashed_username': uuid4().hex,
                'account_id': uuid4().hex[:7], 'status': 'active', 'role': None, 'is_admin': False,
                'vault_key_id': 'fixture-key', 'vault_key_version': '1',
                'encrypted_username': 'fixture-encrypted-name', 'encrypted_credit_balance': 'fixture-encrypted-zero',
                'encrypted_email_address': 'fixture-encrypted-email', 'encrypted_email_with_master_key': None,
                'email_notifications_enabled': True, 'email_notification_preferences': {'security': True, 'news': False},
                'email_notification_preference_choices': {}, 'lookup_hashes': ['fixture-proof'],
                'credential_lookup_hashes': {'password': 'fixture-proof'}, 'encrypted_devices': None,
                'last_opened': '/signup/one_time_codes', 'signup_started_at': '2026-01-02T03:04:05+00:00',
                'darkmode': False, 'language': 'en', 'user_email_salt': 'fixture-salt',
            }

        create = '/internal/v1/account-signup'
        first_password, first = fixture()
        second_password, second = fixture()
        first_result = legacy.post('/users', headers=admin_headers, json={**first, 'password': first_password})
        assert first_result.status_code == 200
        first_identity = first_result.json()['data']
        with ThreadPoolExecutor(max_workers=2) as pool:
            requests = [pool.submit(native.post, create, json={'password': second_password, 'profile': second})
                        for _ in range(2)]
        outcomes = [request.result() for request in requests]
        assert sorted(response.status_code for response in outcomes) == [200, 409]
        second_identity = next(response.json()['data'] for response in outcomes if response.status_code == 200)

        def signup_revision(account: dict, submitted: dict) -> dict:
            stored = db.execute(
                'SELECT email, hashed_email, hashed_username, account_id, role, is_admin, status, '
                'encrypted_credit_balance, credential_lookup_hashes FROM directus_users WHERE id = %s',
                (account['id'],),
            ).fetchone()
            assert stored == tuple(submitted[key] for key in ('email', 'hashed_email', 'hashed_username', 'account_id',
                                                              'role', 'is_admin', 'status', 'encrypted_credit_balance',
                                                              'credential_lookup_hashes'))
            revision = db.execute(
                "SELECT revision.data, revision.delta FROM directus_revisions AS revision "
                "JOIN directus_activity AS activity ON activity.id = revision.activity "
                "WHERE activity.collection = 'directus_users' AND activity.item = %s AND activity.action = 'create'",
                (account['id'],),
            ).fetchone()
            assert revision is not None
            data, delta = revision
            assert data == delta
            assert delta['password'] == '**********'
            assert delta['encrypted_credit_balance'] == submitted['encrypted_credit_balance']
            return {key: value for key, value in delta.items()
                    if key not in ('id', 'email', 'hashed_email', 'hashed_username', 'account_id')}

        legacy_revision = signup_revision(first_identity, first)
        native_revision = signup_revision(second_identity, second)
        mismatched_fields = sorted(key for key in legacy_revision.keys() | native_revision.keys()
                                   if legacy_revision.get(key) != native_revision.get(key)
                                   or (key in legacy_revision) != (key in native_revision))
        assert not mismatched_fields, mismatched_fields
        assert second_identity['vault_key_id'] == second['vault_key_id']
        assert second_identity['account_id'] == second['account_id']
        signed_in = legacy.post('/auth/login', json={'email': second['email'], 'password': second_password,
                                                    'mode': 'cookie'})
        assert signed_in.status_code == 200
        identity = legacy.get('/users/me', headers={'Authorization': f"Bearer {signed_in.json()['data']['access_token']}"})
        assert identity.json()['data']['id'] == second_identity['id']

        unused_password, unused = fixture()
        forbidden = native.post(create, json={'password': unused_password, 'profile': {**unused, 'is_admin': True}})
        assert forbidden.status_code == 400
        initial_policy = db.execute('SELECT auth_password_policy FROM directus_settings').fetchone()[0]
        try:
            db.execute("UPDATE directus_settings SET auth_password_policy = 'fixture-policy'")
            assert native.post(create, json={'password': unused_password, 'profile': unused}).status_code == 503
            assert db.execute('SELECT count(*) FROM directus_users WHERE email = %s', (unused['email'],)).fetchone() == (0,)
        finally:
            db.execute('UPDATE directus_settings SET auth_password_policy = %s', (initial_policy,))

    with psycopg.connect(os.environ['OPENMATES_DATA_ACCOUNT_SIGNUP_DATABASE_URL']) as db:
        assert db.execute("SELECT has_table_privilege('public.directus_users', 'SELECT,INSERT')").fetchone() == (False,)
    print('Account signup parity passed')


if __name__ == '__main__':
    main()
