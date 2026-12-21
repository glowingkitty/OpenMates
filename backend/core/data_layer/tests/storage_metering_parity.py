"""Compare storage aggregates, owner scope and fail-closed billing with Directus."""

import hashlib
import os
import secrets
from uuid import uuid4

import httpx
import psycopg


def sha(value: str) -> str:
    return hashlib.sha256(value.encode()).hexdigest()


def main() -> None:
    native_path = '/internal/v1/storage-usage-metering'
    with (
        httpx.Client(base_url=os.environ['OM_PARITY_DIRECTUS_URL'], timeout=20, trust_env=False,
                     headers={'X-Internal-Service-Token': os.environ['INTERNAL_API_SHARED_TOKEN']}) as legacy,
        httpx.Client(base_url=os.environ['OPENMATES_DATA_URL'], timeout=20, trust_env=False,
                     headers={'Authorization': f"Bearer {os.environ['OPENMATES_DATA_STORAGE_METERING_TOKEN']}"}) as native,
        psycopg.connect(os.environ['OM_PARITY_DATABASE_URL'], autocommit=True) as db,
    ):
        auth = legacy.post('/auth/login', json={'email': os.environ['DATABASE_ADMIN_EMAIL'],
                                                'password': os.environ['DATABASE_ADMIN_PASSWORD']})
        assert auth.status_code == 200
        admin = auth.json()['data']['access_token']
        account = legacy.post('/users', headers={'Authorization': f'Bearer {admin}'}, json={
            'email': f'fixture-{uuid4().hex}@example.org', 'password': secrets.token_urlsafe(24), 'status': 'active',
        })
        assert account.status_code == 200
        owner = account.json()['data']['id']
        team = sha('fixture workspace')
        chat = str(uuid4())
        segment = uuid4()
        upload = uuid4()

        db.execute(
            'INSERT INTO upload_files (id, embed_id, user_id, file_size_bytes, content_type, files_metadata) '
            "VALUES (%s, %s, %s, 24, 'image/png', '{\"original\":{\"s3_key\":\"synthetic-upload\"}}')",
            (upload, str(uuid4()), owner),
        )
        db.execute("INSERT INTO chats (id, hashed_user_id, hashed_team_id, storage_state) VALUES (%s, %s, %s, 'hot')",
                   (chat, sha(owner), team))
        db.execute(
            'INSERT INTO chat_message_archive_segments (id, chat_id, chat_hash, hashed_user_id, hashed_team_id, '
            'checkpoint_id, start_timestamp, end_timestamp, end_message_id, state, lease_until, created_at) '
            "VALUES (%s, %s, %s, %s, %s, 'fixture', 1, 2, 'two', 'reader_active', 3, 1)",
            (segment, chat, sha(chat), sha(owner), team),
        )
        db.execute(
            'INSERT INTO chat_message_archive_pages (id, segment_id, chat_id, hashed_user_id, hashed_team_id, '
            'page_number, first_timestamp, first_message_id, last_timestamp, last_message_id, message_count, '
            'message_ids, source_fields, object_key, checksum, source_checksum, size_bytes, raw_size_bytes, '
            'verified_regions, large_objects, published, read_enabled, created_at) '
            "VALUES (%s, %s, %s, %s, %s, 1, 1, 'one', 2, 'two', 2, '[]', '{}', 'synthetic-page', "
            "%s, %s, 144, 200, '[]', '[]', true, true, 1)",
            (uuid4(), segment, chat, sha(owner), team, sha('page'), sha('source')),
        )

        def compare(body: dict, status: int) -> list:
            left = legacy.post('/storage-usage-metering', json=body)
            right = native.post(native_path, json=body)
            assert left.status_code == right.status_code == status, (body['operation'], left.status_code, right.status_code)
            reference, result = left.json(), right.json()
            if status != 200:
                assert result == reference
                return []
            for response in (reference, result):
                for row in response['data']:
                    if isinstance(row, dict) and 'measurement_at' in row:
                        assert row.pop('measurement_at') > 0
            assert result == reference
            return result['data']

        assert native.post(native_path, headers={'Authorization': 'Bearer unrelated'}, json={}).status_code == 401
        assert compare({'operation': 'quote'}, 200) == []
        assert compare({'operation': 'quote', 'user_ids': [owner, owner]}, 400) == []
        assert compare({'operation': 'quote', 'team_hashes': ['invalid']}, 400) == []
        assert compare({'operation': 'quote', 'user_ids': [str(uuid4())]}, 409) == []
        assert compare({'operation': 'quote', 'team_hashes': [team], 'legacy_only': True}, 400) == []
        rows = compare({'operation': 'quote', 'user_ids': [owner], 'team_hashes': [team]}, 200)
        assert [row['total_bytes'] for row in rows] == [24, 144]
        assert compare({'operation': 'quote', 'user_ids': [owner], 'legacy_only': True}, 200)[0]['total_bytes'] == 24
        assert compare({'operation': 'upload_breakdown', 'user_id': owner}, 200) == [
            {'category': 'images', 'file_count': 1, 'bytes_used': 24},
        ]
        assert owner in compare({'operation': 'list_personal_owners'}, 200)
        assert owner not in compare({'operation': 'list_personal_owners', 'after_user_id': owner}, 200)
        db.execute('UPDATE chat_message_archive_pages SET hashed_team_id = %s WHERE segment_id = %s', (sha('other'), segment))
        compare({'operation': 'quote', 'team_hashes': [team]}, 409)
        db.execute('UPDATE upload_files SET file_size_bytes = -1 WHERE id = %s', (upload,))
        compare({'operation': 'quote', 'user_ids': [owner], 'legacy_only': True}, 409)
        compare({'operation': 'upload_breakdown', 'user_id': owner}, 409)

    with psycopg.connect(os.environ['OPENMATES_DATA_STORAGE_METERING_DATABASE_URL']) as db:
        assert db.execute('SELECT has_table_privilege(current_user, %s, %s), '
                          'has_table_privilege(current_user, %s, %s)',
                          ('public.upload_files', 'SELECT', 'public.chat_message_archive_pages', 'SELECT')
                          ).fetchone() == (False, False)
    print('Storage quote parity passed (aggregates, owner isolation, unavailable metadata and credentials)')


if __name__ == '__main__':
    main()
