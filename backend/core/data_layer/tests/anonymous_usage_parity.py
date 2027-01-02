"""Replay one anonymous usage scenario against the Directus extension and the Rust route.

Each backend starts from empty usage tables. Responses and the resulting rows
(without generated ids and timestamps) must match, including refusal cases.
"""

import os

import httpx
import psycopg

PROTOCOL = {'protocol_version': 1}
IDENTITY = {'local_id_hash': 'fixture-local-hash', 'ip_hash': 'fixture-ip-hash'}
BUDGET = {**PROTOCOL, 'enabled': True, 'monthly_budget_credits': 1000, 'daily_hard_cap_percent': 5,
          'weekly_cap_percent': 25, 'per_identity_daily_cap_credits': 40, 'updated_by_admin_user_id': 'fixture-admin'}


def scrub(value):
    """Drop ids and timestamps, which differ per run by design."""
    if isinstance(value, dict):
        return {key: scrub(item) for key, item in value.items() if key not in {'id', 'updated_at', 'created_at', 'expires_at'}}
    if isinstance(value, list):
        return [scrub(item) for item in value]
    return value


def snapshot(db) -> dict:
    def rows(sql: str) -> list:
        cursor = db.execute(sql)
        names = [column.name for column in cursor.description]
        return [scrub(dict(zip(names, row))) for row in cursor.fetchall()]
    return {
        'budget': rows('SELECT * FROM anonymous_free_usage_budget'),
        'identities': rows('SELECT * FROM anonymous_free_usage_identity_daily ORDER BY identity_hash'),
        'reservations': rows('SELECT * FROM anonymous_free_usage_reservations ORDER BY request_id'),
    }


def scenario(call, db) -> list:
    out = []

    def step(operation: str, data: dict | None = None) -> None:
        response = call(operation, {**PROTOCOL, **(data or {})})
        out.append((operation, response.status_code, scrub(response.json())))

    step('get_status')
    step('open_request', {'request_id': 'req-a', **IDENTITY})
    step('save_budget', {**BUDGET, 'monthly_budget_credits': 60001})
    step('save_budget', {**BUDGET, 'per_identity_daily_cap_credits': 0})
    step('save_budget', {**BUDGET, 'updated_by_admin_user_id': ''})
    step('save_budget', {**BUDGET, 'enabled': 'yes'})
    step('save_budget', BUDGET)
    step('get_status')
    out.append(('bad-version', *(lambda r: (r.status_code, r.json()))(call('get_status', {'protocol_version': 2}))))
    out.append(('extra-field', *(lambda r: (r.status_code, r.json()))(call('get_status', {**PROTOCOL, 'extra': 1}))))
    out.append(('unknown', *(lambda r: (r.status_code, r.json()))(call('nope', PROTOCOL))))
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-0', 'charge_id': 'c0', 'quoted_credits': 5})
    step('open_request', {'request_id': 'req-a', **IDENTITY})
    step('open_request', {'request_id': 'req-a', **IDENTITY})
    step('open_request', {'request_id': '', **IDENTITY})
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-1', 'charge_id': 'c1', 'quoted_credits': 30})
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-1', 'charge_id': 'c1', 'quoted_credits': 30})
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-1', 'charge_id': 'c1', 'quoted_credits': 31})
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-big', 'charge_id': 'c9', 'quoted_credits': 20})
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-zero', 'charge_id': 'c9', 'quoted_credits': 0})
    step('reserve_operation', {'parent_request_id': 'req-missing', 'operation_id': 'op-x', 'charge_id': 'c9', 'quoted_credits': 1})
    step('get_request_budget', {'parent_request_id': 'req-a'})
    step('get_request_budget', {'parent_request_id': 'req-missing'})
    step('checkpoint_operation', {'operation_id': 'op-1', 'checkpoint_credits': 31})
    step('checkpoint_operation', {'operation_id': 'op-1', 'checkpoint_credits': 10})
    step('checkpoint_operation', {'operation_id': 'op-1', 'checkpoint_credits': 10})
    step('checkpoint_operation', {'operation_id': 'op-1', 'checkpoint_credits': 9})
    step('checkpoint_operation', {'operation_id': 'missing', 'checkpoint_credits': 1})
    step('get_request_budget', {'parent_request_id': 'req-a'})
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-2', 'charge_id': 'c1', 'quoted_credits': 10})
    step('finalize_charge', {'charge_id': 'c1', 'actual_credits': 41})
    step('finalize_charge', {'charge_id': 'c1', 'actual_credits': 21})
    step('finalize_charge', {'charge_id': 'c1', 'actual_credits': 15})
    step('finalize_charge', {'charge_id': 'c1', 'actual_credits': 15})
    step('finalize_charge', {'charge_id': 'c1', 'actual_credits': 16})
    step('finalize_charge', {'charge_id': 'unknown', 'actual_credits': 1})
    step('release_operation', {'operation_id': 'op-1', 'reason': 'done'})
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-3', 'charge_id': 'c3', 'quoted_credits': 8})
    step('close_request', {'request_id': 'req-a'})
    step('release_operation', {'operation_id': 'op-3', 'reason': 'cancelled'})
    step('release_operation', {'operation_id': 'missing', 'reason': 'cancelled'})
    step('close_request', {'request_id': 'req-a'})
    step('close_request', {'request_id': 'req-a'})
    step('reserve_operation', {'parent_request_id': 'req-a', 'operation_id': 'op-4', 'charge_id': 'c4', 'quoted_credits': 1})
    step('open_request', {'request_id': 'req-b', **IDENTITY})
    step('reserve_operation', {'parent_request_id': 'req-b', 'operation_id': 'op-5', 'charge_id': 'c5', 'quoted_credits': 12})
    step('get_status')
    db.execute("UPDATE anonymous_free_usage_reservations SET expires_at = now() - interval '1 minute'")
    step('get_status')
    step('open_request', {'request_id': 'req-b', **IDENTITY})
    step('health_check')
    return out


def main() -> None:
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_ANONYMOUS_USAGE_TOKEN']}"}) as native,
    ):
        def clear() -> None:
            for table in ('anonymous_free_usage_reservations', 'anonymous_free_usage_identity_daily',
                          'anonymous_free_usage_budget'):
                db.execute(f'DELETE FROM {table}')

        def directus(operation: str, data: dict) -> httpx.Response:
            return legacy.post('/anonymous-usage-transaction', json={'operation': operation, 'data': data})

        def rust(operation: str, data: dict) -> httpx.Response:
            return native.post(f'/internal/v1/anonymous-usage/{operation}', json=data)

        clear()
        expected = scenario(directus, db)
        expected_rows = snapshot(db)
        clear()
        actual = scenario(rust, db)
        actual_rows = snapshot(db)
        clear()
        assert len(expected) == len(actual)
        for before, after in zip(expected, actual):
            assert before == after, (before, after)
        assert expected_rows == actual_rows, (expected_rows, actual_rows)
        assert native.post('/internal/v1/anonymous-usage/get_status', json=PROTOCOL,
                           headers={'Authorization': 'Bearer ' + '0' * 64}).status_code == 401


if __name__ == '__main__':
    main()
