"""Compare first-party session claims, expiry, audit and failure fences with Directus."""

import asyncio
import os
import secrets

import httpx
import jwt
import psycopg


async def open_via_api_client(url: str, email: str, password: str):
    """Use the production API-side issuer, then ask the pinned reference to validate it."""
    from backend.core.api.app.services.directus.account_session_login_client import open_cookie_session

    async with httpx.AsyncClient() as client:
        return await open_cookie_session(client, url, email, password)


def main() -> None:
    native_path = '/internal/v1/account-session-login'
    key = os.environ['DIRECTUS_SECRET']
    identity = secrets.token_hex(30)
    email = f'{identity}@example.com'
    password = secrets.token_urlsafe(24)
    user_agent = 'OpenMates isolated sign-in fixture'
    with (
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], timeout=20, trust_env=False,
                     headers={'User-Agent': user_agent}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], timeout=20, trust_env=False,
                     headers={'User-Agent': user_agent, 'Authorization':
                              f"Bearer {os.environ['OPENMATES_DATA_ACCOUNT_SESSION_LOGIN_TOKEN']}"}) as native,
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
    ):
        admin_login = legacy.post('/auth/login', json={'email': os.environ['DATABASE_ADMIN_EMAIL'],
                                                      'password': os.environ['DATABASE_ADMIN_PASSWORD']})
        assert admin_login.status_code == 200
        admin = admin_login.json()['data']['access_token']
        db.execute('UPDATE directus_settings SET auth_login_attempts = NULL')
        account = legacy.post('/users', headers={'Authorization': f'Bearer {admin}'},
                              json={'email': email, 'password': password, 'status': 'active'})
        assert account.status_code == 200
        account_id = account.json()['data']['id']
        db.execute('UPDATE directus_users SET hashed_email = %s WHERE id = %s', (identity, account_id))

        assert native.post(native_path, headers={'Authorization': 'Bearer unrelated'}, json={}).status_code == 401
        request = {'email': email.upper(), 'password': password}
        opened_legacy = legacy.post('/auth/login', json={**request, 'mode': 'cookie'})
        assert opened_legacy.status_code == 200
        legacy_token = opened_legacy.cookies['directus_refresh_token']
        cookies = opened_legacy.json()['data']
        claims = jwt.decode(cookies['access_token'], key, algorithms=['HS256'], issuer='directus')

        opened_native = native.post(native_path, json=request)
        assert opened_native.status_code == 200
        body = opened_native.json()
        native_token = body.pop('refresh_token')
        assert body == {field: claims[field] for field in ('id', 'role', 'app_access', 'admin_access')}
        assert len(native_token) == len(legacy_token) == 64 and native_token != legacy_token
        sessions = db.execute(
            'SELECT "user", expires, ip, user_agent, origin FROM directus_sessions WHERE token = ANY(%s) ORDER BY expires',
            ([legacy_token, native_token],),
        ).fetchall()
        assert len(sessions) == 2
        assert all(str(row[0]) == account_id and row[3] == user_agent and row[4] is None for row in sessions)
        assert sessions[0][2] == sessions[1][2]
        assert abs((sessions[0][1] - sessions[1][1]).total_seconds()) < 4
        activity = db.execute(
            "SELECT action, ip, user_agent, origin FROM directus_activity WHERE item = %s AND action = 'login' ORDER BY id",
            (account_id,),
        ).fetchall()
        assert len(activity) == 2 and activity[0] == activity[1]
        reused = legacy.post('/auth/refresh', json={'mode': 'json', 'refresh_token': native_token}, cookies={})
        assert reused.status_code == 200

        denied = {'email': email, 'password': 'wrong-fixture-password'}
        assert legacy.post('/auth/login', json=denied).status_code == native.post(native_path, json=denied).status_code == 401
        db.execute("UPDATE directus_users SET status = 'suspended' WHERE id = %s", (account_id,))
        assert legacy.post('/auth/login', json=request).status_code == native.post(native_path, json=request).status_code == 401
        db.execute("UPDATE directus_users SET status = 'active', tfa_secret = 'fixture' WHERE id = %s", (account_id,))
        assert legacy.post('/auth/login', json=request).status_code == native.post(native_path, json=request).status_code == 401
        db.execute('UPDATE directus_users SET tfa_secret = NULL WHERE id = %s', (account_id,))
        if db.execute('UPDATE directus_settings SET auth_login_attempts = 5').rowcount == 0:
            db.execute('INSERT INTO directus_settings (auth_login_attempts) VALUES (5)')
        locked_out = native.post(native_path, json=request)
        assert locked_out.status_code == 503, locked_out.status_code
        assert db.execute('SELECT count(*) FROM directus_sessions WHERE "user" = %s', (account_id,)).fetchone() == (2,)
        db.execute('UPDATE directus_settings SET auth_login_attempts = NULL')
        if os.getenv('OM_PARITY_LOGIN_API_CLIENT') == '1':
            session = asyncio.run(open_via_api_client(str(legacy.base_url).rstrip('/'), email, password))
            assert session.status_code == 200 and session.access_token
            profile = legacy.get('/users/me', headers={'Authorization': f'Bearer {session.access_token}'})
            assert profile.status_code == 200 and profile.json()['data']['id'] == account_id
            assert legacy.post('/auth/refresh', json={'mode': 'json',
                               'refresh_token': session.cookies['directus_refresh_token']}).status_code == 200

    with psycopg.connect(os.environ['OPENMATES_DATA_ACCOUNT_SESSION_LOGIN_DATABASE_URL']) as db:
        assert db.execute('SELECT has_column_privilege(current_user, %s, %s, %s), '
                          'has_table_privilege(current_user, %s, %s)',
                          ('public.directus_users', 'password', 'SELECT', 'public.directus_sessions', 'INSERT')
                          ).fetchone() == (False, False)
    print('Account login parity passed (credentials, claims, session expiry, audit and legacy refresh interoperability)')


if __name__ == '__main__':
    main()
