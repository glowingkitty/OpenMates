"""Check real Directus access tokens against the replacement identity path."""

import asyncio
import os
import secrets
from uuid import uuid4

import httpx
import jwt
import psycopg

from backend.core.api.app.services.directus.account_access_identity_client import (
    native_account_identity_client, read_login_account, resolve_account_identity,
)


async def main() -> None:
    workload = native_account_identity_client()
    assert workload is not None
    async with httpx.AsyncClient(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], timeout=20, trust_env=False) as legacy:
        admin = await legacy.post('/auth/login', json={'email': os.environ['DATABASE_ADMIN_EMAIL'],
                                                      'password': os.environ['DATABASE_ADMIN_PASSWORD']})
        assert admin.status_code == 200
        admin_token = admin.json()['data']['access_token']
        email = f'fixture-{uuid4().hex}@example.org'
        password = secrets.token_urlsafe(24)
        created = await legacy.post('/users', headers={'Authorization': f'Bearer {admin_token}'}, json={
            'email': email, 'password': password, 'status': 'active',
        })
        assert created.status_code == 200
        account = created.json()['data']['id']

        async def verify(token: str, expected: bool) -> None:
            reference = await legacy.get('/users/me', headers={'Authorization': f'Bearer {token}'})
            success, result = await resolve_account_identity(workload, token)
            assert (reference.status_code == 200) == success == expected
            if expected:
                assert result == reference.json()['data'] == {'id': account}
            else:
                assert result is None

        ordinary = await legacy.post('/auth/login', json={'email': email, 'password': password, 'mode': 'cookie'})
        assert ordinary.status_code == 200
        ordinary_token = ordinary.json()['data']['access_token']
        await verify(ordinary_token, True)

        def disconnected(_request: httpx.Request) -> httpx.Response:
            raise AssertionError('The account lookup contacted the legacy service')

        async with httpx.AsyncClient(transport=httpx.MockTransport(disconnected)) as stopped_legacy:
            assert await read_login_account(stopped_legacy, 'http://cms', ordinary_token, expected_account=account) == (
                200, {'id': account},
            )
            assert await read_login_account(
                stopped_legacy, 'http://cms', ordinary_token, expected_account=str(uuid4()),
            ) == (401, {})
        await verify('unknown-fixture-token', False)
        async with httpx.AsyncClient(trust_env=False) as native_denied:
            response = await native_denied.post(f"{os.environ['OPENMATES_DATA_URL']}/internal/v1/account-access-identity",
                                                json={'credential': 'signed', 'account_id': account})
        assert response.status_code == 401

        session = await legacy.post('/auth/login', json={'email': email, 'password': password, 'mode': 'session'})
        assert session.status_code == 200
        session_token = session.cookies['directus_session_token']
        legacy.cookies.clear()
        claims = jwt.decode(session_token, os.environ['DIRECTUS_SECRET'], algorithms=['HS256'], issuer='directus')
        await verify(session_token, True)
        with psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db:
            assert db.execute('DELETE FROM directus_sessions WHERE token = %s AND "user" = %s',
                              (claims['session'], account)).rowcount == 1
            static = secrets.token_hex(24)
            db.execute('UPDATE directus_users SET token = %s WHERE id = %s', (static, account))
            await verify(session_token, False)
            await verify(static, True)
            db.execute("UPDATE directus_users SET status = 'suspended' WHERE id = %s", (account,))
            await verify(static, False)

    with psycopg.connect(os.environ['OPENMATES_DATA_ACCOUNT_ACCESS_IDENTITY_DATABASE_URL']) as db:
        assert db.execute("SELECT has_column_privilege('public.directus_users', 'token', 'SELECT'), "
                          "has_column_privilege('public.directus_sessions', 'token', 'SELECT')").fetchone() == (False, False)
    print('Account identity parity passed')


if __name__ == '__main__':
    asyncio.run(main())
