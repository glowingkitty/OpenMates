"""Compare atomic encrypted Specification mutations with the pinned Directus extension."""

import hashlib
import os
from uuid import uuid4

import httpx
import psycopg


def sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def run_transactions(client: httpx.Client, path: str, initial: dict) -> list:
    def transaction(body: dict, expected: int, code: str | None = None):
        response = client.post(path, json=body)
        assert response.status_code == expected, (body['operation'], response.status_code, expected)
        if code:
            assert response.json()['error']['code'] == code
            return None
        data = response.json()['data']
        for kind in ('specification', 'revision'):
            assert data[kind].pop('id')
            for time_field in ('created_at', 'updated_at', 'approved_at'):
                if time_field in data[kind] and data[kind][time_field] is not None:
                    assert isinstance(data[kind][time_field], int)
                    data[kind][time_field] = 'timestamp'
        return data

    transaction({**initial, 'key_wrappers': []}, 400, 'invalid_key_wrappers')
    created = transaction(initial, 200)
    replayed = transaction(initial, 200)
    assert replayed['replayed'] is True
    transaction({**initial, 'encrypted_title': 'ciphertext-changed'}, 409, 'revision_identity_conflict')
    transaction({**initial, 'operation': 'approve', 'actor_hash': sha('unrelated'),
                 'hashed_user_id': sha('unrelated'), 'hashed_team_id': None}, 404, 'project_not_found')
    revision = {**initial, 'operation': 'revise', 'encrypted_specification_document': 'ciphertext-revision',
                'base_revision_id': initial['revision_id'], 'revision_id': str(uuid4())}
    revised = transaction(revision, 200)
    transaction({**revision, 'revision_id': str(uuid4())}, 409, 'revision_conflict')
    approval = {**revision, 'operation': 'approve'}
    transaction({**approval, 'revision_id': initial['revision_id']}, 409, 'revision_conflict')
    transaction({**approval, 'content_hash': sha('different commitment')}, 409, 'revision_conflict')
    approved = transaction(approval, 200)
    assert transaction({**approval, 'actor_hash': sha('second reviewer')}, 200) == approved
    assert created['specification']['version'] == 1
    assert revised['specification']['version'] == 2
    assert approved['specification']['version'] == 3
    assert approved['revision']['approved_by_hash'] == initial['actor_hash']
    assert approved['revision']['encrypted_specification_document'] == 'ciphertext-revision'
    for result in (revised, approved):
        assert result['revision']['revision_id'] == result['specification']['current_revision_id']
        result['revision']['revision_id'] = result['specification']['current_revision_id'] = 'revision'
    return [created, replayed, revised, approved]


def main() -> None:
    native_path = '/internal/v1/specification-transaction'
    with (
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], timeout=20, trust_env=False,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], timeout=20, trust_env=False,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_SPECIFICATION_WRITE_TOKEN']}"}) as native,
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
    ):
        assert native.post(native_path, headers={'Authorization': 'Bearer unrelated'}, json={}).status_code == 401
        for team in (False, True):
            project = str(uuid4())
            owner = None if team else sha('owner')
            team_hash = sha('team') if team else None
            db.execute(
                'INSERT INTO projects (id, project_id, hashed_user_id, hashed_team_id, created_by_user_hash, '
                'encrypted_name, encrypted_description, encrypted_icon, encrypted_color, created_at, updated_at, '
                'last_opened_at) VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, 1, 1, 1)',
                (uuid4(), project, owner, team_hash, sha('owner'), 'ciphertext-name', 'ciphertext-description',
                 'ciphertext-icon', 'ciphertext-color'),
            )
            wrappers = [{'key_type': 'project', 'hashed_project_id': sha(project),
                         'encrypted_specification_key': 'ciphertext-project-key'}]
            if team:
                wrappers.append({'team_key_epoch': 4, 'key_type': 'team', 'hashed_team_id': team_hash,
                                 'encrypted_specification_key': 'ciphertext-team-key'})
            initial = {'operation': 'create', 'project_id': project, 'home_project_hash': sha(project),
                       'specification_id': str(uuid4()), 'revision_id': str(uuid4()), 'actor_hash': sha('actor'),
                       'hashed_user_id': owner, 'hashed_team_id': team_hash, 'content_hash': sha('commitment'),
                       'project_surface_catalog_revision_id': 'catalog-r1', 'encrypted_title': 'ciphertext-title',
                       'encrypted_summary': 'ciphertext-summary', 'encrypted_specification_document': 'ciphertext-doc',
                       'key_wrappers': wrappers}
            expected = run_transactions(legacy, '/specification-transaction', initial)
            for collection in ('user_specification_revisions', 'user_specifications'):
                db.execute(f'DELETE FROM {collection} WHERE specification_id = %s', (initial['specification_id'],))
            assert run_transactions(native, native_path, initial) == expected
            db.execute('DELETE FROM user_specification_revisions WHERE specification_id = %s', (initial['specification_id'],))
            db.execute('DELETE FROM user_specifications WHERE specification_id = %s', (initial['specification_id'],))
            assert run_transactions(legacy, '/specification-transaction', initial) == expected

    with psycopg.connect(os.environ['OPENMATES_DATA_SPECIFICATION_WRITE_DATABASE_URL']) as db:
        assert db.execute('SELECT has_table_privilege(current_user, %s, %s), '
                          'has_table_privilege(current_user, %s, %s)',
                          ('public.user_specifications', 'SELECT', 'public.user_specification_revisions', 'UPDATE')
                          ).fetchone() == (False, False)
    print('Specification parity passed')


if __name__ == '__main__':
    main()
