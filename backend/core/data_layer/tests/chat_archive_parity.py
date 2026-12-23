"""Compare chat archive transactions between the Directus extension and the Rust data layer."""

import hashlib
import json
import os
from secrets import token_hex
from uuid import uuid4

import httpx
import psycopg

OLD = 1_000_000
NOW = 1_800_000_000


def main() -> None:
    owner, team, stranger = (token_hex(32) for _ in range(3))
    with (
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], trust_env=False, timeout=30,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], trust_env=False, timeout=30,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_CHAT_ARCHIVE_TOKEN']}"}) as native,
    ):
        db.execute("SET session_replication_role = 'replica'")
        db.execute("INSERT INTO teams (id, hashed_team_id, status) VALUES (%s, %s, 'active')", (uuid4(), team))
        db.execute("INSERT INTO team_memberships (id, hashed_team_id, hashed_user_id, status, role) "
                   "VALUES (%s, %s, %s, 'active', 'member')", (uuid4(), team, owner))

        def directus(operation: str, data: dict) -> httpx.Response:
            return legacy.post('/chat-archive-transaction', json={'operation': operation, 'data': data})

        def rust(operation: str, data: dict) -> httpx.Response:
            return native.post(f'/internal/v1/chat-archive/{operation}', json=data)

        def same(operation: str, data: dict, status: int | None = None) -> dict:
            before, after = directus(operation, data), rust(operation, data)
            assert before.status_code == after.status_code, (operation, before.text, after.text)
            assert before.json() == after.json(), (operation, before.json(), after.json())
            assert status is None or after.status_code == status, (operation, after.text)
            return after.json()

        def seed() -> tuple:
            chat = uuid4()
            db.execute('INSERT INTO chats (id, hashed_user_id, last_edited_overall_timestamp, updated_at) '
                       'VALUES (%s, %s, %s, %s)', (chat, owner, OLD, OLD))
            for index in range(3):
                db.execute("INSERT INTO messages (id, chat_id, hashed_user_id, client_message_id, role, created_at, "
                           "encrypted_content) VALUES (%s, %s, %s, %s, 'user', %s, 'fixture-ciphertext')",
                           (uuid4(), str(chat), owner, f'archive-fixture-{index}', OLD + index))
            return chat

        legacy_chat, native_chat = seed(), seed()

        # Request validation and refusals are identical, byte for byte.
        same('resolve_chat_hashes', {'hashes': ['a' * 63]}, 400)
        same('resolve_chat_hashes', {'hashes': ['a' * 64] * 2}, 400)
        same('progress_candidates', {'after_id': 'nope', 'reads_enabled': True, 'prune_enabled': True}, 400)
        same('progress_candidates', {'reads_enabled': 'yes', 'prune_enabled': True}, 400)
        same('progress_candidates', {'reads_enabled': True, 'prune_enabled': True, 'now': NOW}, 200)
        same('checkpoint_candidates', {'limit': 5}, 200)
        same('policy_candidates', {'limit': 1000, 'now': NOW}, 200)
        same('window_locators', {'chat_id': str(uuid4()), 'direction': 'before'}, 404)
        for chat in (legacy_chat, native_chat):
            assert directus('window_locators', {'chat_id': str(chat), 'direction': 'sideways'}).status_code == 400
        assert rust('window_locators', {'chat_id': str(native_chat), 'direction': 'sideways'}).status_code == 400
        for chat, call in ((legacy_chat, directus), (native_chat, rust)):
            assert call('window_locators', {'chat_id': str(chat), 'direction': 'before'}).json() == {
                'data': {'locators': [], 'pages': [], 'has_more': False}}
            assert call('lookup_message', {'chat_id': str(chat), 'message_id': 'archive-fixture-1'}).json() == {
                'data': {'page': None}}
        same('lookup_mutation_page', {'chat_id': str(uuid4()), 'message_id': 'x', 'expected_owner_hash': owner}, 404)
        same('lookup_mutation_page', {'message_id': 'x'}, 400)
        same('restore_and_retire_page', {'chat_id': str(uuid4())}, 400)
        # An unknown operation is outside the contract: Directus fails the identity check of its
        # segment preamble first, Rust names the unsupported operation; both refuse with 400.
        assert directus('no_such_operation', {}).status_code == rust('no_such_operation', {}).status_code == 400

        # Warm policy claim and ciphertext page source are the same for twin chats.
        claims = []
        for chat, call in ((legacy_chat, directus), (native_chat, rust)):
            response = call('claim_segment', {'chat_id': str(chat), 'now': NOW})
            assert response.status_code == 200, response.text
            segment = response.json()['data']['segment']
            assert segment['state'] == 'copying' and segment['version'] == 1 and segment['lease_until'] == NOW + 300
            claims.append(segment)
        keys = ('state', 'version', 'page_count', 'start_timestamp', 'end_timestamp', 'end_message_id',
                'source_message_ids', 'lease_until', 'created_at', 'start_message_id')
        assert [claims[0][key] for key in keys] == [claims[1][key] for key in keys]
        pages = []
        for chat, call, segment in ((legacy_chat, directus, claims[0]), (native_chat, rust, claims[1])):
            response = call('source_page', {'segment_id': segment['id'], 'expected_version': 1, 'now': NOW})
            assert response.status_code == 200, response.text
            pages.append([row['client_message_id'] for row in response.json()['data']['messages']])
            stale = call('source_page', {'segment_id': segment['id'], 'expected_version': 2, 'now': NOW})
            assert stale.status_code == 409 and stale.json() == {'error': {'code': 'archive_generation_changed'}}
        assert pages[0] == pages[1] == [f'archive-fixture-{index}' for index in range(3)]

        # A prepared page keeps the column defaults (published, reader_verified, ... = false): the
        # archive lifecycle lists unverified pages with reader_verified _neq true, which skips NULL.
        flags = ('published', 'reader_verified', 'read_enabled', 'pruned')
        prepared = []
        for chat, call, segment in ((legacy_chat, directus, claims[0]), (native_chat, rust, claims[1])):
            rows = db.execute('SELECT id::text, client_message_id, created_at, encrypted_content FROM messages '
                              'WHERE chat_id = %s ORDER BY created_at, client_message_id COLLATE "C"',
                              (str(chat),)).fetchall()
            source = [{'id': r[0], 'client_message_id': r[1], 'created_at': r[2], 'encrypted_content': r[3]}
                      for r in rows]
            page_id = str(uuid4())
            page = {
                'id': page_id, 'page_number': 1, 'message_count': len(rows),
                'message_ids': [r[1] for r in rows], 'message_positions': [[r[2], r[1]] for r in rows],
                'first_timestamp': rows[0][2], 'first_message_id': rows[0][1],
                'last_timestamp': rows[-1][2], 'last_message_id': rows[-1][1],
                'size_bytes': 100, 'raw_size_bytes': 100, 'checksum': 'a' * 64,
                'source_checksum': hashlib.sha256(json.dumps(
                    source, sort_keys=True, separators=(',', ':')).encode()).hexdigest(),
                'source_fields': ['id', 'client_message_id', 'created_at', 'encrypted_content'],
                'object_key': f"message-pages/{segment['chat_hash']}/{segment['id']}/{page_id}/page",
                'verified_regions': [], 'large_objects': [],
            }
            response = call('prepare_page', {'segment_id': segment['id'], 'expected_version': 1,
                                             'now': NOW, 'page': page})
            assert response.status_code == 200, response.text
            saved = response.json()['data']['page']
            stored = db.execute('SELECT published, reader_verified, read_enabled, pruned '
                                'FROM chat_message_archive_pages WHERE id = %s', (page_id,)).fetchone()
            prepared.append(({key: saved[key] for key in flags}, stored))
        assert prepared[0] == prepared[1] == (dict.fromkeys(flags, False), (False, False, False, False))

        # Team transfer: refusals match; success leaves the same ownership and archive version.
        transfer = {'expected_hashed_user_id': owner, 'hashed_team_id': team, 'updated_at': NOW, 'now': NOW}
        bad_owner = {**transfer, 'expected_hashed_user_id': stranger}
        no_member = {**transfer, 'expected_hashed_user_id': owner, 'hashed_team_id': token_hex(32)}
        for chat in (legacy_chat, native_chat):
            for payload in (bad_owner, no_member, {**transfer, 'hashed_team_id': 'short'}):
                body = {**payload, 'chat_id': str(chat)}
                assert directus('transfer_chat_to_team', body).status_code in (400, 409)
        for payload in (bad_owner, no_member, {**transfer, 'hashed_team_id': 'short'}):
            old = directus('transfer_chat_to_team', {**payload, 'chat_id': str(legacy_chat)})
            new = rust('transfer_chat_to_team', {**payload, 'chat_id': str(native_chat)})
            assert (old.status_code, old.json()) == (new.status_code, new.json())
        for chat, call in ((legacy_chat, directus), (native_chat, rust)):
            # An unfinished copy lease blocks the transfer until the lease expires, in both backends.
            blocked = call('transfer_chat_to_team', {**transfer, 'chat_id': str(chat)})
            assert blocked.status_code == 409 and blocked.json() == {'error': {'code': 'archive_copy_in_progress'}}
            db.execute("UPDATE chat_message_archive_segments SET lease_until = %s WHERE chat_id = %s", (OLD, str(chat)))
            moved = call('transfer_chat_to_team', {**transfer, 'chat_id': str(chat)})
            assert moved.status_code == 200, moved.text
        states = [db.execute('SELECT hashed_user_id, hashed_team_id, archive_version FROM chats WHERE id = %s',
                             (chat,)).fetchone() for chat in (legacy_chat, native_chat)]
        assert states[0] == states[1] == (None, team, 2)
        owners = [db.execute('SELECT hashed_user_id, hashed_team_id FROM chat_message_archive_segments WHERE chat_id = %s',
                             (str(chat),)).fetchall() for chat in (legacy_chat, native_chat)]
        assert owners[0] == owners[1] == [(None, team)]


if __name__ == '__main__':
    main()
