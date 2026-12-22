"""Compare the Workflow authoring commit (head, versions, trigger, blobs, undo) with Directus.

Each case runs against two identical synthetic fixtures, one per backend. Responses are compared
after replacing the per-fixture identifiers, and so are the surviving rows and counts.
"""

import json
import os
from uuid import uuid4

import httpx
import psycopg

OWNER = 'user_sha256:' + 'a' * 64
CHECKSUM = 'sha256:' + 'd' * 64


def main() -> None:
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_WORKFLOW_AUTHORING_WRITE_TOKEN']}"}) as native,
    ):
        db.execute("SET session_replication_role = 'replica'")

        def ids() -> dict:
            return {name: str(uuid4()) for name in ('workflow', 'version', 'graph', 'title', 'op', 'undo', 'trigger')}

        def blob(ref: str, kind: str) -> dict:
            return {'ref': ref, 'kind': kind, 'owner_hash': OWNER, 'ciphertext': 'opaque-fixture', 'checksum': CHECKSUM, 'created_at': 10}

        def commit(i: dict, operation: str, expected, version: int, *, trigger: bool = False, undo: str | None = None,
                   stage: bool = True, request_hash: str = CHECKSUM) -> dict:
            graph, title = f"vault://workflows/graph/{i['graph']}", f"vault://workflows/title/{i['title']}"
            record = {'id': i['workflow'], 'owner_hash': OWNER, 'version': version, 'status': 'active', 'enabled': False,
                      'current_version_id': i['version'], 'encrypted_graph_ref': graph, 'encrypted_graph_checksum': CHECKSUM,
                      'encrypted_title_ref': title, 'created_at': 10, 'updated_at': 20 + version,
                      'versions': [{'id': i['version'], 'encrypted_graph_ref': graph, 'encrypted_graph_checksum': CHECKSUM, 'version_number': 1}]}
            trigger_row = None
            if trigger:
                trigger_row = {'trigger_id': i['trigger'], 'workflow_id': i['workflow'], 'owner_hash': OWNER, 'version_id': i['version'],
                               'owner_user_id': 'fixture-owner', 'trigger_type': 'manual', 'enabled': False, 'created_at': 10, 'updated_at': 21}
            return {'owner_hash': OWNER, 'operation_id': operation, 'request_hash': request_hash, 'session_id': 'session-1',
                    'undo_of_operation_id': undo,
                    'writes': [{'workflow_id': i['workflow'], 'expected_version': expected, 'record': record, 'trigger': trigger_row}],
                    'blobs': [blob(graph, 'graph'), blob(title, 'title')] if stage else [], 'obsolete_refs': [],
                    'mutations': [{'id': str(uuid4()), 'operation_id': operation, 'hashed_user_id': OWNER, 'type': 'update',
                                   'target_type': 'workflow', 'target_id': i['workflow'], 'encrypted_after_ref': graph,
                                   'encrypted_after_checksum': CHECKSUM, 'created_at': 20}],
                    'outcomes': [{'workflow_id': i['workflow'], 'version': version, 'after_ref': graph}]}

        def send(backend: str, payload: dict, known: dict) -> tuple[int, str]:
            if backend == 'directus':
                response = legacy.post('/workflow-authoring-transaction/', json=payload)
            else:
                response = native.post('/internal/v1/workflow-authoring-write/commit', json=payload)
            text = response.text
            # Name each random id by its role, so both backends map to the same placeholders.
            for name, value in known.items():
                text = text.replace(value, f'ID_{name}')
            return response.status_code, json.dumps(json.loads(text), sort_keys=True)

        def snapshot(known: dict) -> list:
            workflow = known['workflow']
            return [
                db.execute('SELECT version, status, enabled, lifecycle, source FROM workflows WHERE workflow_id = %s', (workflow,)).fetchall(),
                db.execute('SELECT count(*) FROM workflow_versions WHERE workflow_id = %s', (workflow,)).fetchone(),
                db.execute('SELECT count(*) FROM workflow_triggers WHERE workflow_id = %s', (workflow,)).fetchone(),
                db.execute('SELECT count(*), count(undone_at) FROM workflow_input_mutations WHERE target_id = %s', (workflow,)).fetchone(),
                db.execute('SELECT count(*) FROM workflow_encrypted_blobs WHERE ref LIKE %s OR ref LIKE %s',
                           (f"%{known['graph']}", f"%{known['title']}")).fetchone(),
            ]

        known = {'directus': ids(), 'rust': ids()}

        def step(name: str, build) -> None:
            outcomes = []
            for backend in ('directus', 'rust'):
                outcomes.append((send(backend, build(known[backend]), known[backend]), snapshot(known[backend])))
            assert outcomes[0] == outcomes[1], (name, outcomes)

        step('missing owner is refused', lambda i: {**commit(i, i['op'], None, 1), 'owner_hash': 'bad'})
        step('wrong version for a new head', lambda i: commit(i, i['op'], None, 2))
        step('unstaged blob is refused', lambda i: commit(i, i['op'], None, 1, stage=False))
        step('invalid mutation target', lambda i: {**commit(i, i['op'], None, 1), 'mutations': [{**commit(i, i['op'], None, 1)['mutations'][0], 'target_id': 'other'}]})
        step('create head with trigger', lambda i: commit(i, i['op'], None, 1, trigger=True))
        step('replay returns the stored receipt', lambda i: commit(i, i['op'], None, 1, trigger=True))
        step('replay with a different hash conflicts', lambda i: commit(i, i['op'], None, 1, trigger=True, request_hash='sha256:' + 'e' * 64))
        step('creating an existing head conflicts', lambda i: commit(i, i['undo'], None, 1))
        step('update head', lambda i: commit(i, i['undo'] + '-update', 1, 2, trigger=True, stage=False))
        step('stale expected version conflicts', lambda i: commit(i, i['undo'] + '-stale', 1, 2, stage=False))
        step('undo of an unknown operation conflicts', lambda i: commit(i, i['undo'] + '-undo', 2, 3, stage=False, undo='missing-operation'))
        step('undo restores the previous version', lambda i: commit(i, i['undo'] + '-undo-ok', 2, 3, stage=False, undo=i['undo'] + '-update'))

    print('Workflow authoring commit parity passed (create, replay, conflicts, trigger, versions and undo)')


if __name__ == '__main__':
    main()
