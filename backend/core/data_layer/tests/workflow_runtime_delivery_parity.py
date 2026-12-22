"""Compare Workflow delivery history and website change state with the Directus extension.

Each case runs against two identical synthetic fixtures (one per backend). Responses are
compared after replacing the per-fixture identifiers, and so are the surviving history rows.
"""

import json
import os
from uuid import uuid4

import httpx
import psycopg

OWNER = 'user_sha256:' + 'a' * 64
NOW = 2_000_000_000


def main() -> None:
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_WORKFLOW_RUNTIME_TOKEN']}"}) as native,
    ):
        db.execute("SET session_replication_role = 'replica'")

        def fixture() -> dict:
            workflow, version = str(uuid4()), str(uuid4())
            record = {'id': workflow, 'owner_hash': OWNER, 'version': 1, 'updated_at': 5}
            db.execute('INSERT INTO workflows (id, workflow_id, hashed_user_id, status, version, updated_at, current_version_id, record_json) '
                       "VALUES (%s, %s, %s, 'active', 1, 5, %s, %s)", (uuid4(), workflow, OWNER, version, json.dumps(record)))
            runs = {}
            for name, status in (('run', 'running'), ('done', 'completed'), ('stopped', 'cancelled')):
                run = str(uuid4())
                db.execute('INSERT INTO workflow_runs (id, run_id, workflow_id, version_id, hashed_user_id, status, trigger_type, '
                           "accepted_at, content_retention_mode, content_available) VALUES (%s, %s, %s, %s, %s, %s, 'manual', 1, 'last_5', false)",
                           (uuid4(), run, workflow, version, OWNER, status))
                runs[name] = run
            return {'workflow': workflow, 'version': version, **runs, 'delivery': str(uuid4())}

        def call(backend: str, ids: dict, inputs: dict) -> tuple[int, str]:
            fields = dict(inputs)
            operation = fields.pop('operation')
            body = {'protocol_version': 1, 'workflow_id': ids['workflow'], 'hashed_user_id': OWNER, **fields}
            if backend == 'directus':
                response = legacy.post('/workflow-runtime-transaction', json={'operation': operation, 'data': body})
            else:
                response = native.post(f'/internal/v1/workflow-runtime/{operation}', json=body)
            text = response.text
            for position, (_, value) in enumerate(sorted(ids.items())):
                text = text.replace(value, f'ID{position}')
            return response.status_code, json.dumps(json.loads(text), sort_keys=True)

        def rows(ids: dict) -> list:
            history = db.execute('SELECT status, candidate_index, membership_kind FROM workflow_delivery_history '
                                 'WHERE workflow_id = %s ORDER BY candidate_index, status', (ids['workflow'],)).fetchall()
            runs = db.execute('SELECT status, content_storage FROM workflow_runs WHERE workflow_id = %s ORDER BY status', (ids['workflow'],)).fetchall()
            return [history, runs]

        def compare(name: str, make) -> None:
            outcomes = []
            for backend in ('directus', 'rust'):
                ids = fixtures[backend]
                outcomes.append((call(backend, ids, make(ids)), rows(ids)))
            assert outcomes[0] == outcomes[1], (name, outcomes)

        fixtures = {'directus': fixture(), 'rust': fixture()}
        candidate = {'index': 0, 'fingerprint': 'c' * 64, 'only_new': True}

        def reserve(ids: dict, **extra) -> dict:
            return {'operation': 'delivery_history', 'action': 'reserve', 'run_id': ids['run'], 'node_id': 'send',
                    'delivery_id': ids['delivery'], 'destination_hash': 'b' * 64, 'candidates': [candidate],
                    'expires_at': NOW, **extra}

        compare('key without a stored reference', lambda ids: {'operation': 'delivery_history', 'action': 'key'})
        compare('key with an unknown blob', lambda ids: {'operation': 'delivery_history', 'action': 'key',
                                                          'encrypted_key_ref': 'vault://workflows/delivery_identity_key/missing'})
        compare('reserve', lambda ids: reserve(ids))
        compare('reserve replay returns the original selection', lambda ids: reserve(ids))
        compare('reserve invalid destination', lambda ids: reserve(ids, destination_hash='nope'))
        compare('reserve invalid candidate', lambda ids: reserve(ids, delivery_id=str(uuid4()), candidates=[{'index': -1}]))
        compare('reserve on a terminal run', lambda ids: {**reserve(ids), 'run_id': ids['stopped']})
        compare('release', lambda ids: {'operation': 'delivery_history', 'action': 'release', 'delivery_id': ids['delivery']})
        compare('release again', lambda ids: {'operation': 'delivery_history', 'action': 'release', 'delivery_id': ids['delivery']})
        compare('save over a terminal run is refused', lambda ids: {
            'operation': 'delivery_history', 'action': 'save_run', 'run_id': ids['done'],
            'run': {'run_id': ids['done'], 'workflow_id': ids['workflow'], 'hashed_user_id': OWNER, 'status': 'running'}})
        compare('save with a mismatched run', lambda ids: {
            'operation': 'delivery_history', 'action': 'save_run', 'run_id': ids['run'],
            'run': {'run_id': 'other', 'workflow_id': ids['workflow'], 'hashed_user_id': OWNER}})
        compare('prune a running run', lambda ids: {'operation': 'delivery_history', 'action': 'prune_run_content',
                                                     'run_id': ids['run'], 'content_ref': 'vault://workflows/content/x'})
        compare('invalid content reference', lambda ids: {'operation': 'delivery_history', 'action': 'prune_run_content',
                                                          'run_id': ids['run'], 'content_ref': 'nope'})
        compare('unknown field', lambda ids: {'operation': 'delivery_history', 'action': 'key', 'surprise': True})
        compare('unsupported action', lambda ids: {'operation': 'delivery_history', 'action': 'explode', 'run_id': ids['run']})
        compare('delete run', lambda ids: {'operation': 'delivery_history', 'action': 'delete_run', 'run_id': ids['run']})
        compare('delete run again is refused', lambda ids: {'operation': 'delivery_history', 'action': 'delete_run', 'run_id': ids['run']})

        source = str(uuid4())
        compare('website read on a deleted run is refused', lambda ids: {
            'operation': 'website_changes', 'action': 'read', 'run_id': ids['run'], 'version_id': ids['version'], 'source_id': source})
        compare('website write on a finished run is refused', lambda ids: {
            'operation': 'website_changes', 'action': 'read', 'run_id': ids['done'], 'version_id': ids['version'], 'source_id': source})
        compare('website write against another version is refused', lambda ids: {
            'operation': 'website_changes', 'action': 'read', 'run_id': ids['stopped'], 'version_id': 'old', 'source_id': source})
        compare('website claim of a missing event', lambda ids: {
            'operation': 'website_changes', 'action': 'claim_event', 'run_id': ids['stopped'], 'version_id': ids['version'],
            'event_id': str(uuid4())})
        compare('website unsupported action', lambda ids: {
            'operation': 'website_changes', 'action': 'explode', 'run_id': ids['stopped'], 'version_id': ids['version']})

    print('Workflow delivery history and website change parity passed (keys, reservations, refusals and run deletion)')


if __name__ == '__main__':
    main()
