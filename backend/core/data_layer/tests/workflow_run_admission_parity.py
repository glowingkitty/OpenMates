"""Compare Workflow acceptance, start recovery and cancellation with Directus."""

import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import psycopg


def main() -> None:
    owner, peer = 'a' * 64, 'b' * 64
    workflow, version = str(uuid4()), str(uuid4())
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_WORKFLOW_RUN_ADMISSION_TOKEN']}"}) as native,
    ):
        db.execute("SET session_replication_role = 'replica'")
        db.execute('INSERT INTO workflows (id, workflow_id, hashed_user_id, current_version_id, status) '
                   "VALUES (%s, %s, %s, %s, 'active')", (uuid4(), workflow, owner, version))
        db.execute('INSERT INTO workflow_versions (id, version_id, workflow_id, hashed_user_id) VALUES (%s, %s, %s, %s)',
                   (uuid4(), version, workflow, owner))
        base = {'protocol_version': 1, 'workflow_id': workflow, 'hashed_user_id': owner}
        accept = 'accept_manual_run'
        start = 'start_accepted_run'
        cancel = 'request_run_cancellation'

        def directus(operation: str, inputs: dict) -> httpx.Response:
            return legacy.post('/workflow-runtime-transaction', json={'operation': operation, 'data': inputs})

        def rust(operation: str, inputs: dict) -> httpx.Response:
            return native.post(f'/internal/v1/workflow-run-admission/{operation}', json=inputs)

        def equal(operation: str, inputs: dict, status: int, code: str | None = None):
            before, after = directus(operation, inputs), rust(operation, inputs)
            assert before.status_code == after.status_code == status, (operation, before.status_code, after.status_code)
            assert before.json() == after.json()
            if code:
                assert after.json() == {'error': {'code': code}}
            return after.json()

        request = {**base, 'idempotency_key': 'fixture-run', 'trigger_type': 'manual'}
        blob_ref = f'vault://workflows/workflow_run_invocation/{uuid4()}'
        composed = {**request, 'encrypted_invocation_ref': blob_ref, 'invocation_hash': 'c' * 64}
        equal(accept, {**request, 'hashed_user_id': peer}, 404, 'workflow_not_found')
        equal(accept, composed, 403, 'invocation_not_owned')
        db.execute("INSERT INTO workflow_encrypted_blobs (id, ref, hashed_user_id, kind) VALUES (%s, %s, %s, 'workflow_run_invocation')",
                   (uuid4(), blob_ref, owner))
        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = [pool.submit(call, accept, composed) for call in (directus, rust)]
        responses = [future.result() for future in pending]
        assert all(response.status_code == 200 for response in responses)
        receipts = [response.json()['data'] for response in responses]
        assert sorted(row.pop('accepted') for row in receipts) == [False, True]
        assert receipts[0] == receipts[1]
        run = receipts[0]['run_id']
        assert receipts[0] == {'run_id': run, 'version_id': version, 'workflow_id': workflow, 'status': 'queued'}
        equal(accept, {**composed, 'invocation_hash': 'd' * 64}, 409, 'run_invocation_conflict')
        run_request = {**base, 'run_id': run, 'reclaim_after_seconds': 120}
        equal(start, {**run_request, 'hashed_user_id': peer}, 404, 'run_not_found')
        equal(start, {**run_request, 'reclaim_after_seconds': 'invalid'}, 400, 'invalid_reclaim_timeout')
        equal(start, {**run_request, 'reclaim_after_seconds': None}, 400, 'invalid_reclaim_timeout')
        assert rust(start, run_request).json()['data']['started'] is True
        assert equal(start, run_request, 200)['data']['started'] is False
        equal(start, {**run_request, 'reclaim_after_seconds': 200}, 409, 'reclaim_timeout_conflict')
        db.execute('UPDATE workflow_runs SET started_at = 1 WHERE run_id = %s', (run,))
        assert rust(start, run_request).json()['data']['recovery_generation'] == 1
        assert equal(start, run_request, 200)['data']['started'] is False
        cancel_request = {**base, 'run_id': run}
        assert directus(cancel, cancel_request).json()['data']['status'] == 'cancellation_requested'
        assert equal(cancel, cancel_request, 200)['data']['status'] == 'cancellation_requested'
        assert equal(start, run_request, 200)['data']['started'] is False
        assert db.execute('SELECT encrypted_invocation_ref, invocation_hash FROM workflow_runs WHERE run_id = %s',
                          (run,)).fetchall() == [(blob_ref, 'c' * 64)]

        trigger = str(uuid4())
        scheduled = str(uuid4())
        db.execute('INSERT INTO workflow_triggers (id, trigger_id, claim_status, claim_token_hash, claim_generation) '
                   "VALUES (%s, %s, 'claimed', 'fixture-claim', 2)", (uuid4(), trigger))
        db.execute('INSERT INTO workflow_runs (id, run_id, workflow_id, version_id, hashed_user_id, status, '
                   "trigger_id, trigger_type, claim_token_hash) VALUES (%s, %s, %s, %s, %s, 'queued', %s, 'schedule', 'fixture-claim')",
                   (uuid4(), scheduled, workflow, version, owner, trigger))
        scheduled_request = {**base, 'run_id': scheduled}
        equal(start, scheduled_request, 409, 'run_requires_trigger_claim')
        response = rust(cancel, scheduled_request)
        assert response.status_code == 200 and response.json()['data']['requeue_scheduled_trigger'] is True
        assert equal(cancel, scheduled_request, 200)['data']['status'] == 'cancelled'
        assert db.execute('SELECT claim_status, claim_token_hash, claim_generation FROM workflow_triggers WHERE trigger_id = %s',
                          (trigger,)).fetchone() == (None, None, 2)

    with psycopg.connect(os.environ['OPENMATES_DATA_WORKFLOW_RUN_ADMISSION_DATABASE_URL']) as db:
        assert db.execute("SELECT has_table_privilege('public.workflow_runs', 'SELECT,UPDATE')").fetchone() == (False,)
    print('Workflow run admission parity passed (ownership, ciphertext references, replay, recovery and cancellation)')


if __name__ == '__main__':
    main()
