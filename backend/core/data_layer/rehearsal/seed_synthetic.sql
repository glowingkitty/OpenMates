-- Synthetic production-like seed for the Directus to Rust data-layer rehearsal.
-- Run inside the cms-database container: psql -v scale=N -f - < seed_synthetic.sql
-- Scale is a percentage of production's row counts, blob sizes and ages as read
-- (read-only, counts and sizes only) on 23 Dec 2026: about 3.1 GB, 1.18 M
-- Directus revisions, 1.58 M activity rows, history since June 2025.
-- Values are generated, never copied. Only
-- columns that exist in the installed (previous) release are inserted; the
-- column lists follow schema/postgres-schema.sql. Prints one JSON document
-- with per-table counts and the database size on stdout.
\set ON_ERROR_STOP on
\if :{?scale}
\else
\set scale 100
\endif
SET client_min_messages = warning;
SET synchronous_commit = off;
\o /dev/null
SELECT set_config('rehearsal.scale', :'scale', false);
\o

-- Insert n generated rows (column g = 1..n) keeping only columns that exist in
-- this release and failing when a NOT NULL column without default is missing.
CREATE FUNCTION pg_temp.seed(tbl text, n bigint, cols jsonb) RETURNS bigint LANGUAGE plpgsql AS $f$
DECLARE names text; exprs text; got bigint; missing text;
BEGIN
  SELECT string_agg(format('%I', c.column_name), ',' ORDER BY c.ordinal_position),
         string_agg(cols ->> c.column_name, ',' ORDER BY c.ordinal_position)
    INTO names, exprs
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = tbl AND cols ? c.column_name;
  IF names IS NULL THEN RAISE EXCEPTION 'table % missing or no seed columns', tbl; END IF;
  SELECT string_agg(c.column_name, ',') INTO missing
    FROM information_schema.columns c
   WHERE c.table_schema = 'public' AND c.table_name = tbl AND c.is_nullable = 'NO'
     AND c.column_default IS NULL AND c.is_identity = 'NO' AND NOT cols ? c.column_name;
  IF missing IS NOT NULL THEN RAISE EXCEPTION 'table % needs NOT NULL columns: %', tbl, missing; END IF;
  EXECUTE format('INSERT INTO public.%I (%s) SELECT %s FROM generate_series(1, %s) AS g', tbl, names, exprs, n);
  GET DIAGNOSTICS got = ROW_COUNT;
  RETURN got;
END $f$;

-- Base64 text that looks like an encrypted blob: k * 16 pseudo-random bytes.
CREATE FUNCTION pg_temp.blob(seed bigint, k int) RETURNS text LANGUAGE sql AS $f$
  SELECT encode(decode(string_agg(md5(seed::text || ':' || i::text), ''), 'hex'), 'base64')
    FROM generate_series(1, k) AS i
$f$;

-- Epoch seconds spread from 2025-06-20 (production's oldest history) to about now.
CREATE FUNCTION pg_temp.ts(g bigint) RETURNS integer LANGUAGE sql AS $f$
  SELECT (1750377600 + (g * 7919) % 47670000)::integer
$f$;

CREATE TEMP TABLE seeded(tbl text, rows bigint);
CREATE FUNCTION pg_temp.scale() RETURNS bigint LANGUAGE sql AS $f$
  SELECT current_setting('rehearsal.scale')::bigint
$f$;
-- Rows for a table that production holds `base` rows of, at the chosen scale.
CREATE FUNCTION pg_temp.n(base bigint) RETURNS bigint LANGUAGE sql AS $f$
  SELECT ceil(base * pg_temp.scale() / 100.0)::bigint
$f$;

\o /dev/null
-- Users: directus_users carries the app user fields. Some are suspended or incomplete.
INSERT INTO seeded SELECT 'directus_users', pg_temp.seed('directus_users', pg_temp.n(700), jsonb_build_object(
  'id', 'md5(''user'' || g::text)::uuid',
  'email', '''rehearsal-user-'' || g || ''@rehearsal.example.org''',
  'status', 'CASE WHEN g % 50 = 0 THEN ''suspended'' WHEN g % 33 = 0 THEN ''archived'' ELSE ''active'' END',
  'hashed_email', 'md5(''email'' || g::text)',
  'hashed_username', 'CASE WHEN g % 11 = 0 THEN NULL ELSE md5(''name'' || g::text) END',
  'encrypted_username', 'pg_temp.blob(g, 3)',
  'encrypted_email_address', 'pg_temp.blob(g + 1, 3)',
  'encrypted_settings', 'CASE WHEN g % 5 = 0 THEN NULL ELSE pg_temp.blob(g + 2, 24) END',
  'encrypted_credit_balance', 'pg_temp.blob(g + 3, 2)',
  'is_test_account', 'true',
  'language', 'CASE g % 4 WHEN 0 THEN ''de'' WHEN 1 THEN ''ja'' ELSE ''en'' END',
  'timezone', 'CASE WHEN g % 9 = 0 THEN NULL ELSE ''Europe/Berlin'' END',
  'first_name', '''Zoë-日本-'' || g',
  'last_access', '''2025-06-20''::timestamptz + (g % 550) * interval ''1 day''',
  'last_online_timestamp', 'pg_temp.ts(g)::text',
  'storage_used_bytes', '(g * 1024)::text',
  'signup_completed', 'g % 13 <> 0'));

-- Chats, including old and unicode-titled ones; some go cold further down.
INSERT INTO seeded SELECT 'chats', pg_temp.seed('chats', pg_temp.n(2500), jsonb_build_object(
  'id', 'md5(''chat'' || g::text)::uuid',
  'hashed_user_id', 'md5(''user'' || (1 + g % (pg_temp.n(700)))::text)',
  'encrypted_title', 'CASE WHEN g % 17 = 0 THEN NULL ELSE pg_temp.blob(g, 4) END',
  'encrypted_chat_key', 'md5(''key'' || g::text)',
  'encrypted_chat_summary', 'CASE WHEN g % 3 = 0 THEN pg_temp.blob(g + 5, 12) END',
  'messages_v', 'g % 40',
  'title_v', '1',
  'metadata_v', '0',
  'unread_count', 'g % 5',
  'created_at', 'pg_temp.ts(g)',
  'updated_at', 'pg_temp.ts(g) + 3600',
  'last_edited_overall_timestamp', 'pg_temp.ts(g) + 3600',
  'last_message_timestamp', 'pg_temp.ts(g) + 1800',
  'pinned', 'g % 29 = 0',
  'is_shared', 'g % 31 = 0',
  'storage_state', '''hot''',
  'encrypted_slug', 'CASE WHEN g % 7 = 0 THEN ''chät-日本語-'' || g END'));

-- Messages with large encrypted-looking blobs (about 10 KB each, as production's).
INSERT INTO seeded SELECT 'messages', pg_temp.seed('messages', pg_temp.n(3000), jsonb_build_object(
  'id', 'md5(''message'' || g::text)::uuid',
  'client_message_id', 'md5(''client'' || g::text)',
  'chat_id', 'md5(''chat'' || (1 + g % (pg_temp.n(2500)))::text)::uuid::text',
  'hashed_user_id', 'md5(''user'' || (1 + g % (pg_temp.n(700)))::text)',
  'role', 'CASE WHEN g % 2 = 0 THEN ''user'' ELSE ''assistant'' END',
  'encrypted_content', 'CASE WHEN g % 53 = 0 THEN NULL ELSE pg_temp.blob(g, 480) END',
  'encrypted_thinking_content', 'CASE WHEN g % 6 = 0 THEN pg_temp.blob(g + 9, 32) END',
  'has_thinking', 'g % 6 = 0',
  'created_at', 'pg_temp.ts(g)',
  'updated_at', 'pg_temp.ts(g)'));

INSERT INTO seeded SELECT 'embeds', pg_temp.seed('embeds', pg_temp.n(11000), jsonb_build_object(
  'id', 'md5(''embed'' || g::text)::uuid',
  'embed_id', 'md5(''embedid'' || g::text)',
  -- As in production: the sha256 hex of embed_id, which the key parent guard matches.
  'hashed_embed_id', 'encode(digest(md5(''embedid'' || g::text), ''sha256''), ''hex'')',
  'hashed_chat_id', 'md5(''hchat'' || (1 + g % (pg_temp.n(2500)))::text)',
  'hashed_user_id', 'md5(''user'' || (1 + g % (pg_temp.n(700)))::text)',
  'encrypted_type', 'pg_temp.blob(g, 2)',
  'status', 'CASE WHEN g % 10 = 0 THEN ''error'' ELSE ''finished'' END',
  'encrypted_content', 'pg_temp.blob(g, 1000)',
  'encrypted_text_preview', 'CASE WHEN g % 4 = 0 THEN NULL ELSE pg_temp.blob(g + 1, 8) END',
  'version_number', '1',
  'created_at', 'pg_temp.ts(g)',
  'updated_at', 'pg_temp.ts(g)'));

INSERT INTO seeded SELECT 'embed_keys', pg_temp.seed('embed_keys', pg_temp.n(19500), jsonb_build_object(
  'id', 'md5(''embedkey'' || g::text)::uuid',
  -- Each key wraps a seeded embed (the parent guard refuses orphans); several
  -- keys share one embed, with that embed's chat and owner.
  'hashed_embed_id', 'encode(digest(md5(''embedid'' || (1 + (g - 1) % pg_temp.n(11000))::text), ''sha256''), ''hex'')',
  'key_type', 'CASE WHEN g % 3 = 0 THEN ''master'' ELSE ''chat'' END',
  'hashed_chat_id', 'CASE WHEN g % 3 = 0 THEN NULL ELSE md5(''hchat'' || (1 + (1 + (g - 1) % pg_temp.n(11000)) % (pg_temp.n(2500)))::text) END',
  'encrypted_embed_key', 'md5(''ek'' || g::text)',
  'hashed_user_id', 'md5(''user'' || (1 + (1 + (g - 1) % pg_temp.n(11000)) % (pg_temp.n(700)))::text)',
  'created_at', 'pg_temp.ts(g)'));

INSERT INTO seeded SELECT 'usage', pg_temp.seed('usage', pg_temp.n(18000), jsonb_build_object(
  'id', 'md5(''usage'' || g::text)::uuid',
  'user_id_hash', 'md5(''user'' || (1 + g % (pg_temp.n(700)))::text)',
  'app_id', 'CASE WHEN g % 3 = 0 THEN ''web'' ELSE ''ai'' END',
  'skill_id', 'CASE WHEN g % 3 = 0 THEN NULL ELSE ''ask'' END',
  'type', '''chat''',
  'chat_id', 'md5(''chat'' || (1 + g % (pg_temp.n(2500)))::text)::uuid::text',
  'encrypted_model_used', 'md5(''model'' || g::text)',
  'encrypted_credits_costs_total', 'md5(''cost'' || g::text)',
  'encrypted_llm_usage_breakdown', 'CASE WHEN g % 2 = 0 THEN pg_temp.blob(g, 12) END',
  'created_at', 'pg_temp.ts(g)',
  'updated_at', 'pg_temp.ts(g)'));

INSERT INTO seeded SELECT 'chat_sync_changes', pg_temp.seed('chat_sync_changes', pg_temp.n(6700), jsonb_build_object(
  'scope', '''scope-'' || (g % 50)',
  'revision', 'g',
  'chat_id', 'md5(''chat'' || (1 + g % (pg_temp.n(2500)))::text)::uuid::text',
  'hashed_chat_id', 'md5(''hchat'' || (1 + g % (pg_temp.n(2500)))::text)',
  'kinds', '(1 + g % 7)::smallint',
  'created_at', '''2025-06-20''::timestamptz + (g % 550) * interval ''1 day'' + (g % 86400) * interval ''1 second'''));

-- Every 23rd chat goes cold only now, after its content exists: as in production,
-- the storage guard triggers refuse new messages, embeds and keys in a cold chat.
UPDATE chats SET storage_state = 'cold'
WHERE id IN (SELECT md5('chat' || g::text)::uuid FROM generate_series(23, pg_temp.n(2500), 23) g);

-- Directus history. Ids start at 1e9 so later rows from the running CMS never collide.
INSERT INTO seeded SELECT 'directus_activity', pg_temp.seed('directus_activity', pg_temp.n(1580000), jsonb_build_object(
  'id', '1000000000 + g',
  'action', 'CASE g % 4 WHEN 0 THEN ''create'' WHEN 1 THEN ''update'' WHEN 2 THEN ''login'' ELSE ''delete'' END',
  'user', 'CASE WHEN g % 5 = 0 THEN NULL ELSE md5(''user'' || (1 + g % (pg_temp.n(700)))::text)::uuid END',
  'timestamp', '''2025-06-20''::timestamptz + (g % 550) * interval ''1 day'' + (g % 86400) * interval ''1 second''',
  'ip', 'CASE WHEN g % 8 = 0 THEN NULL ELSE ''203.0.113.'' || (g % 250) END',
  'user_agent', '''rehearsal-agent/'' || (g % 20) || '' (Ünïcode)''',
  'collection', '''chats''',
  'item', 'md5(''chat'' || (1 + g % (pg_temp.n(2500)))::text)::uuid::text',
  'origin', '''https://rehearsal.example.org'''));
INSERT INTO seeded SELECT 'directus_revisions', pg_temp.seed('directus_revisions', pg_temp.n(1180000), jsonb_build_object(
  'id', '1000000000 + g',
  'activity', '1000000000 + g',
  'collection', '''chats''',
  'item', 'md5(''chat'' || (1 + g % (pg_temp.n(2500)))::text)::uuid::text',
  'data', 'json_build_object(''id'', g, ''payload'', pg_temp.blob(g, 72))',
  'delta', 'CASE WHEN g % 3 = 0 THEN NULL ELSE json_build_object(''title'', pg_temp.blob(g + 4, 4)) END'));
\o

ANALYZE;
SELECT json_build_object(
  'scale', current_setting('rehearsal.scale')::bigint,
  'tables', (SELECT json_object_agg(tbl, rows) FROM seeded),
  'database_bytes', pg_database_size(current_database()))::text;
