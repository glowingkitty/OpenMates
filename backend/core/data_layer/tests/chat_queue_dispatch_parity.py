"""Compare durable queue transitions and encrypted routing fences across backends."""

import hashlib
import json
import os
from secrets import token_hex
from uuid import uuid4

import httpx
import psycopg
from psycopg.types.json import Json

PENDING = 'mark_queued_message_pending'
PAUSED = 'mark_queued_message_paused'
STARTED = 'mark_queued_message_started'
RESTORE = 'restore_queued_message_pending'


def main() -> None:
    owner, viewer, outsider, team = (token_hex(32) for _ in range(4))
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_CHAT_QUEUE_DISPATCH_TOKEN']}"}) as native,
    ):
        db.execute("SET session_replication_role = 'replica'")
        db.execute("INSERT INTO teams (id, hashed_team_id, status) VALUES (%s, %s, 'active')", (uuid4(), team))
        for actor, role in [(owner, 'member'), (viewer, 'viewer'), (outsider, 'member')]:
            db.execute("INSERT INTO team_memberships (id, hashed_team_id, hashed_user_id, status, role) "
                       "VALUES (%s, %s, %s, 'active', %s)", (uuid4(), team, actor, role))
        db.execute("INSERT INTO chat_recovery_protocol_state (id, protocol_epoch, sends_paused, "
                   "legacy_in_flight, active_legacy_tasks) VALUES ('chat-recovery', 1, false, 0, '[]') "
                   "ON CONFLICT (id) DO UPDATE SET protocol_epoch = 1, sends_paused = false")

        def directus(operation: str, payload: dict) -> httpx.Response:
            return legacy.post('/chat-recovery-transaction', json={'operation': operation, 'data': payload})

        def rust(operation: str, payload: dict) -> httpx.Response:
            return native.post(f'/internal/v1/chat-queue-dispatch/{operation}', json=payload)

        def equal(operation: str, payload: dict, status: int, expected: dict) -> None:
            before, after = directus(operation, payload), rust(operation, payload)
            assert (before.status_code, after.status_code) == (status, status), operation
            assert before.json() == after.json() == expected, operation

        def mutation(call, operation: str, payload: dict, expected: dict) -> None:
            response = call(operation, payload)
            assert response.status_code == 200 and response.json() == {'data': expected}, operation

        for visibility in ('personal', 'team', 'direct'):
            chat, message = uuid4(), uuid4()
            actor = viewer if visibility == 'direct' else owner
            scope = (owner, None, None) if visibility == 'personal' else (None, team, visibility)
            participants = Json([owner, viewer]) if visibility == 'direct' else None
            envelopes = Json({owner: {'key_id': 'fixture-v1', 'encrypted_chat_key': 'OMDM1.' + 'a' * 16},
                              viewer: {'key_id': 'fixture-v2', 'pq_key_id': viewer,
                                       'encrypted_chat_key_v2': 'OMDM2.' + 'b' * 16}}) if participants else None
            db.execute('INSERT INTO chats (id, hashed_user_id, hashed_team_id, chat_visibility, participant_user_hashes, '
                       'participant_key_envelopes, messages_v) VALUES (%s, %s, %s, %s, %s, %s, 2)',
                       (chat, *scope, participants, envelopes))
            db.execute("INSERT INTO messages (id, chat_id, hashed_user_id, client_message_id, role, created_at) "
                       "VALUES (%s, %s, %s, %s, 'user', 1)", (message, chat, actor, str(message)))
            body = {'protocol_version': 1, 'chat_id': str(chat), 'message_id': str(message),
                    'hashed_user_id': actor, 'hashed_team_id': scope[1], 'queue_revision': 1}
            pending = {**body, 'queue_mode': 'steer'}
            start = {**body, 'mode': 'follow_up', 'task_id': 'fixture-dispatch'}
            paused = {**body, 'queue_mode': 'follow_up', 'reason': 'dispatch_failed'}
            receipt = {'queue_revision': 1}
            equal(PENDING, {**pending, 'recovery_task_id': str(uuid4())}, 400,
                  {'error': {'code': 'invalid_recovery_binding'}})
            equal(PENDING, {**pending, 'queue_revision': 2}, 200, {'data': {**receipt, 'status': 'conflict'}})
            equal(PENDING, {**pending, 'hashed_user_id': outsider}, 404 if visibility == 'direct' else 200,
                  {'error': {'code': 'chat_not_found'}} if visibility == 'direct' else {'data': {'status': 'forbidden'}})
            mutation(rust, PENDING, pending, {**receipt, 'status': 'queued', 'messages_v': 3})
            equal(PENDING, pending, 200, {'data': {**receipt, 'status': 'already_queued', 'messages_v': 3}})
            db.execute('UPDATE messages SET queue_pending_revision = 2 WHERE id = %s', (message,))
            equal(STARTED, start, 200, {'data': {**receipt, 'status': 'conflict'}})
            db.execute('UPDATE messages SET queue_pending_revision = NULL WHERE id = %s', (message,))
            mutation(directus, STARTED, start, {**receipt, 'status': 'started', 'messages_v': 4})
            equal(STARTED, start, 200, {'data': {**receipt, 'status': 'already_started', 'messages_v': 4}})
            mutation(rust, RESTORE, start, {**receipt, 'status': 'restored', 'messages_v': 5})
            equal(RESTORE, start, 200, {'data': {**receipt, 'status': 'conflict'}})
            mutation(rust, PAUSED, paused, {**receipt, 'status': 'paused', 'messages_v': 6,
                                           'queue_mode': 'follow_up', 'reason': 'dispatch_failed'})
            equal(PAUSED, paused, 200, {'data': {**receipt, 'status': 'already_paused', 'messages_v': 6,
                                                'queue_mode': 'follow_up', 'reason': 'dispatch_failed'}})

        for call, rollback in ((directus, rust), (rust, directus)):
            chat, active, follower = uuid4(), uuid4(), uuid4()
            db.execute('INSERT INTO chats (id, hashed_user_id, messages_v) VALUES (%s,%s,3)', (chat, owner))
            commitment = 'f' * 64
            snapshot = dict.fromkeys(('encrypted_category', 'encrypted_model_name', 'encrypted_pii_mappings',
                                      'encrypted_sender_name', 'encrypted_thinking_content',
                                      'encrypted_thinking_signature', 'thinking_token_count', 'updated_at',
                                      'user_message_id'))
            snapshot.update(chat_id=str(chat), client_message_id=str(active), created_at=1,
                            encrypted_content='fixture-ciphertext', has_thinking=False, hashed_user_id=owner, role='user')
            routing_digest = hashlib.sha256(json.dumps(snapshot, sort_keys=True, separators=(',', ':')).encode()).hexdigest()

            def seed(message, state, ciphertext, digest):
                preflight, task, outbox, turn = (uuid4() for _ in range(4))
                db.execute("INSERT INTO messages (id, chat_id, hashed_user_id, client_message_id, role, created_at, "
                           "encrypted_content) VALUES (%s,%s,%s,%s,'user',1,%s)",
                           (message, chat, owner, str(message), ciphertext))
                db.execute('INSERT INTO chat_turn_preflights (id, chat_id, turn_id, hashed_user_id, user_message_id, '
                           'inference_task_id, outbox_id, state, prepared_at, expires_at, inference_commitment, '
                           "routing_message_digest, expected_messages_v, committed_messages_v) "
                           "VALUES (%s,%s,%s,%s,%s,%s,%s,'ENQUEUED',now(),now()+interval '1 hour',%s,%s,2,3)",
                           (preflight, chat, turn, owner, str(message), task, outbox, commitment, digest))
                db.execute('INSERT INTO chat_inference_outbox (id, event_key, preflight_id, hashed_user_id, chat_id, '
                           'turn_id, inference_task_id, billing_identity, state, attempts, created_at) '
                           'VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,0,now())',
                           (outbox, str(outbox), preflight, owner, chat, turn, task, uuid4(), state))
                return preflight, task, outbox

            active_preflight, active_task, _ = seed(active, 'DISPATCHED', snapshot['encrypted_content'], routing_digest)
            preflight, task, outbox = seed(follower, 'PENDING', 'fixture-follower-ciphertext', None)
            db.execute('INSERT INTO chat_routing_proofs (chat_id, hashed_user_id, preflight_id, inference_task_id, '
                       'messages_v, message_digest) VALUES (%s,%s,%s,%s,3,%s)',
                       (chat, owner, active_preflight, active_task, routing_digest))
            binding = {'protocol_version': 1, 'chat_id': str(chat), 'message_id': str(follower),
                       'hashed_user_id': owner, 'queue_revision': 1, 'recovery_preflight_id': str(preflight),
                       'recovery_task_id': str(task)}
            mutation(call, PENDING, {**binding, 'queue_mode': 'follow_up'},
                     {'queue_revision': 1, 'status': 'queued', 'messages_v': 4})
            assert db.execute('SELECT messages_v FROM chat_routing_proofs WHERE chat_id = %s', (chat,)).fetchone() == (4,)
            start = {**binding, 'mode': 'follow_up', 'task_id': str(task), 'expected_inference_commitment': commitment}
            equal(STARTED, {**start, 'expected_inference_commitment': 'e' * 64}, 200,
                  {'data': {'queue_revision': 1, 'status': 'conflict'}})
            mutation(rollback, STARTED, start, {'queue_revision': 1, 'status': 'started', 'messages_v': 5})
            equal(PENDING, {**binding, 'queue_mode': 'follow_up'}, 200,
                  {'data': {'queue_revision': 1, 'status': 'already_started'}})
            mutation(call, RESTORE, start, {'queue_revision': 1, 'status': 'restored', 'messages_v': 6})
            assert db.execute('SELECT state FROM chat_inference_outbox WHERE id = %s', (outbox,)).fetchone() == ('HELD',)
            assert db.execute('SELECT encrypted_content FROM messages WHERE id = %s', (follower,)).fetchone() == (
                'fixture-follower-ciphertext',)
    with psycopg.connect(os.environ['OPENMATES_DATA_CHAT_QUEUE_DISPATCH_DATABASE_URL']) as db:
        assert db.execute("SELECT has_table_privilege('public.messages', 'SELECT,UPDATE')").fetchone() == (False,)
    print('Queue dispatch parity passed')


if __name__ == '__main__':
    main()
