"""Compare Workflow authoring maintenance writes (legacy head, expiry, purge, pruning) with Directus.

Every case runs against two identical synthetic fixtures, one per backend, and compares the
refusal body, the response and the surviving rows.
"""

import json
import os
from uuid import uuid4

import httpx
import psycopg

OWNER = 'user_sha256:' + 'a' * 64
PEER = 'user_sha256:' + 'b' * 64


def main() -> None:
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_WORKFLOW_AUTHORING_WRITE_TOKEN']}"}) as native,
    ):
        db.execute("SET session_replication_role = 'replica'")

        def directus(path: str, inputs: dict) -> httpx.Response:
            return legacy.post(f'/workflow-authoring-transaction/{path}', json=inputs)

        def rust(path: str, inputs: dict) -> httpx.Response:
            return native.post(f'/internal/v1/workflow-authoring-write/{path}', json=inputs)

        def head(lifecycle: str, auto_delete_at, ref: str) -> str:
            workflow = str(uuid4())
            record = {'id': workflow, 'owner_hash': OWNER, 'lifecycle': lifecycle, 'auto_delete_at': auto_delete_at,
                      'enabled': False, 'status': 'active', 'version': 1, 'updated_at': 5, 'source_chat_id': 'chat-1',
                      'encrypted_title_ref': ref, 'versions': []}
            db.execute('INSERT INTO workflows (id, workflow_id, hashed_user_id, status, version, updated_at, record_json) '
                       'VALUES (%s, %s, %s, %s, 1, 5, %s)', (uuid4(), workflow, OWNER, 'active', json.dumps(record)))
            db.execute("INSERT INTO workflow_encrypted_blobs (id, ref, hashed_user_id, kind) VALUES (%s, %s, %s, 'title')",
                       (uuid4(), ref, OWNER))
            return workflow

        def refusal(path: str, inputs: dict, status: int, code: str) -> None:
            before, after = directus(path, inputs), rust(path, inputs)
            assert before.status_code == after.status_code == status, (path, before.status_code, after.status_code)
            assert before.json() == after.json() == {'error': {'code': code}}, (path, before.json(), after.json())

        base = {'owner_hash': OWNER, 'expected_version': 1, 'cutoff': 100}
        refusal('expire-temporary', {**base, 'owner_hash': 'bad', 'workflow_id': 'w'}, 400, 'invalid_owner')
        refusal('expire-temporary', {**base, 'workflow_id': str(uuid4())}, 409, 'head_conflict')
        refusal('legacy-head', {'owner_hash': OWNER, 'workflow_id': 'w', 'expected_version': 0, 'record': {}}, 400, 'invalid_version')
        refusal('prune-mutations', {'cutoff': 1, 'owner_hash': 'bad'}, 400, 'invalid_owner')
        # An unknown path is outside the contract (callers only send the routes above):
        # Directus answers with its own route error, Rust with unknown_operation; both refuse with 404.
        assert directus('no-such-operation', {}).status_code == rust('no-such-operation', {}).status_code == 404

        outcomes = []
        for call in (directus, rust):
            ref = f'vault://workflows/title/{uuid4()}'
            workflow = head('temporary', 50, ref)
            peer = call('expire-temporary', {**base, 'owner_hash': PEER, 'workflow_id': workflow})
            assert peer.status_code == 409 and peer.json() == {'error': {'code': 'head_conflict'}}, (call.__name__, peer.text[:300])
            late = head('temporary', 500, f'vault://workflows/title/{uuid4()}')
            blocked = call('expire-temporary', {**base, 'workflow_id': late})
            assert blocked.status_code == 409 and blocked.json() == {'error': {'code': 'expiration_conflict'}}, (call.__name__, blocked.text[:300])
            done = call('expire-temporary', {**base, 'workflow_id': workflow})
            assert done.status_code == 200 and done.json() == {'data': {'expired': True}}, (call.__name__, done.status_code, done.text[:300])
            gone = db.execute('SELECT (SELECT count(*) FROM workflows WHERE workflow_id = %s), '
                              '(SELECT count(*) FROM workflow_encrypted_blobs WHERE ref = %s)', (workflow, ref)).fetchone()
            outcomes.append(gone)
        assert outcomes[0] == outcomes[1] == (0, 0), outcomes

        purged = []
        for call in (directus, rust):
            ref = f'vault://workflows/title/{uuid4()}'
            workflow = head('chat_embed', None, ref)
            wrong = call('purge-chat-embed', {**base, 'workflow_id': workflow, 'source_chat_id': 'other'})
            assert wrong.status_code == 409 and wrong.json() == {'error': {'code': 'chat_purge_conflict'}}
            done = call('purge-chat-embed', {**base, 'workflow_id': workflow, 'source_chat_id': 'chat-1'})
            assert done.status_code == 200 and done.json() == {'data': {'purged': True}}
            purged.append(db.execute('SELECT count(*) FROM workflows WHERE workflow_id = %s', (workflow,)).fetchone())
        assert purged[0] == purged[1] == (0,), purged

        legacy_heads = []
        for call in (directus, rust):
            workflow = head('persisted', None, f'vault://workflows/title/{uuid4()}')
            record = db.execute('SELECT record_json FROM workflows WHERE workflow_id = %s', (workflow,)).fetchone()[0]
            record = json.loads(record) if isinstance(record, str) else record
            conflict = call('legacy-head', {'owner_hash': OWNER, 'workflow_id': workflow, 'expected_version': 1,
                                            'record': {**record, 'encrypted_title_ref': 'vault://workflows/title/other'}})
            assert conflict.status_code == 409 and conflict.json() == {'error': {'code': 'head_content_conflict'}}
            updated = call('legacy-head', {'owner_hash': OWNER, 'workflow_id': workflow, 'expected_version': 1,
                                           'record': {**record, 'enabled': True, 'updated_at': 9}})
            assert updated.status_code == 200
            data = updated.json()['data']['record']
            legacy_heads.append((data['version'], data['enabled'], data['updated_at'],
                                 db.execute('SELECT version, enabled, updated_at FROM workflows WHERE workflow_id = %s', (workflow,)).fetchone()))
        assert legacy_heads[0] == legacy_heads[1] == (2, True, 9, (2, True, 9)), legacy_heads

        pruned = []
        for call in (directus, rust):
            ref = f'vault://workflows/before/{uuid4()}'
            operation = str(uuid4())
            db.execute("INSERT INTO workflow_authoring_operations (id, operation_id, hashed_user_id, request_hash, outcomes_json, created_at) "
                       "VALUES (%s, %s, %s, 'sha256:' || repeat('c', 64), %s, 1)", (uuid4(), operation, OWNER, json.dumps([{'workflow_id': 'w', 'after_ref': ref}])))
            db.execute("INSERT INTO workflow_input_mutations (id, operation_id, hashed_user_id, target_type, target_id, encrypted_before_ref, created_at) "
                       "VALUES (%s, %s, %s, 'workflow', 'w', %s, 1)", (uuid4(), operation, OWNER, ref))
            db.execute("INSERT INTO workflow_encrypted_blobs (id, ref, hashed_user_id, kind) VALUES (%s, %s, %s, 'before')", (uuid4(), ref, OWNER))
            result = call('prune-mutations', {'cutoff': 1, 'owner_hash': OWNER})
            assert result.status_code == 200 and result.json()['data']['pruned'] >= 1
            outcome = db.execute('SELECT outcomes_json FROM workflow_authoring_operations WHERE operation_id = %s', (operation,)).fetchone()[0]
            outcome = json.loads(outcome) if isinstance(outcome, str) else outcome
            pruned.append((outcome, db.execute('SELECT count(*) FROM workflow_encrypted_blobs WHERE ref = %s', (ref,)).fetchone()))
        assert pruned[0] == pruned[1] == ([{'workflow_id': 'w', 'after_ref': None, 'expired': True}], (0,)), pruned

    with psycopg.connect(os.environ['OPENMATES_DATA_WORKFLOW_AUTHORING_WRITE_DATABASE_URL']) as db:
        assert db.execute("SELECT has_table_privilege('public.workflows', 'SELECT,DELETE')").fetchone() == (False,)
    print('Workflow authoring write parity passed (legacy head, expiry, chat purge, pruning and refusals)')


if __name__ == '__main__':
    main()
