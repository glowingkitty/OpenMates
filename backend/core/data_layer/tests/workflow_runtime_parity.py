"""Compare Workflow scheduler, event trigger and stale-state reconciliation with Directus.

Each case runs against two identical synthetic fixtures (one per backend) so mutating
operations can be compared by response shape, refusal code and resulting rows.
"""

import os
from uuid import uuid4

import httpx
import psycopg

NOW = 2_000_000_000


def main() -> None:
    owner = 'a' * 64
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_WORKFLOW_RUNTIME_TOKEN']}"}) as native,
    ):
        db.execute("SET session_replication_role = 'replica'")

        def directus(operation: str, inputs: dict) -> httpx.Response:
            return legacy.post('/workflow-runtime-transaction', json={'operation': operation, 'data': {'protocol_version': 1, **inputs}})

        def rust(operation: str, inputs: dict) -> httpx.Response:
            return native.post(f'/internal/v1/workflow-runtime/{operation}', json={'protocol_version': 1, **inputs})

        def trigger(kind: str, **fields) -> tuple[str, str]:
            trigger_id, workflow = str(uuid4()), str(uuid4())
            row = {'trigger_id': trigger_id, 'workflow_id': workflow, 'version_id': str(uuid4()), 'hashed_user_id': owner,
                   'owner_user_id': 'fixture-owner', 'trigger_type': kind, 'enabled': True, 'next_run_at': 1,
                   'encrypted_schedule_config_ref': 'vault://workflows/schedule/fixture', **fields}
            db.execute(f"INSERT INTO workflow_triggers (id, {', '.join(row)}) VALUES (%s, {', '.join(['%s'] * len(row))})",
                       (uuid4(), *row.values()))
            return trigger_id, workflow

        def refusal(operation: str, inputs: dict, status: int, code: str) -> None:
            before, after = directus(operation, inputs), rust(operation, inputs)
            assert before.status_code == after.status_code == status, (operation, before.status_code, after.status_code)
            assert before.json() == after.json() == {'error': {'code': code}}, (operation, before.json(), after.json())

        def shape(value: dict) -> set[str]:
            return set(value['data'])

        refusal('claim_due_trigger', {'trigger_id': str(uuid4())}, 404, 'trigger_not_found')
        refusal('claim_due_trigger', {'trigger_id': 1}, 400, 'invalid_trigger_id')
        refusal('list_due_triggers', {'limit': 0}, 400, 'invalid_limit')
        refusal('list_due_triggers', {'limit': 10, 'extra': 1}, 400, 'invalid_request')
        future, _ = trigger('schedule', next_run_at=NOW + 86_400)
        refusal('claim_due_trigger', {'trigger_id': future}, 409, 'trigger_not_due')
        bare, _ = trigger('schedule', encrypted_schedule_config_ref=None)
        refusal('claim_due_trigger', {'trigger_id': bare}, 409, 'encrypted_schedule_required')

        # Claim, replay, stale token, start and advance produce the same shapes on both backends.
        results = []
        for call in (directus, rust):
            trigger_id, workflow = trigger('schedule')
            claimed = call('claim_due_trigger', {'trigger_id': trigger_id})
            assert claimed.status_code == 200 and claimed.json()['data']['accepted'] is True, (call.__name__, claimed.text[:300])
            data = claimed.json()['data']
            # A repeat claim while the lease is live names the same queued run without a new token.
            again = call('claim_due_trigger', {'trigger_id': trigger_id})
            assert again.status_code == 200 and again.json()['data']['accepted'] is False \
                and again.json()['data']['run_id'] == data['run_id'] and 'claim_token' not in again.json()['data'], \
                (call.__name__, again.status_code, again.text[:300])
            bad = call('start_claimed_run', {'trigger_id': trigger_id, 'run_id': data['run_id'], 'claim_generation': data['claim_generation'], 'claim_token': 'x' * 8})
            assert bad.status_code == 409 and bad.json() == {'error': {'code': 'stale_claim'}}
            start_inputs = {'trigger_id': trigger_id, 'run_id': data['run_id'], 'claim_generation': data['claim_generation'], 'claim_token': data['claim_token']}
            started = call('start_claimed_run', start_inputs)
            assert started.status_code == 200 and started.json()['data']['started'] is True
            again = call('start_claimed_run', start_inputs).json()['data']
            assert again['started'] is False and again['status'] == 'running'
            assert call('advance_claimed_trigger', {'trigger_id': trigger_id, 'claim_generation': data['claim_generation'],
                                                    'claim_token': data['claim_token'], 'next_run_at': 1}).status_code == 409
            advanced = call('advance_claimed_trigger', {'trigger_id': trigger_id, 'claim_generation': data['claim_generation'],
                                                        'claim_token': data['claim_token'], 'next_run_at': 0})
            assert advanced.json()['data'] == {'trigger_id': trigger_id, 'next_run_at': None, 'completed': True}
            row = db.execute('SELECT enabled, next_run_at, claim_status FROM workflow_triggers WHERE trigger_id = %s', (trigger_id,)).fetchone()
            run = db.execute('SELECT status, trigger_type, content_retention_mode FROM workflow_runs WHERE run_id = %s', (data['run_id'],)).fetchone()
            results.append((shape(claimed.json()), row, run))
        assert results[0] == results[1], results

        # Event triggers: mismatch refusal, acceptance and receipt replay.
        project = 'p' * 64
        outcomes = []
        for call in (directus, rust):
            trigger_id, _ = trigger('event', hashed_project_id=project, source='fixture', event_type='created', next_run_at=None)
            event = {'trigger_id': trigger_id, 'event_id': 'evt-1', 'hashed_user_id': owner, 'hashed_project_id': project,
                     'source': 'fixture', 'event_type': 'created'}
            wrong = call('accept_event_trigger', {**event, 'source': 'other'})
            assert wrong.status_code == 409 and wrong.json() == {'error': {'code': 'event_trigger_mismatch'}}
            first = call('accept_event_trigger', event).json()['data']
            replay = call('accept_event_trigger', event).json()['data']
            assert first['accepted'] is True and replay == {'accepted': False, 'run_id': first['run_id']}
            outcomes.append(sorted(first))
        assert outcomes[0] == outcomes[1]

        # Reconcile: a stale queued run becomes failed with the same reason and an expired delivery is fenced.
        reasons = []
        for call in (directus, rust):
            workflow, run_id = str(uuid4()), str(uuid4())
            db.execute("INSERT INTO workflow_runs (id, run_id, workflow_id, version_id, hashed_user_id, status, trigger_type, accepted_at) "
                       "VALUES (%s, %s, %s, %s, %s, 'queued', 'manual', 1)", (uuid4(), run_id, workflow, str(uuid4()), owner))
            done = call('reconcile_stale_workflow_state', {'now': NOW, 'limit': 500, 'queued_timeout_seconds': 60,
                                                           'active_timeout_seconds': 60, 'wait_default_timeout_seconds': 60})
            assert done.status_code == 200 and run_id in done.json()['data']['finished_run_ids'], \
                (call.__name__, done.status_code, done.text[:300])
            reasons.append(db.execute('SELECT status, error_summary, finished_at FROM workflow_runs WHERE run_id = %s', (run_id,)).fetchone())
        assert reasons[0] == reasons[1] == ('failed', 'Workflow execution did not start in time', NOW), reasons
        refusal('reconcile_stale_workflow_state', {'now': NOW, 'limit': 0, 'queued_timeout_seconds': 1,
                                                   'active_timeout_seconds': 1, 'wait_default_timeout_seconds': 1}, 400, 'invalid_limit')

    with psycopg.connect(os.environ['OPENMATES_DATA_WORKFLOW_RUNTIME_DATABASE_URL']) as db:
        assert db.execute("SELECT has_table_privilege('public.workflow_triggers', 'SELECT,UPDATE')").fetchone() == (False,)
    print('Workflow runtime parity passed (claims, stale tokens, events, reconciliation and refusals)')


if __name__ == '__main__':
    main()
