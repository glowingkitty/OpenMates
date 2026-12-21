"""Compare atomic Personal balance, usage, hold and orchestration commits."""

import hashlib
import os
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4

import httpx
import psycopg


def main() -> None:
    native_path = '/internal/v1/personal-charge'
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_PERSONAL_CHARGE_WRITE_TOKEN']}"}) as native,
    ):
        account = str(uuid4())
        owner = hashlib.sha256(account.encode()).hexdigest()
        charge, usage, tree, chat, turn = (str(uuid4()) for _ in range(5))
        db.execute("INSERT INTO directus_users (id, account_id, email, status, encrypted_credit_balance) "
                   "VALUES (%s, 'TEST846', %s, 'active', 'opaque-before')", (account, f'fixture-{account}@example.org'))
        body = {'protocol_version': 1, 'user_id': account, 'hashed_user_id': owner,
                'app_id': 'ai', 'skill_id': 'ask', 'charge_id': charge,
                'requested_credits': 10, 'charged_credits': 8, 'reservation_required': True,
                'current_credits': 30, 'expected_encrypted_balance': 'opaque-before', 'new_encrypted_balance': 'opaque-after',
                'usage_entry': {'id': usage, 'user_id_hash': owner, 'app_id': 'ai', 'skill_id': 'ask', 'charge_id': charge,
                                'type': 'skill_execution', 'source': 'chat', 'created_at': 1, 'updated_at': 1,
                                'encrypted_credits_costs_total': 'opaque-total', 'encrypted_input_tokens': 'opaque-input',
                                'encrypted_llm_usage_breakdown': 'opaque-breakdown'}}

        def directus(payload: dict) -> httpx.Response:
            return legacy.post('/sub-chat-orchestration-transaction',
                               json={'operation': 'commit_personal_charge', 'data': payload})

        def rust(payload: dict) -> httpx.Response:
            return native.post(native_path, json=payload)

        def rejects(payload: dict, status: int, code: str) -> None:
            left, right = directus(payload), rust(payload)
            assert left.status_code == right.status_code == status, (code, left.status_code, right.status_code)
            assert left.json() == right.json() == {'error': {'code': code}}

        rejects({**body, 'protocol_version': 2}, 426, 'client_update_required')
        rejects({**body, 'user_id': str(uuid4())}, 404, 'billing_user_not_found')
        rejects({**body, 'usage_entry': {**body['usage_entry'], 'skill_id': 'mismatch'}}, 409, 'usage_identity_mismatch')
        rejects(body, 409, 'billing_reservation_required')
        db.execute(
            "INSERT INTO billing_reservations (id, charge_id, subject_kind, subject_hash, actor_user_hash, app_id, "
            "skill_id, quoted_credits, state, created_at, updated_at, last_seen_at, review_after_at) "
            "VALUES (%s, %s, 'personal', %s, %s, 'ai', 'ask', 10, 'reserved', now(), now(), now(), now())",
            (uuid4(), charge, owner, owner),
        )
        rejects({**body, 'current_credits': None}, 409, 'current_credits_required')
        rejects({**body, 'current_credits': -500}, 402, 'personal_credit_floor_exceeded')
        rejects({**body, 'charged_credits': 11}, 409, 'reservation_not_chargeable')
        assert native.post(native_path, headers={'Authorization': 'Bearer unrelated'}, json=body).status_code == 401

        db.execute(
            'INSERT INTO sub_chat_orchestrations (id, hashed_user_id, root_chat_id, root_turn_id, max_depth, '
            'descendant_limit, credit_limit, reserved_credits, spent_credits, version, status, created_at, updated_at, expires_at) '
            "VALUES (%s, %s, %s, %s, 2, 3, 10, 10, 0, 1, 'active', now(), now(), now() + interval '1 day')",
            (tree, owner, chat, turn),
        )
        for portion in (6, 4):
            db.execute(
                'INSERT INTO sub_chat_orchestration_operations (id, operation_id, charge_id, orchestration_id, root_chat_id, '
                'actual_chat_id, depth, app_id, skill_id, phase, quoted_credits, state, created_at, updated_at) '
                "VALUES (%s, %s, %s, %s, %s, %s, 0, 'ai', 'ask', 'inference', %s, 'reserved', "
                "now() - make_interval(secs => %s), now())",
                (uuid4(), str(uuid4()), charge, tree, chat, chat, portion, portion),
            )
        body['usage_entry']['orchestration_id'] = tree
        rejects({**body, 'expected_encrypted_balance': 'stale'}, 409, 'stale_credit_balance')
        assert db.execute('SELECT reserved_credits, spent_credits, version FROM sub_chat_orchestrations WHERE id = %s',
                          (tree,)).fetchone() == (10, 0, 1)
        with ThreadPoolExecutor(max_workers=2) as pool:
            pending = [pool.submit(call, body) for call in (directus, rust)]
        receipts = [result.result() for result in pending]
        assert [response.status_code for response in receipts] == [200, 200]
        receipt_rows = [response.json()['data'] for response in receipts]
        assert sorted(row.pop('idempotent') for row in receipt_rows) == [False, True]
        assert receipt_rows[0] == receipt_rows[1] == {'charge_id': charge, 'charged_credits': 8,
                                                      'encrypted_balance_after': 'opaque-after', 'usage_id': usage,
                                                      'state': 'committed'}
        assert db.execute('SELECT state, actual_credits FROM billing_reservations WHERE charge_id = %s', (charge,)).fetchone() == ('settled', 8)
        assert db.execute('SELECT reserved_credits, spent_credits, version FROM sub_chat_orchestrations WHERE id = %s',
                          (tree,)).fetchone() == (0, 8, 2)
        assert db.execute('SELECT state, actual_credits FROM sub_chat_orchestration_operations WHERE orchestration_id = %s '
                          'ORDER BY quoted_credits DESC', (tree,)).fetchall() == [('settled', 4), ('settled', 4)]
        assert db.execute('SELECT encrypted_credits_costs_total, encrypted_input_tokens, encrypted_llm_usage_breakdown FROM usage '
                          'WHERE id = %s', (usage,)).fetchall() == [('opaque-total', 'opaque-input', 'opaque-breakdown')]
        assert db.execute('SELECT encrypted_credit_balance FROM directus_users WHERE id = %s', (account,)).fetchone() == ('opaque-after',)
        rejects({**body, 'requested_credits': 9}, 409, 'charge_identity_mismatch')

        code_charge = f'code-run:{uuid4()}'
        code_usage = str(uuid4())
        code = {**body, 'charge_id': code_charge, 'app_id': 'code', 'skill_id': 'run',
                'reservation_required': False, 'requested_credits': 3, 'charged_credits': 3,
                'current_credits': 22, 'expected_encrypted_balance': 'opaque-after',
                'new_encrypted_balance': 'opaque-after-code',
                'usage_entry': {**body['usage_entry'], 'id': code_usage, 'charge_id': code_charge,
                                'app_id': 'code', 'skill_id': 'run', 'orchestration_id': None,
                                'encrypted_code_run_filenames': 'opaque-filenames',
                                'encrypted_code_run_duration_seconds': 'opaque-duration'}}
        assert rust(code).json() == {'data': {'charge_id': code_charge, 'charged_credits': 3,
                                             'encrypted_balance_after': 'opaque-after-code', 'usage_id': code_usage,
                                             'state': 'committed', 'idempotent': False}}
        assert directus(code).json()['data']['idempotent'] is True
        assert db.execute('SELECT encrypted_code_run_filenames, encrypted_code_run_duration_seconds FROM usage '
                          'WHERE id = %s', (code_usage,)).fetchall() == [('opaque-filenames', 'opaque-duration')]

    with psycopg.connect(os.environ['OPENMATES_DATA_PERSONAL_CHARGE_WRITE_DATABASE_URL']) as db:
        assert db.execute('SELECT has_table_privilege(current_user, %s, %s), has_column_privilege(current_user, %s, %s, %s)',
                          ('public.usage', 'INSERT', 'public.directus_users', 'encrypted_credit_balance', 'UPDATE')
                          ).fetchone() == (False, False)
    print('Personal charge parity passed (exactly-once debit, usage ciphertext, holds, stale balance and legacy replay)')


if __name__ == '__main__':
    main()
