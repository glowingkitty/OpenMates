"""Compare inference hold release across Personal, Team and Direct chat scopes."""

import os
from concurrent.futures import ThreadPoolExecutor
from secrets import token_hex
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Json


def main() -> None:
    owner, viewer, outsider, team = (token_hex(32) for _ in range(4))
    native_path = '/internal/v1/inference-outbox-release'
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_INFERENCE_OUTBOX_RELEASE_TOKEN']}"}) as native,
    ):
        db.execute("SET session_replication_role = 'replica'")
        db.execute("INSERT INTO teams (id, hashed_team_id, status) VALUES (%s, %s, 'active')", (uuid4(), team))
        for actor, role in [(owner, 'member'), (viewer, 'viewer'), (outsider, 'member')]:
            db.execute("INSERT INTO team_memberships (id, hashed_team_id, hashed_user_id, status, role) "
                       "VALUES (%s, %s, %s, 'active', %s)", (uuid4(), team, actor, role))
        for visibility in ('personal', 'team', 'direct'):
            chat, preflight, task, outbox, turn, billing, message = (uuid4() for _ in range(7))
            actor = viewer if visibility == 'direct' else owner
            scopes = (owner, None, None) if visibility == 'personal' else (None, team, visibility)
            direct = visibility == 'direct'
            participants = Json([owner, viewer]) if direct else None
            envelopes = Json({owner: {'key_id': 'fixture-v1', 'encrypted_chat_key': 'OMDM1.' + 'a' * 16},
                              viewer: {'key_id': 'fixture-v2', 'pq_key_id': viewer,
                                       'encrypted_chat_key_v2': 'OMDM2.' + 'b' * 16}}) if direct else None
            db.execute('INSERT INTO chats (id, hashed_user_id, hashed_team_id, chat_visibility, participant_user_hashes, '
                       'participant_key_envelopes, messages_v) VALUES (%s, %s, %s, %s, %s, %s, 2)',
                       (chat, *scopes, participants, envelopes))
            db.execute('INSERT INTO chat_turn_preflights (id, chat_id, turn_id, hashed_user_id, user_message_id, '
                       "inference_task_id, outbox_id, state, prepared_at) VALUES (%s, %s, %s, %s, %s, %s, %s, 'ENQUEUED', now())",
                       (preflight, chat, turn, actor, str(message), task, outbox))
            db.execute('INSERT INTO chat_inference_outbox (id, event_key, preflight_id, hashed_user_id, chat_id, '
                       "turn_id, inference_task_id, billing_identity, state, attempts, created_at) "
                       "VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 'HELD', 0, now())",
                       (outbox, str(outbox), preflight, actor, chat, turn, task, billing))
            db.execute("INSERT INTO messages (id, chat_id, hashed_user_id, client_message_id, role, queue_pending_revision, created_at) "
                       "VALUES (%s, %s, %s, %s, 'user', 2, 1)", (message, chat, actor, str(message)))
            body = {'protocol_version': 1, 'preflight_id': str(preflight), 'inference_task_id': str(task),
                    'outbox_id': str(outbox), 'hashed_user_id': actor}

            def directus(request: dict) -> httpx.Response:
                return legacy.post('/chat-recovery-transaction', json={'operation': 'release_inference_outbox', 'data': request})

            def rust(request: dict) -> httpx.Response:
                return native.post(native_path, json=request)

            def equal(request: dict, status: int, expected: dict) -> None:
                before, after = directus(request), rust(request)
                assert before.status_code == after.status_code == status
                assert before.json() == after.json() == expected

            equal({**body, 'hashed_user_id': outsider}, 200, {'data': {'status': 'forbidden'}})
            equal(body, 200, {'data': {'status': 'conflict'}})
            db.execute('UPDATE messages SET queue_pending_revision = NULL WHERE id = %s', (message,))
            if direct:
                db.execute('UPDATE chat_turn_preflights SET hashed_user_id = %s WHERE id = %s', (outsider, preflight))
                equal({**body, 'hashed_user_id': outsider}, 404, {'error': {'code': 'chat_not_found'}})
                db.execute('UPDATE chat_turn_preflights SET hashed_user_id = %s WHERE id = %s', (actor, preflight))
            if visibility == 'team':
                db.execute('UPDATE chat_turn_preflights SET hashed_user_id = %s WHERE id = %s', (viewer, preflight))
                equal({**body, 'hashed_user_id': viewer}, 404, {'error': {'code': 'chat_not_found'}})
                db.execute('UPDATE chat_turn_preflights SET hashed_user_id = %s WHERE id = %s', (actor, preflight))
            db.execute('UPDATE chat_turn_preflights SET deletion_invalidated_at = now() WHERE id = %s', (preflight,))
            equal(body, 200, {'data': {'status': 'forbidden'}})
            db.execute('UPDATE chat_turn_preflights SET deletion_invalidated_at = NULL WHERE id = %s', (preflight,))
            with ThreadPoolExecutor(max_workers=2) as pool:
                pending = [pool.submit(call, body) for call in (directus, rust)]
            results = [job.result() for job in pending]
            assert [result.status_code for result in results] == [200, 200]
            assert sorted(result.json()['data']['status'] for result in results) == ['already_released', 'released']
            assert db.execute('SELECT state, attempts FROM chat_inference_outbox WHERE id = %s', (outbox,)).fetchone() == ('PENDING', 0)
            equal(body, 200, {'data': {'status': 'already_released'}})

    with psycopg.connect(os.environ['OPENMATES_DATA_INFERENCE_OUTBOX_RELEASE_DATABASE_URL']) as db:
        assert db.execute("SELECT has_table_privilege('public.chat_inference_outbox', 'SELECT,UPDATE')").fetchone() == (False,)
    print('Inference outbox release parity passed (scope, deletion, queue fences and concurrent replay)')


if __name__ == '__main__':
    main()
