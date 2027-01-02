SET LOCAL search_path TO pg_catalog;

-- Port of the chat-archive-transaction Directus extension (operations.js, mutations.js,
-- warm-policy.js, locator-window.js). Every operation runs in one transaction under the
-- same row locks, checks, error codes and response JSON as the extension. Messages stay
-- client-encrypted: ciphertext columns are only length-checked and hashed, never decoded.
-- Errors raise SQLSTATE OM400/OM404/OM409 with the extension's error code as message.

DO $chat_archive$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_archive'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat archive role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_archive') IS NULL THEN
        CREATE ROLE om_data_chat_archive NOLOGIN NOINHERIT;
    END IF;
END;
$chat_archive$;

-- ---------------------------------------------------------------- helpers

CREATE FUNCTION public.openmates_archive_require(ok boolean, code text, status integer DEFAULT 409)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF ok IS NOT TRUE THEN
        RAISE EXCEPTION USING MESSAGE = code,
            ERRCODE = CASE status WHEN 400 THEN 'OM400' WHEN 404 THEN 'OM404' ELSE 'OM409' END;
    END IF;
END;
$f$;

CREATE FUNCTION public.openmates_archive_int(v jsonb) RETURNS bigint
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE n numeric;
BEGIN
    IF v IS NOT NULL AND jsonb_typeof(v) = 'number' THEN
        n := (v #>> '{}')::numeric;
        IF n = trunc(n) AND n >= 0 AND n <= 9007199254740991 THEN
            RETURN n::bigint;
        END IF;
    END IF;
    PERFORM public.openmates_archive_require(false, 'invalid_integer', 400);
    RETURN NULL;
END;
$f$;

CREATE FUNCTION public.openmates_archive_text(v jsonb) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    PERFORM public.openmates_archive_require(
        v IS NOT NULL AND jsonb_typeof(v) = 'string' AND char_length(v #>> '{}') BETWEEN 1 AND 256,
        'invalid_identity', 400);
    RETURN v #>> '{}';
END;
$f$;

-- JavaScript truthiness of a JSON value (null, false, 0 and "" are falsy).
CREATE FUNCTION public.openmates_archive_truthy(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT v IS NOT NULL AND v NOT IN ('null'::jsonb, 'false'::jsonb, '0'::jsonb, '""'::jsonb); $f$;

-- Canonical JSON used by the archive checksums (sorted keys, no whitespace).
CREATE FUNCTION public.openmates_archive_stable(v jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT CASE jsonb_typeof(v)
        WHEN 'array' THEN '[' || coalesce((SELECT string_agg(public.openmates_archive_stable(e.value), ',' ORDER BY e.ord)
            FROM jsonb_array_elements(v) WITH ORDINALITY AS e(value, ord)), '') || ']'
        WHEN 'object' THEN '{' || coalesce((SELECT string_agg(to_jsonb(k.key)::text || ':'
            || public.openmates_archive_stable(v -> k.key), ',' ORDER BY k.key COLLATE "C")
            FROM jsonb_object_keys(v) AS k(key)), '') || '}'
        ELSE v::text END;
$f$;

CREATE FUNCTION public.openmates_archive_checksum(v jsonb) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT encode(public.digest(public.openmates_archive_stable(v), 'sha256'), 'hex'); $f$;

CREATE FUNCTION public.openmates_archive_cmp(a_ts numeric, a_id text, b_ts numeric, b_id text) RETURNS integer
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT CASE WHEN a_ts < b_ts THEN -1 WHEN a_ts > b_ts THEN 1
        WHEN a_id COLLATE "C" < b_id COLLATE "C" THEN -1 WHEN a_id COLLATE "C" > b_id COLLATE "C" THEN 1 ELSE 0 END;
$f$;

CREATE FUNCTION public.openmates_archive_owner(team text, usr text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT CASE WHEN coalesce(team, '') <> '' THEN 'team:' || team
    WHEN coalesce(usr, '') <> '' THEN 'user:' || usr END; $f$;

-- Mutation operations compare the bare hash (team first, then user).
CREATE FUNCTION public.openmates_archive_bare_owner(team text, usr text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT coalesce(nullif(team, ''), nullif(usr, '')); $f$;

CREATE FUNCTION public.openmates_archive_team_ready(c public.chats, env jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT coalesce(c.hashed_team_id, '') = '' OR coalesce((env ->> 'team_ready')::boolean, false); $f$;

CREATE FUNCTION public.openmates_archive_lock_chat(chat_id_text text) RETURNS public.chats
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE c public.chats%ROWTYPE;
BEGIN
    SELECT * INTO c FROM public.chats WHERE id = public.openmates_archive_text(to_jsonb(chat_id_text))::uuid FOR UPDATE;
    PERFORM public.openmates_archive_require(FOUND AND c.storage_state IS DISTINCT FROM 'deleting', 'chat_unavailable', 404);
    PERFORM public.openmates_archive_require(
        coalesce(c.hashed_user_id, '') <> '' OR coalesce(c.hashed_team_id, '') <> '', 'archive_owner_missing');
    RETURN c;
END;
$f$;

-- Messages of one segment prefix (start exclusive, end inclusive, bytewise id order).
CREATE FUNCTION public.openmates_archive_prefix(p_chat text, p_end_ts bigint, p_end_id text,
                                                p_start_ts bigint, p_start_id text)
RETURNS SETOF public.messages LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT m.* FROM public.messages m
    WHERE m.chat_id = p_chat
      AND (m.created_at < p_end_ts OR (m.created_at = p_end_ts AND m.client_message_id COLLATE "C" <= p_end_id COLLATE "C"))
      AND (coalesce(p_start_id, '') = '' OR m.created_at > p_start_ts
           OR (m.created_at = p_start_ts AND m.client_message_id COLLATE "C" > p_start_id COLLATE "C"));
$f$;

-- sourceMatches: lock and re-read the page's source rows, returning their projection.
CREATE FUNCTION public.openmates_archive_source_matches(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    rows_json jsonb;
    n integer;
BEGIN
    PERFORM public.openmates_archive_require(
        jsonb_typeof(p -> 'source_fields') = 'array' AND (p -> 'source_fields') ? 'encrypted_content'
        AND (p -> 'source_fields') ? 'id', 'invalid_source_projection', 400);
    PERFORM 1 FROM public.messages m
    WHERE m.chat_id = p ->> 'chat_id' AND m.client_message_id IN (SELECT jsonb_array_elements_text(p -> 'message_ids'))
    ORDER BY m.created_at, m.client_message_id COLLATE "C" FOR UPDATE;
    SELECT coalesce(jsonb_agg(s.o ORDER BY s.created_at, s.cid COLLATE "C"), '[]'::jsonb) INTO rows_json
    FROM (SELECT m.created_at, m.client_message_id AS cid,
                 (SELECT jsonb_object_agg(f.field, to_jsonb(m) -> f.field)
                  FROM jsonb_array_elements_text(p -> 'source_fields') AS f(field)) AS o
          FROM public.messages m
          WHERE m.chat_id = p ->> 'chat_id'
            AND m.client_message_id IN (SELECT jsonb_array_elements_text(p -> 'message_ids'))) s;
    n := jsonb_array_length(rows_json);
    PERFORM public.openmates_archive_require(n = (p ->> 'message_count')::integer
        AND public.openmates_archive_checksum(rows_json) = p ->> 'source_checksum', 'archive_source_changed');
    PERFORM public.openmates_archive_require(NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(rows_json) r
        WHERE NOT (jsonb_typeof(r.value -> 'encrypted_content') = 'string'
                   AND (r.value ->> 'encrypted_content') <> ''
                   AND left(r.value ->> 'encrypted_content', 6) <> 'vault:')), 'archive_source_not_canonical');
    PERFORM public.openmates_archive_require(
        public.openmates_archive_stable((SELECT jsonb_agg(r.value -> 'client_message_id' ORDER BY r.ord)
            FROM jsonb_array_elements(rows_json) WITH ORDINALITY r(value, ord))) = public.openmates_archive_stable(p -> 'message_ids')
        AND (rows_json -> 0 -> 'created_at') = (p -> 'first_timestamp')
        AND (rows_json -> 0 -> 'client_message_id') = (p -> 'first_message_id')
        AND (rows_json -> (n - 1) -> 'created_at') = (p -> 'last_timestamp')
        AND (rows_json -> (n - 1) -> 'client_message_id') = (p -> 'last_message_id')
        AND public.openmates_archive_cmp((p ->> 'first_timestamp')::numeric, p ->> 'first_message_id',
                                         (p ->> 'last_timestamp')::numeric, p ->> 'last_message_id') <= 0,
        'archive_page_order_invalid');
    PERFORM public.openmates_archive_require(
        public.openmates_archive_stable((SELECT jsonb_agg(jsonb_build_array(r.value -> 'created_at', r.value -> 'client_message_id') ORDER BY r.ord)
            FROM jsonb_array_elements(rows_json) WITH ORDINALITY r(value, ord))) = public.openmates_archive_stable(p -> 'message_positions'),
        'archive_page_positions_changed');
    RETURN rows_json;
END;
$f$;

-- ---------------------------------------------------------------- transfer

CREATE FUNCTION public.openmates_archive_transfer(data jsonb, now_ts bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    c public.chats%ROWTYPE;
    personal text;
    team text;
    version bigint;
    updated public.chats%ROWTYPE;
BEGIN
    c := public.openmates_archive_lock_chat(data ->> 'chat_id');
    personal := public.openmates_archive_text(data -> 'expected_hashed_user_id');
    team := public.openmates_archive_text(data -> 'hashed_team_id');
    PERFORM public.openmates_archive_require(personal ~ '^[0-9a-f]{64}$' AND team ~ '^[0-9a-f]{64}$', 'invalid_archive_owner', 400);
    PERFORM public.openmates_archive_require(c.hashed_user_id = personal AND coalesce(c.hashed_team_id, '') = '', 'archive_authority_changed');
    PERFORM public.openmates_archive_require(
        EXISTS (SELECT 1 FROM public.team_memberships tm WHERE tm.hashed_user_id = personal AND tm.hashed_team_id = team
                AND tm.status = 'active' AND tm.role IN ('owner', 'admin', 'member') FOR SHARE)
        AND EXISTS (SELECT 1 FROM public.teams t WHERE t.hashed_team_id = team AND t.status = 'active' FOR SHARE),
        'team_write_permission_changed');
    PERFORM public.openmates_archive_require(c.storage_state IS NULL OR c.storage_state NOT IN ('archiving', 'promoting'),
        'chat_storage_transition_active');
    PERFORM public.openmates_archive_require(NOT (
        EXISTS (SELECT 1 FROM public.chat_turn_preflights f WHERE f.chat_id = c.id AND f.state IN ('PREPARED', 'ENQUEUED', 'RUNNING'))
        OR EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs j WHERE j.chat_id = c.id AND j.state IN ('AVAILABLE', 'LEASED'))
        OR EXISTS (SELECT 1 FROM public.chat_recovery_outputs o WHERE (o.root_chat_id = c.id OR o.target_chat_id = c.id)
                   AND o.state IN ('PREPARING', 'PENDING') AND o.deleted_at IS NULL)), 'chat_recovery_or_write_pending');
    PERFORM 1 FROM public.chat_message_archive_segments s WHERE s.chat_id = c.id::text FOR UPDATE;
    PERFORM 1 FROM public.chat_message_archive_pages p WHERE p.chat_id = c.id::text FOR UPDATE;
    PERFORM public.openmates_archive_require(
        NOT EXISTS (SELECT 1 FROM public.chat_message_archive_segments s WHERE s.chat_id = c.id::text
                    AND (s.hashed_user_id IS DISTINCT FROM personal OR coalesce(s.hashed_team_id, '') <> ''))
        AND NOT EXISTS (SELECT 1 FROM public.chat_message_archive_pages p WHERE p.chat_id = c.id::text
                    AND (p.hashed_user_id IS DISTINCT FROM personal OR coalesce(p.hashed_team_id, '') <> '')),
        'archive_authority_changed');
    PERFORM public.openmates_archive_require(
        NOT EXISTS (SELECT 1 FROM public.chat_message_archive_segments s WHERE s.chat_id = c.id::text
                    AND s.state = 'copying' AND s.lease_until + 90 > now_ts), 'archive_copy_in_progress');
    version := coalesce(c.archive_version, 1);
    PERFORM public.openmates_archive_require(version >= 0, 'invalid_archive_generation');
    IF data ? 'encrypted_slug' THEN
        PERFORM public.openmates_archive_require(jsonb_typeof(data -> 'encrypted_slug') = 'string'
            AND char_length(data ->> 'encrypted_slug') BETWEEN 1 AND 8192, 'invalid_encrypted_slug', 400);
    END IF;
    IF data ? 'slug_lookup_hash' THEN
        PERFORM public.openmates_archive_require(jsonb_typeof(data -> 'slug_lookup_hash') = 'string'
            AND (data ->> 'slug_lookup_hash') ~ '^[0-9a-f]{64}$', 'invalid_slug_lookup_hash', 400);
    END IF;
    UPDATE public.chats SET hashed_user_id = NULL, hashed_team_id = team,
        updated_at = public.openmates_archive_int(data -> 'updated_at'), archive_version = version + 1,
        encrypted_slug = CASE WHEN data ? 'encrypted_slug' THEN data ->> 'encrypted_slug' ELSE encrypted_slug END,
        slug_lookup_hash = CASE WHEN data ? 'slug_lookup_hash' THEN data ->> 'slug_lookup_hash' ELSE slug_lookup_hash END
    WHERE id = c.id RETURNING * INTO updated;
    UPDATE public.chat_message_archive_segments SET hashed_user_id = NULL, hashed_team_id = team WHERE chat_id = c.id::text;
    UPDATE public.chat_message_archive_pages SET hashed_user_id = NULL, hashed_team_id = team WHERE chat_id = c.id::text;
    RETURN jsonb_build_object('chat', to_jsonb(updated));
END;
$f$;

-- ---------------------------------------------------------------- candidate reads

CREATE FUNCTION public.openmates_archive_policy_candidates(data jsonb, env jsonb, now_ts bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    pol jsonb := env -> 'policy';
    after_id uuid := nullif(data ->> 'after_chat_id', '')::uuid;
    lim integer;
    r jsonb;
BEGIN
    IF pol IS NULL OR jsonb_typeof(pol) <> 'object' THEN
        RETURN jsonb_build_object('chat_ids', '[]'::jsonb, 'next_cursor', NULL, 'scanned_count', 0,
                                  'reason', 'invalid_warm_policy_configuration');
    END IF;
    lim := least(CASE WHEN public.openmates_archive_truthy(data -> 'limit')
                 THEN public.openmates_archive_int(data -> 'limit') ELSE 100 END, 1000);
    lim := CASE WHEN lim > 0 THEN least(lim, 1000) ELSE 1000 END;
    WITH page AS (
        SELECT c.id, c.hashed_user_id, c.hashed_team_id, c.parent_id, c.is_sub_chat,
            c.last_edited_overall_timestamp, c.updated_at, c.child_result_delivered_at,
            c.child_parent_consumed_at, c.child_canonical_acknowledged_at, c.encrypted_chat_key
        FROM public.chats c
        WHERE (after_id IS NULL OR c.id > after_id) AND (c.storage_state IS NULL OR c.storage_state = 'hot')
        ORDER BY c.id LIMIT lim
    ), eligible AS (
        SELECT p.id FROM page p
        JOIN LATERAL (
            SELECT COUNT(*)::bigint AS message_count,
                COALESCE(SUM(COALESCE(OCTET_LENGTH(m.encrypted_content), 0)
                    + COALESCE(OCTET_LENGTH(m.encrypted_thinking_content), 0)), 0)::bigint AS cipher_bytes
            FROM public.messages m WHERE m.chat_id = p.id::text
        ) stats ON true
        WHERE stats.message_count > 0
          AND (p.hashed_team_id IS NULL OR coalesce((env ->> 'team_ready')::boolean, false))
          AND NOT EXISTS (SELECT 1 FROM public.chat_turn_preflights f WHERE f.chat_id = p.id AND f.state IN ('PREPARED','ENQUEUED','RUNNING'))
          AND NOT EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs j WHERE j.chat_id = p.id AND j.state IN ('AVAILABLE','LEASED'))
          AND NOT EXISTS (SELECT 1 FROM public.chat_recovery_outputs o WHERE (o.target_chat_id = p.id OR o.root_chat_id = p.id) AND o.state IN ('PREPARING','PENDING') AND o.deleted_at IS NULL)
          AND (
            ((p.is_sub_chat = true OR p.parent_id IS NOT NULL)
              AND p.child_result_delivered_at IS NOT NULL AND p.child_parent_consumed_at IS NOT NULL
              AND p.child_canonical_acknowledged_at IS NOT NULL AND p.encrypted_chat_key IS NOT NULL)
            OR ((p.is_sub_chat IS NULL OR p.is_sub_chat = false) AND p.parent_id IS NULL
              AND (
                (COALESCE(p.last_edited_overall_timestamp, p.updated_at, 0) > 0
                  AND COALESCE(p.last_edited_overall_timestamp, p.updated_at, 0)
                      <= now_ts - (pol ->> 'inactive_days')::bigint * 86400)
                OR stats.message_count > (pol ->> 'messages')::bigint OR stats.cipher_bytes > (pol ->> 'bytes')::bigint
                OR (SELECT COUNT(*) FROM public.chats newer
                  WHERE ((p.hashed_team_id IS NOT NULL AND newer.hashed_team_id = p.hashed_team_id)
                    OR (p.hashed_team_id IS NULL AND newer.hashed_team_id IS NULL AND newer.hashed_user_id = p.hashed_user_id))
                    AND newer.parent_id IS NULL AND COALESCE(newer.is_sub_chat, false) = false
                    AND (newer.storage_state IS NULL OR newer.storage_state = 'hot')
                    AND (COALESCE(newer.last_edited_overall_timestamp, newer.updated_at, 0), newer.id)
                      > (COALESCE(p.last_edited_overall_timestamp, p.updated_at, 0), p.id)) >= (pol ->> 'recent_main')::bigint
              ))
          )
    )
    SELECT jsonb_build_object(
        'chat_ids', COALESCE((SELECT jsonb_agg(e.id ORDER BY e.id) FROM eligible e), '[]'::jsonb),
        'next_cursor', (SELECT pg.id FROM page pg ORDER BY pg.id DESC LIMIT 1),
        'scanned_count', (SELECT COUNT(*)::integer FROM page)) INTO r;
    RETURN r;
END;
$f$;

CREATE FUNCTION public.openmates_archive_read_ops(op text, data jsonb, now_ts bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    after_id text;
    lim integer;
    r jsonb;
    c public.chats%ROWTYPE;
BEGIN
    IF op = 'resolve_chat_hashes' THEN
        PERFORM public.openmates_archive_require(
            jsonb_typeof(data -> 'hashes') = 'array' AND jsonb_array_length(data -> 'hashes') BETWEEN 1 AND 20
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(data -> 'hashes') h
                WHERE jsonb_typeof(h.value) <> 'string' OR (h.value #>> '{}') !~ '^[0-9a-f]{64}$')
            AND (SELECT count(DISTINCT h.value) FROM jsonb_array_elements(data -> 'hashes') h) = jsonb_array_length(data -> 'hashes'),
            'invalid_chat_hash_batch', 400);
        SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'hashed_chat_id', x.h, 'hashed_user_id', x.hashed_user_id,
            'hashed_team_id', x.hashed_team_id, 'storage_state', x.ss)), '[]'::jsonb) INTO r
        FROM (SELECT ch.id, encode(public.digest(ch.id::text, 'sha256'), 'hex') AS h, ch.hashed_user_id,
                     ch.hashed_team_id, COALESCE(ch.storage_state, 'hot') AS ss
              FROM public.chats ch
              WHERE encode(public.digest(ch.id::text, 'sha256'), 'hex')
                    = ANY (ARRAY(SELECT jsonb_array_elements_text(data -> 'hashes')))) x;
        RETURN jsonb_build_object('chats', r);
    ELSIF op = 'progress_candidates' THEN
        PERFORM public.openmates_archive_require(
            data -> 'after_id' IS NULL OR data -> 'after_id' = 'null'::jsonb
            OR (jsonb_typeof(data -> 'after_id') = 'string'
                AND (data ->> 'after_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'),
            'invalid_archive_progress_cursor', 400);
        PERFORM public.openmates_archive_require(jsonb_typeof(data -> 'reads_enabled') = 'boolean'
            AND jsonb_typeof(data -> 'prune_enabled') = 'boolean', 'invalid_archive_progress_gates', 400);
        after_id := CASE WHEN public.openmates_archive_truthy(data -> 'after_id') THEN data ->> 'after_id' END;
        lim := least(CASE WHEN data -> 'limit' IS NULL OR data -> 'limit' = 'null'::jsonb THEN 25
                          ELSE public.openmates_archive_int(data -> 'limit') END, 25);
        SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id)), '[]'::jsonb) INTO r
        FROM (SELECT s.id FROM public.chat_message_archive_segments s
              WHERE ((s.state = 'copying' AND s.lease_until <= now_ts)
                     OR ((data ->> 'reads_enabled')::boolean AND s.state = 'verified')
                     OR ((data ->> 'prune_enabled')::boolean AND s.state = 'reader_active' AND s.source_copy_until <= now_ts))
                AND (after_id IS NULL OR s.id > after_id::uuid)
              ORDER BY s.id LIMIT lim) x;
        RETURN jsonb_build_object('segments', r);
    ELSIF op = 'checkpoint_candidates' THEN
        lim := least(CASE WHEN public.openmates_archive_truthy(data -> 'limit')
                     THEN public.openmates_archive_int(data -> 'limit') ELSE 100 END, 1000);
        after_id := CASE WHEN public.openmates_archive_truthy(data -> 'after_id')
                         THEN public.openmates_archive_text(data -> 'after_id') END;
        SELECT coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'chat_id', x.chat_id) ORDER BY x.id), '[]'::jsonb) INTO r
        FROM (SELECT cp.id, cp.chat_id FROM public.chat_compression_checkpoints cp
              WHERE cp.covered_message_ids IS NOT NULL AND cp.compressed_up_to_message_id IS NOT NULL
                AND cp.encrypted_summary IS NOT NULL
                AND NOT EXISTS (SELECT 1 FROM public.chat_message_archive_segments s
                                WHERE s.chat_id = cp.chat_id::text AND s.checkpoint_id = cp.id::text)
                AND (after_id IS NULL OR cp.id::text > after_id)
              ORDER BY cp.id LIMIT lim) x;
        RETURN jsonb_build_object('checkpoints', r,
            'next_cursor', CASE WHEN jsonb_array_length(r) > 0 THEN r -> (jsonb_array_length(r) - 1) -> 'id' END);
    ELSIF op = 'lookup_message' THEN
        c := public.openmates_archive_lock_chat(data ->> 'chat_id');
        SELECT to_jsonb(p) INTO r FROM public.chat_message_archive_pages p
        WHERE p.chat_id = data ->> 'chat_id' AND p.read_enabled
          AND p.message_ids::jsonb @> jsonb_build_array(public.openmates_archive_text(data -> 'message_id')) LIMIT 1;
        RETURN jsonb_build_object('page', r);
    END IF;
    RETURN public.openmates_archive_window_locators(data);
END;
$f$;

-- window_locators plus selectWindowLocators (bounded catalog scan in chunks of 32).
CREATE FUNCTION public.openmates_archive_window_locators(data jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    c public.chats%ROWTYPE;
    before boolean;
    lim integer;
    cur_ts numeric;
    cur_id text;
    cat_ts numeric; cat_id text; cat_page text;
    use_cat boolean := false;
    scanned integer := 0;
    chunk jsonb;
    chunk_len integer;
    pg jsonb;
    entries jsonb;
    entry jsonb;
    prev jsonb;
    selected jsonb := '[]'::jsonb;
    threshold jsonb;
    e_edge text;
    c_edge text;
    op text;
    sort text;
    sql text;
    locators jsonb;
BEGIN
    c := public.openmates_archive_lock_chat(data ->> 'chat_id');
    PERFORM public.openmates_archive_require(data ->> 'direction' IN ('before', 'after'), 'invalid_window_direction', 400);
    PERFORM public.openmates_archive_require(NOT EXISTS (SELECT 1 FROM public.chat_message_archive_pages p
        WHERE p.chat_id = data ->> 'chat_id' AND p.read_enabled AND p.message_positions IS NULL),
        'archive_page_position_index_required');
    before := data ->> 'direction' = 'before';
    lim := least(CASE WHEN public.openmates_archive_truthy(data -> 'limit')
                 THEN public.openmates_archive_int(data -> 'limit') ELSE 20 END, 20);
    IF data -> 'cursor_timestamp' IS NOT NULL AND data -> 'cursor_timestamp' <> 'null'::jsonb THEN
        cur_ts := public.openmates_archive_int(data -> 'cursor_timestamp');
        cur_id := public.openmates_archive_text(data -> 'cursor_message_id');
    END IF;
    PERFORM public.openmates_archive_require(lim >= 1, 'invalid_window_direction');
    e_edge := CASE WHEN before THEN 'first' ELSE 'last' END;
    c_edge := CASE WHEN before THEN 'last' ELSE 'first' END;
    op := CASE WHEN before THEN '<' ELSE '>' END;
    sort := CASE WHEN before THEN 'DESC' ELSE 'ASC' END;
    WHILE scanned < 256 LOOP
        sql := format('SELECT coalesce(jsonb_agg(to_jsonb(x)), ''[]''::jsonb) FROM (SELECT id, first_timestamp, first_message_id, '
            'last_timestamp, last_message_id, message_positions, message_count FROM public.chat_message_archive_pages '
            'WHERE chat_id = $1 AND read_enabled %s %s ORDER BY %I %s, %I %s, id %s LIMIT $7) x',
            CASE WHEN cur_id IS NOT NULL THEN format('AND (%I, %I) %s ($2, $3)', e_edge || '_timestamp', e_edge || '_message_id', op) ELSE '' END,
            CASE WHEN use_cat THEN format('AND (%I, %I, id) %s ($4, $5, $6::uuid)', c_edge || '_timestamp', c_edge || '_message_id', op) ELSE '' END,
            c_edge || '_timestamp', sort, c_edge || '_message_id', sort, sort);
        EXECUTE sql INTO chunk USING data ->> 'chat_id', cur_ts, cur_id, cat_ts, cat_id, cat_page, least(32, 256 - scanned);
        chunk_len := jsonb_array_length(chunk);
        EXIT WHEN chunk_len = 0;
        scanned := scanned + chunk_len;
        FOR pg IN SELECT value FROM jsonb_array_elements(chunk) LOOP
            entries := pg -> 'message_positions';
            PERFORM public.openmates_archive_require(jsonb_typeof(entries) = 'array' AND jsonb_array_length(entries) BETWEEN 1 AND 20
                AND jsonb_array_length(entries) = (pg ->> 'message_count')::integer, 'archive_page_position_index_invalid');
            PERFORM public.openmates_archive_require(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(entries) i
                WHERE jsonb_typeof(i.value) <> 'array' OR jsonb_array_length(i.value) <> 2
                   OR jsonb_typeof(i.value -> 0) <> 'number' OR (i.value ->> 0)::numeric <> trunc((i.value ->> 0)::numeric)
                   OR jsonb_typeof(i.value -> 1) <> 'string' OR (i.value ->> 1) = ''), 'archive_page_position_index_invalid');
            PERFORM public.openmates_archive_require(
                public.openmates_archive_cmp((entries -> 0 ->> 0)::numeric, entries -> 0 ->> 1,
                    (pg ->> 'first_timestamp')::numeric, pg ->> 'first_message_id') = 0
                AND public.openmates_archive_cmp((entries -> (jsonb_array_length(entries) - 1) ->> 0)::numeric,
                    entries -> (jsonb_array_length(entries) - 1) ->> 1,
                    (pg ->> 'last_timestamp')::numeric, pg ->> 'last_message_id') = 0, 'archive_page_position_index_invalid');
            prev := NULL;
            FOR entry IN SELECT value FROM jsonb_array_elements(entries) LOOP
                IF prev IS NOT NULL THEN
                    PERFORM public.openmates_archive_require(public.openmates_archive_cmp((prev ->> 0)::numeric, prev ->> 1,
                        (entry ->> 0)::numeric, entry ->> 1) < 0, 'archive_page_position_index_invalid');
                END IF;
                prev := entry;
                IF cur_id IS NULL OR (before AND public.openmates_archive_cmp((entry ->> 0)::numeric, entry ->> 1, cur_ts, cur_id) < 0)
                   OR (NOT before AND public.openmates_archive_cmp((entry ->> 0)::numeric, entry ->> 1, cur_ts, cur_id) > 0) THEN
                    selected := selected || jsonb_build_array(jsonb_build_object(
                        'page_id', pg -> 'id', 'created_at', (entry ->> 0)::numeric, 'message_id', entry -> 1));
                END IF;
            END LOOP;
        END LOOP;
        IF before THEN
            SELECT coalesce(jsonb_agg(s.value), '[]'::jsonb) INTO selected FROM (
                SELECT e.value FROM jsonb_array_elements(selected) e
                ORDER BY (e.value ->> 'created_at')::numeric DESC, (e.value ->> 'message_id') COLLATE "C" DESC,
                         (e.value ->> 'page_id') COLLATE "C" DESC LIMIT lim + 1) s;
        ELSE
            SELECT coalesce(jsonb_agg(s.value), '[]'::jsonb) INTO selected FROM (
                SELECT e.value FROM jsonb_array_elements(selected) e
                ORDER BY (e.value ->> 'created_at')::numeric, (e.value ->> 'message_id') COLLATE "C",
                         (e.value ->> 'page_id') COLLATE "C" LIMIT lim + 1) s;
        END IF;
        pg := chunk -> (chunk_len - 1);
        cat_ts := (pg ->> (c_edge || '_timestamp'))::numeric;
        cat_id := pg ->> (c_edge || '_message_id');
        cat_page := pg ->> 'id';
        use_cat := true;
        EXIT WHEN chunk_len < 32;
        IF jsonb_array_length(selected) >= lim + 1 THEN
            threshold := selected -> lim;
            EXIT WHEN public.openmates_archive_cmp(cat_ts, cat_id, (threshold ->> 'created_at')::numeric, threshold ->> 'message_id')
                      * CASE WHEN before THEN 1 ELSE -1 END < 0;
        END IF;
    END LOOP;
    IF scanned = 256 THEN
        IF jsonb_array_length(selected) < lim + 1 THEN
            PERFORM public.openmates_archive_require(false, 'archive_locator_metadata_budget_exceeded');
        END IF;
        threshold := selected -> lim;
        PERFORM public.openmates_archive_require(
            public.openmates_archive_cmp(cat_ts, cat_id, (threshold ->> 'created_at')::numeric, threshold ->> 'message_id')
            * CASE WHEN before THEN 1 ELSE -1 END < 0, 'archive_locator_metadata_budget_exceeded');
    END IF;
    SELECT coalesce(jsonb_agg(s.value), '[]'::jsonb) INTO locators FROM (
        SELECT e.value FROM jsonb_array_elements(selected) WITH ORDINALITY e(value, ord) ORDER BY e.ord LIMIT lim) s;
    PERFORM public.openmates_archive_require(
        (SELECT count(DISTINCT l.value -> 'message_id') FROM jsonb_array_elements(locators) l) = jsonb_array_length(locators),
        'archive_locator_duplicate_identity');
    RETURN jsonb_build_object('locators', locators,
        'pages', coalesce((SELECT jsonb_agg(to_jsonb(p)) FROM public.chat_message_archive_pages p
            WHERE p.id::text IN (SELECT l.value ->> 'page_id' FROM jsonb_array_elements(locators) l)), '[]'::jsonb),
        'has_more', jsonb_array_length(selected) > lim);
END;
$f$;

-- ---------------------------------------------------------------- warm policy + claim

CREATE FUNCTION public.openmates_archive_recent_main_rank(c public.chats) RETURNS bigint
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT count(*) FROM public.chats n
    WHERE (CASE WHEN c.hashed_team_id IS NOT NULL THEN n.hashed_team_id = c.hashed_team_id
                ELSE n.hashed_team_id IS NULL AND n.hashed_user_id = c.hashed_user_id END)
      AND n.parent_id IS NULL AND COALESCE(n.is_sub_chat, false) = false
      AND (n.storage_state IS NULL OR n.storage_state = 'hot')
      AND (COALESCE(n.last_edited_overall_timestamp, n.updated_at, 0), n.id)
          > (COALESCE(nullif(c.last_edited_overall_timestamp, 0), nullif(c.updated_at, 0), 0), c.id);
$f$;

CREATE FUNCTION public.openmates_archive_policy_boundary(c public.chats, data jsonb, env jsonb, now_ts bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    pol jsonb := env -> 'policy';
    cj jsonb := to_jsonb(c);
    child boolean;
    msg_count bigint;
    total_bytes bigint;
    reason text;
    activity bigint;
    n_len integer;
    n_ts bigint[]; n_id text[]; n_bytes bigint[]; n_ok boolean;
    kept integer := 0;
    kept_bytes bigint := 0;
    have_end boolean := false;
    end_ts bigint; end_id text;
    p_ts bigint[]; p_id text[]; p_bytes bigint[]; p_ok boolean;
    ids jsonb;
    generation bigint;
    digest_hex text;
    policy_id text;
    i integer;
BEGIN
    IF pol IS NULL OR jsonb_typeof(pol) <> 'object' THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'invalid_warm_policy_configuration');
    END IF;
    IF NOT (coalesce(c.hashed_team_id, '') <> '' OR coalesce(c.hashed_user_id, '') <> '')
       OR NOT (c.storage_state IS NULL OR c.storage_state = 'hot') THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'chat_unavailable');
    END IF;
    IF EXISTS (SELECT 1 FROM public.chat_turn_preflights f WHERE f.chat_id = c.id AND f.state IN ('PREPARED', 'ENQUEUED', 'RUNNING')) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'active_preflight');
    END IF;
    IF EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs j WHERE j.chat_id = c.id AND j.state IN ('AVAILABLE', 'LEASED')) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'pending_recovery');
    END IF;
    IF EXISTS (SELECT 1 FROM public.chat_recovery_outputs o WHERE (o.target_chat_id = c.id OR o.root_chat_id = c.id)
               AND o.state IN ('PREPARING', 'PENDING') AND o.deleted_at IS NULL) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'pending_recovery_output');
    END IF;
    child := coalesce(c.is_sub_chat, false) OR c.parent_id IS NOT NULL;
    IF child AND NOT (public.openmates_archive_truthy(cj -> 'child_result_delivered_at')
        AND public.openmates_archive_truthy(cj -> 'child_parent_consumed_at')
        AND public.openmates_archive_truthy(cj -> 'child_canonical_acknowledged_at')
        AND public.openmates_archive_truthy(cj -> 'encrypted_chat_key')) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'child_durability_or_synthesis_pending');
    END IF;
    SELECT count(*)::bigint, COALESCE(SUM(COALESCE(OCTET_LENGTH(m.encrypted_content), 0)
        + COALESCE(OCTET_LENGTH(m.encrypted_thinking_content), 0)), 0)::bigint INTO msg_count, total_bytes
    FROM public.messages m WHERE m.chat_id = c.id::text;
    IF msg_count < 1 THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'no_bounded_canonical_messages');
    END IF;
    IF child THEN
        reason := 'completed_child';
    ELSE
        activity := COALESCE(nullif(c.last_edited_overall_timestamp, 0), nullif(c.updated_at, 0), 0);
        IF activity > 0 AND activity <= now_ts - (pol ->> 'inactive_days')::bigint * 86400 THEN
            reason := 'inactive';
        ELSIF public.openmates_archive_recent_main_rank(c) >= (pol ->> 'recent_main')::bigint THEN
            reason := 'outside_recent_main';
        END IF;
    END IF;
    IF reason IS NULL THEN
        IF msg_count <= (pol ->> 'messages')::bigint AND total_bytes <= (pol ->> 'bytes')::bigint THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'within_warm_limits');
        END IF;
        SELECT count(*), array_agg(s.created_at ORDER BY s.ord), array_agg(s.cid ORDER BY s.ord),
               array_agg(s.bytes ORDER BY s.ord), coalesce(bool_and(s.ok), true)
        INTO n_len, n_ts, n_id, n_bytes, n_ok
        FROM (SELECT m.created_at::bigint AS created_at, m.client_message_id AS cid,
                     (COALESCE(OCTET_LENGTH(m.encrypted_content), 0) + COALESCE(OCTET_LENGTH(m.encrypted_thinking_content), 0))::bigint AS bytes,
                     (coalesce(m.client_message_id, '') <> '' AND m.created_at IS NOT NULL AND coalesce(m.encrypted_content, '') <> ''
                      AND left(m.encrypted_content, 6) <> 'vault:'
                      AND (COALESCE(OCTET_LENGTH(m.encrypted_content), 0) + COALESCE(OCTET_LENGTH(m.encrypted_thinking_content), 0)) > 0) AS ok,
                     row_number() OVER (ORDER BY m.created_at DESC, m.client_message_id COLLATE "C" DESC) AS ord
              FROM public.messages m WHERE m.chat_id = c.id::text
              ORDER BY m.created_at DESC, m.client_message_id COLLATE "C" DESC
              LIMIT least(101, (pol ->> 'messages')::integer + 1)) s;
        IF n_len < least(msg_count, (pol ->> 'messages')::bigint + 1) OR NOT n_ok THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'unsupported_or_incomplete_newest_window');
        END IF;
        WHILE kept < n_len AND kept < (pol ->> 'messages')::integer
              AND kept_bytes + n_bytes[kept + 1] <= (pol ->> 'bytes')::bigint LOOP
            kept_bytes := kept_bytes + n_bytes[kept + 1];
            kept := kept + 1;
        END LOOP;
        IF kept >= n_len THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'within_warm_limits');
        END IF;
        have_end := true;
        end_ts := n_ts[kept + 1];
        end_id := n_id[kept + 1];
        reason := CASE WHEN kept = (pol ->> 'messages')::integer THEN 'message_count_limit' ELSE 'ciphertext_byte_limit' END;
    END IF;
    SELECT count(*), array_agg(s.created_at ORDER BY s.ord), array_agg(s.cid ORDER BY s.ord),
           array_agg(s.bytes ORDER BY s.ord), coalesce(bool_and(s.ok), true)
    INTO n_len, p_ts, p_id, p_bytes, p_ok
    FROM (SELECT m.created_at::bigint AS created_at, m.client_message_id AS cid,
                 (COALESCE(OCTET_LENGTH(m.encrypted_content), 0) + COALESCE(OCTET_LENGTH(m.encrypted_thinking_content), 0))::bigint AS bytes,
                 (coalesce(m.client_message_id, '') <> '' AND m.created_at IS NOT NULL AND coalesce(m.encrypted_content, '') <> ''
                  AND left(m.encrypted_content, 6) <> 'vault:'
                  AND (COALESCE(OCTET_LENGTH(m.encrypted_content), 0) + COALESCE(OCTET_LENGTH(m.encrypted_thinking_content), 0)) > 0) AS ok,
                 row_number() OVER (ORDER BY m.created_at, m.client_message_id COLLATE "C") AS ord
          FROM public.messages m
          WHERE m.chat_id = c.id::text
            AND NOT EXISTS (SELECT 1 FROM public.chat_message_archive_pages p WHERE p.chat_id = m.chat_id
                            AND p.message_ids::jsonb @> jsonb_build_array(m.client_message_id))
            AND (NOT have_end OR (m.created_at, m.client_message_id COLLATE "C") <= (end_ts, end_id COLLATE "C"))
          ORDER BY m.created_at, m.client_message_id COLLATE "C"
          LIMIT 1000) s;
    IF n_len = 0 THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'no_new_prefix');
    END IF;
    IF NOT p_ok THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'unsupported_canonical_ciphertext');
    END IF;
    FOR i IN 2..n_len LOOP
        IF p_ts[i - 1] = p_ts[i] AND p_id[i - 1] = p_id[i] THEN
            RETURN jsonb_build_object('eligible', false, 'reason', 'duplicate_message_position');
        END IF;
    END LOOP;
    end_ts := p_ts[n_len];
    end_id := p_id[n_len];
    ids := to_jsonb(p_id);
    generation := coalesce(c.archive_mutation_v, 0);
    IF generation < 0 THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'invalid_archive_mutation_generation');
    END IF;
    digest_hex := encode(public.digest(public.openmates_archive_stable(ids), 'sha256'), 'hex');
    policy_id := encode(public.digest(c.id::text || ':' || reason || ':' || end_ts || ':' || end_id || ':' || generation
        || ':' || digest_hex, 'sha256'), 'hex');
    IF public.openmates_archive_truthy(data -> 'reason') AND data ->> 'reason' <> reason THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'warm_policy_reason_changed');
    END IF;
    IF public.openmates_archive_truthy(data -> 'policy_id') AND data ->> 'policy_id' <> policy_id THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'warm_policy_identity_changed');
    END IF;
    IF (data -> 'end_timestamp' IS NOT NULL AND data -> 'end_timestamp' <> 'null'::jsonb
        AND (data ->> 'end_timestamp')::numeric <> end_ts)
       OR (public.openmates_archive_truthy(data -> 'end_message_id') AND data ->> 'end_message_id' <> end_id) THEN
        RETURN jsonb_build_object('eligible', false, 'reason', 'warm_policy_boundary_changed');
    END IF;
    RETURN jsonb_build_object('eligible', true, 'reason', reason, 'policy_id', policy_id,
        'end_timestamp', end_ts, 'end_message_id', end_id, 'source_message_ids', ids, 'message_count', n_len,
        'encrypted_payload_bytes', (SELECT sum(b) FROM unnest(p_bytes) b),
        'recent_main_rank', CASE WHEN child THEN NULL ELSE public.openmates_archive_recent_main_rank(c) END);
END;
$f$;

CREATE FUNCTION public.openmates_archive_claim(data jsonb, env jsonb, now_ts bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    c public.chats%ROWTYPE;
    seg public.chat_message_archive_segments%ROWTYPE;
    prev public.chat_message_archive_segments%ROWTYPE;
    have_prev boolean;
    cp public.chat_compression_checkpoints%ROWTYPE;
    cpj jsonb;
    boundary jsonb;
    v_cp text;
    covered jsonb;
    end_ts bigint;
    end_id text;
    use_cp boolean := public.openmates_archive_truthy(data -> 'checkpoint_id');
    start_ts bigint;
    start_id text;
    ok_count bigint;
BEGIN
    c := public.openmates_archive_lock_chat(data ->> 'chat_id');
    PERFORM public.openmates_archive_require(public.openmates_archive_team_ready(c, env), 'team_storage_billing_not_ready');
    IF public.openmates_archive_truthy(data -> 'resume_segment_id') THEN
        SELECT * INTO seg FROM public.chat_message_archive_segments s
        WHERE s.id = public.openmates_archive_text(data -> 'resume_segment_id')::uuid AND s.chat_id = c.id::text FOR UPDATE;
        PERFORM public.openmates_archive_require(FOUND AND seg.state = 'copying' AND seg.lease_until <= now_ts, 'archive_copy_in_progress');
        PERFORM public.openmates_archive_require(
            public.openmates_archive_owner(seg.hashed_team_id, seg.hashed_user_id) = public.openmates_archive_owner(c.hashed_team_id, c.hashed_user_id),
            'archive_authority_changed');
        UPDATE public.chat_message_archive_segments SET version = seg.version + 1, lease_until = now_ts + 300
        WHERE id = seg.id RETURNING * INTO seg;
        RETURN jsonb_build_object('segment', to_jsonb(seg));
    END IF;
    IF use_cp THEN
        v_cp := public.openmates_archive_text(data -> 'checkpoint_id');
        SELECT * INTO cp FROM public.chat_compression_checkpoints k
        WHERE k.id::text = v_cp AND k.chat_id::text = c.id::text;
        PERFORM public.openmates_archive_require(FOUND AND coalesce(cp.encrypted_summary, '') <> '', 'canonical_checkpoint_required');
        cpj := to_jsonb(cp);
        covered := cpj -> 'covered_message_ids';
        PERFORM public.openmates_archive_require(jsonb_typeof(covered) = 'array' AND jsonb_array_length(covered) BETWEEN 1 AND 20000
            AND (SELECT count(DISTINCT e.value) FROM jsonb_array_elements(covered) e) = jsonb_array_length(covered)
            AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(covered) e
                WHERE jsonb_typeof(e.value) <> 'string' OR (e.value #>> '{}') = '' OR char_length(e.value #>> '{}') > 256),
            'exact_checkpoint_manifest_required');
        PERFORM public.openmates_archive_require(
            (cpj -> 'compressed_up_to_message_id') = (data -> 'end_message_id')
            AND (cpj -> 'compressed_up_to_timestamp') = (data -> 'end_timestamp'), 'stable_checkpoint_boundary_required');
    ELSE
        boundary := public.openmates_archive_policy_boundary(c, data, env, now_ts);
        PERFORM public.openmates_archive_require((boundary ->> 'eligible')::boolean,
            coalesce(boundary ->> 'reason', 'archive_policy_not_eligible'));
        v_cp := 'policy:' || (boundary ->> 'policy_id');
        covered := boundary -> 'source_message_ids';
        data := data || jsonb_build_object('end_timestamp', boundary -> 'end_timestamp', 'end_message_id', boundary -> 'end_message_id');
    END IF;
    SELECT * INTO seg FROM public.chat_message_archive_segments s
    WHERE s.chat_id = c.id::text AND s.checkpoint_id = v_cp FOR UPDATE;
    IF FOUND THEN
        IF seg.state <> 'copying' THEN
            RETURN jsonb_build_object('segment', to_jsonb(seg));
        END IF;
        PERFORM public.openmates_archive_require(seg.lease_until <= now_ts, 'archive_copy_in_progress');
        UPDATE public.chat_message_archive_segments SET version = seg.version + 1, lease_until = now_ts + 300
        WHERE id = seg.id RETURNING * INTO seg;
        RETURN jsonb_build_object('segment', to_jsonb(seg));
    END IF;
    PERFORM public.openmates_archive_require(NOT EXISTS (SELECT 1 FROM public.chat_message_archive_segments s
        WHERE s.chat_id = c.id::text AND s.state = 'copying'), 'previous_archive_copy_incomplete');
    SELECT * INTO prev FROM public.chat_message_archive_segments s
    WHERE s.chat_id = c.id::text AND s.state IN ('verified', 'reader_active', 'pruned')
    ORDER BY s.end_timestamp DESC, s.end_message_id DESC LIMIT 1;
    have_prev := FOUND;
    end_ts := public.openmates_archive_int(data -> 'end_timestamp');
    end_id := public.openmates_archive_text(data -> 'end_message_id');
    PERFORM public.openmates_archive_require(NOT use_cp OR NOT have_prev
        OR public.openmates_archive_cmp(end_ts, end_id, prev.end_timestamp, prev.end_message_id) > 0, 'checkpoint_does_not_advance');
    start_ts := CASE WHEN use_cp AND have_prev THEN prev.end_timestamp ELSE 0 END;
    start_id := CASE WHEN use_cp AND have_prev THEN prev.end_message_id END;
    IF covered IS NOT NULL AND jsonb_typeof(covered) = 'array' THEN
        SELECT count(*) FILTER (WHERE coalesce(m.encrypted_content, '') <> '' AND left(m.encrypted_content, 6) <> 'vault:') INTO ok_count
        FROM public.openmates_archive_prefix(c.id::text, end_ts, end_id, start_ts, start_id) m
        WHERE m.client_message_id IN (SELECT jsonb_array_elements_text(covered));
        PERFORM public.openmates_archive_require(
            (SELECT count(*) FROM public.openmates_archive_prefix(c.id::text, end_ts, end_id, start_ts, start_id) m
             WHERE m.client_message_id IN (SELECT jsonb_array_elements_text(covered))) = jsonb_array_length(covered)
            AND ok_count = jsonb_array_length(covered), 'canonical_checkpoint_sources_not_ready');
    END IF;
    INSERT INTO public.chat_message_archive_segments (id, chat_id, chat_hash, hashed_user_id, hashed_team_id, checkpoint_id,
        source_message_ids, start_timestamp, start_message_id, end_timestamp, end_message_id, state, version, page_count,
        lease_until, created_at)
    VALUES (gen_random_uuid(), c.id::text, encode(public.digest(c.id::text, 'sha256'), 'hex'),
        CASE WHEN c.hashed_team_id IS NOT NULL THEN NULL ELSE c.hashed_user_id END, c.hashed_team_id, v_cp,
        covered, start_ts, start_id, end_ts, end_id, 'copying', 1, 0, now_ts + 300, now_ts)
    RETURNING * INTO seg;
    RETURN jsonb_build_object('segment', to_jsonb(seg));
END;
$f$;

-- ---------------------------------------------------------------- segment operations

CREATE FUNCTION public.openmates_archive_page_ops(op text, data jsonb, c public.chats,
                                                  seg public.chat_message_archive_segments, now_ts bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    pg jsonb := data -> 'page';
    prefix text;
    fields jsonb;
    existing public.chat_message_archive_pages%ROWTYPE;
    saved public.chat_message_archive_pages%ROWTYPE;
    have_existing boolean;
    count_msgs integer;
    ref jsonb;
    immut_new jsonb;
    immut_old jsonb;
BEGIN
    PERFORM public.openmates_archive_require(seg.state = 'copying' AND seg.lease_until >= now_ts, 'archive_copy_lease_expired');
    PERFORM public.openmates_archive_require(jsonb_typeof(pg) = 'object', 'invalid_archive_page', 400);
    PERFORM public.openmates_archive_require(public.openmates_archive_int(pg -> 'page_number') > 0
        AND (pg ->> 'page_number')::integer <= 1000, 'invalid_archive_page', 400);
    PERFORM public.openmates_archive_require(public.openmates_archive_int(pg -> 'message_count') > 0
        AND (pg ->> 'message_count')::integer <= 20 AND jsonb_typeof(pg -> 'message_ids') = 'array'
        AND jsonb_array_length(pg -> 'message_ids') = (pg ->> 'message_count')::integer, 'invalid_page_count', 400);
    count_msgs := (pg ->> 'message_count')::integer;
    PERFORM public.openmates_archive_require(
        (SELECT count(DISTINCT e.value) FROM jsonb_array_elements(pg -> 'message_ids') e) = count_msgs
        AND jsonb_typeof(pg -> 'verified_regions') = 'array' AND jsonb_typeof(pg -> 'large_objects') = 'array',
        'invalid_page_identity_or_replication', 400);
    PERFORM public.openmates_archive_require(jsonb_typeof(pg -> 'message_positions') = 'array'
        AND jsonb_array_length(pg -> 'message_positions') = count_msgs, 'invalid_page_position_index', 400);
    PERFORM public.openmates_archive_require(public.openmates_archive_int(pg -> 'size_bytes') > 0
        AND (pg ->> 'size_bytes')::bigint <= 270336 AND public.openmates_archive_int(pg -> 'raw_size_bytes') > 0
        AND (pg ->> 'raw_size_bytes')::bigint <= 266240, 'page_budget_exceeded', 400);
    prefix := 'message-pages/' || seg.chat_hash || '/' || seg.id || '/' || coalesce(pg ->> 'id', 'undefined') || '/';
    PERFORM public.openmates_archive_require(jsonb_typeof(pg -> 'object_key') = 'string'
        AND left(pg ->> 'object_key', char_length(prefix)) = prefix, 'invalid_archive_object_scope', 400);
    PERFORM public.openmates_archive_require((pg ->> 'checksum') ~ '^[0-9a-f]{64}$'
        AND (pg ->> 'source_checksum') ~ '^[0-9a-f]{64}$', 'invalid_archive_checksum', 400);
    FOR ref IN SELECT value FROM jsonb_array_elements(pg -> 'large_objects') LOOP
        PERFORM public.openmates_archive_require(jsonb_typeof(ref) = 'object' AND jsonb_typeof(ref -> 'object_key') = 'string'
            AND left(ref ->> 'object_key', char_length(prefix)) = prefix AND jsonb_typeof(ref -> 'size_bytes') = 'number'
            AND (ref ->> 'size_bytes')::numeric > 0 AND (ref ->> 'size_bytes')::numeric <= 2097152
            AND (ref ->> 'checksum') ~ '^[0-9a-f]{64}$' AND jsonb_typeof(ref -> 'verified_regions') = 'array',
            'invalid_large_archive_object', 400);
    END LOOP;
    fields := pg || jsonb_build_object('segment_id', seg.id, 'chat_id', c.id::text,
        'hashed_user_id', CASE WHEN c.hashed_team_id IS NOT NULL THEN NULL ELSE nullif(c.hashed_user_id, '') END,
        'hashed_team_id', c.hashed_team_id, 'read_enabled', false, 'pruned', false, 'published', false, 'created_at', now_ts);
    PERFORM public.openmates_archive_require(seg.source_message_ids IS NULL OR NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements_text(pg -> 'message_ids') id
        WHERE NOT (to_jsonb(seg) -> 'source_message_ids') ? id.value), 'archive_page_outside_checkpoint_manifest');
    PERFORM public.openmates_archive_source_matches(fields);
    SELECT * INTO existing FROM public.chat_message_archive_pages p
    WHERE p.segment_id = seg.id AND p.page_number = (pg ->> 'page_number')::integer FOR UPDATE;
    have_existing := FOUND;
    IF have_existing THEN
        immut_new := jsonb_build_object('id', fields -> 'id', 'object_key', fields -> 'object_key', 'checksum', fields -> 'checksum',
            'source_checksum', fields -> 'source_checksum', 'size_bytes', fields -> 'size_bytes', 'raw_size_bytes', fields -> 'raw_size_bytes',
            'message_ids', fields -> 'message_ids', 'message_positions', fields -> 'message_positions', 'source_fields', fields -> 'source_fields',
            'message_count', fields -> 'message_count', 'first_timestamp', fields -> 'first_timestamp', 'first_message_id', fields -> 'first_message_id',
            'last_timestamp', fields -> 'last_timestamp', 'last_message_id', fields -> 'last_message_id',
            'large_objects', (SELECT coalesce(jsonb_agg(jsonb_build_object('object_key', r.value -> 'object_key', 'checksum', r.value -> 'checksum',
                'size_bytes', r.value -> 'size_bytes')), '[]'::jsonb) FROM jsonb_array_elements(fields -> 'large_objects') r));
        immut_old := to_jsonb(existing);
        immut_old := jsonb_build_object('id', immut_old -> 'id', 'object_key', immut_old -> 'object_key', 'checksum', immut_old -> 'checksum',
            'source_checksum', immut_old -> 'source_checksum', 'size_bytes', immut_old -> 'size_bytes', 'raw_size_bytes', immut_old -> 'raw_size_bytes',
            'message_ids', immut_old -> 'message_ids', 'message_positions', immut_old -> 'message_positions', 'source_fields', immut_old -> 'source_fields',
            'message_count', immut_old -> 'message_count', 'first_timestamp', immut_old -> 'first_timestamp', 'first_message_id', immut_old -> 'first_message_id',
            'last_timestamp', immut_old -> 'last_timestamp', 'last_message_id', immut_old -> 'last_message_id',
            'large_objects', (SELECT coalesce(jsonb_agg(jsonb_build_object('object_key', r.value -> 'object_key', 'checksum', r.value -> 'checksum',
                'size_bytes', r.value -> 'size_bytes')), '[]'::jsonb) FROM jsonb_array_elements(immut_old -> 'large_objects') r));
        PERFORM public.openmates_archive_require(public.openmates_archive_stable(immut_old) = public.openmates_archive_stable(immut_new),
            'archive_retry_source_changed');
    END IF;
    IF op = 'prepare_page' THEN
        IF NOT have_existing THEN
            INSERT INTO public.chat_message_archive_pages
            SELECT (jsonb_populate_record(NULL::public.chat_message_archive_pages, fields)).* RETURNING * INTO existing;
        END IF;
        UPDATE public.chat_message_archive_segments SET lease_until = now_ts + 300 WHERE id = seg.id;
        RETURN jsonb_build_object('page', to_jsonb(existing));
    END IF;
    PERFORM public.openmates_archive_require(have_existing, 'archive_upload_intent_required');
    PERFORM public.openmates_archive_require(jsonb_array_length(pg -> 'verified_regions') > 0 AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(pg -> 'large_objects') r
        WHERE public.openmates_archive_stable((SELECT coalesce(jsonb_agg(x ORDER BY x COLLATE "C"), '[]'::jsonb)
                FROM jsonb_array_elements_text(r.value -> 'verified_regions') x))
           <> public.openmates_archive_stable((SELECT coalesce(jsonb_agg(x ORDER BY x COLLATE "C"), '[]'::jsonb)
                FROM jsonb_array_elements_text(pg -> 'verified_regions') x))), 'archive_replication_incomplete');
    UPDATE public.chat_message_archive_pages SET published = true,
        verified_regions = pg -> 'verified_regions', large_objects = pg -> 'large_objects'
    WHERE id = existing.id RETURNING * INTO saved;
    UPDATE public.chat_message_archive_segments SET lease_until = now_ts + 300 WHERE id = seg.id;
    RETURN jsonb_build_object('page', to_jsonb(saved));
END;
$f$;

CREATE FUNCTION public.openmates_archive_segment_ops(op text, data jsonb, env jsonb, now_ts bigint) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    initial_chat text;
    c public.chats%ROWTYPE;
    seg public.chat_message_archive_segments%ROWTYPE;
    saved public.chat_message_archive_segments%ROWTYPE;
    pgrow public.chat_message_archive_pages%ROWTYPE;
    rollout public.chat_message_archive_rollout%ROWTYPE;
    r jsonb;
    cnt integer;
    expected_end_ts numeric;
    expected_end_id text;
    msg_total integer := 0;
    idx integer := 0;
    have_end boolean;
    prospective integer;
    source_count bigint;
    rows_json jsonb;
    deleted integer;
BEGIN
    SELECT s.chat_id INTO initial_chat FROM public.chat_message_archive_segments s
    WHERE s.id = public.openmates_archive_text(data -> 'segment_id')::uuid;
    PERFORM public.openmates_archive_require(FOUND, 'archive_segment_missing', 404);
    c := public.openmates_archive_lock_chat(initial_chat);
    SELECT * INTO seg FROM public.chat_message_archive_segments s WHERE s.id = (data ->> 'segment_id')::uuid FOR UPDATE;
    PERFORM public.openmates_archive_require(to_jsonb(seg.version) = data -> 'expected_version', 'archive_generation_changed');
    PERFORM public.openmates_archive_require(
        public.openmates_archive_owner(seg.hashed_team_id, seg.hashed_user_id) = public.openmates_archive_owner(c.hashed_team_id, c.hashed_user_id),
        'archive_authority_changed');

    IF op = 'source_page' THEN
        PERFORM public.openmates_archive_require(seg.state = 'copying' AND seg.lease_until >= now_ts, 'archive_copy_lease_expired');
        SELECT coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) INTO r FROM (
            SELECT m.* FROM public.openmates_archive_prefix(seg.chat_id, seg.end_timestamp, seg.end_message_id,
                seg.start_timestamp, seg.start_message_id) m
            WHERE (seg.source_message_ids IS NULL OR m.client_message_id IN (
                      SELECT jsonb_array_elements_text(to_jsonb(seg) -> 'source_message_ids')))
              AND (data -> 'after_message_id' IS NULL OR data -> 'after_message_id' = 'null'::jsonb
                   OR m.created_at > public.openmates_archive_int(data -> 'after_timestamp')
                   OR (m.created_at = (data ->> 'after_timestamp')::bigint
                       AND m.client_message_id COLLATE "C" > public.openmates_archive_text(data -> 'after_message_id') COLLATE "C"))
            ORDER BY m.created_at, m.client_message_id COLLATE "C" LIMIT 20) x;
        RETURN jsonb_build_object('messages', r);
    ELSIF op IN ('prepare_page', 'publish_page') THEN
        RETURN public.openmates_archive_page_ops(op, data, c, seg, now_ts);
    ELSIF op = 'verify_segment' THEN
        PERFORM public.openmates_archive_require(seg.state = 'copying', 'archive_not_copying');
        cnt := public.openmates_archive_int(data -> 'page_count');
        PERFORM public.openmates_archive_require(cnt > 0 AND cnt <= 1000, 'invalid_segment_page_count');
        PERFORM public.openmates_archive_require(
            (SELECT count(*) FROM public.chat_message_archive_pages p WHERE p.segment_id = seg.id) = cnt
            AND NOT EXISTS (SELECT 1 FROM public.chat_message_archive_pages p WHERE p.segment_id = seg.id AND NOT coalesce(p.published, false)),
            'archive_pages_incomplete');
        have_end := coalesce(seg.start_message_id, '') <> '';
        expected_end_ts := seg.start_timestamp;
        expected_end_id := seg.start_message_id;
        FOR pgrow IN SELECT * FROM public.chat_message_archive_pages p WHERE p.segment_id = seg.id ORDER BY p.page_number LOOP
            idx := idx + 1;
            PERFORM public.openmates_archive_require(pgrow.page_number = idx AND (NOT have_end
                OR public.openmates_archive_cmp(pgrow.first_timestamp, pgrow.first_message_id, expected_end_ts, expected_end_id) > 0),
                'archive_page_order_invalid');
            PERFORM public.openmates_archive_source_matches(to_jsonb(pgrow));
            have_end := true;
            expected_end_ts := pgrow.last_timestamp;
            expected_end_id := pgrow.last_message_id;
            msg_total := msg_total + pgrow.message_count;
        END LOOP;
        SELECT count(*) INTO source_count FROM public.openmates_archive_prefix(seg.chat_id, seg.end_timestamp, seg.end_message_id,
            seg.start_timestamp, seg.start_message_id) m
        WHERE seg.source_message_ids IS NULL OR m.client_message_id IN (
            SELECT jsonb_array_elements_text(to_jsonb(seg) -> 'source_message_ids'));
        PERFORM public.openmates_archive_require(seg.source_message_ids IS NULL
            OR msg_total = jsonb_array_length(to_jsonb(seg) -> 'source_message_ids'), 'archive_checkpoint_manifest_incomplete');
        PERFORM public.openmates_archive_require(source_count = msg_total AND public.openmates_archive_cmp(
            expected_end_ts, expected_end_id, seg.end_timestamp, seg.end_message_id) = 0, 'archive_prefix_incomplete');
        UPDATE public.chat_message_archive_segments SET state = 'verified', page_count = cnt, version = seg.version + 1, verified_at = now_ts
        WHERE id = seg.id RETURNING * INTO saved;
        RETURN to_jsonb(saved);
    ELSIF op = 'record_reader_verification' THEN
        PERFORM public.openmates_archive_require(seg.state = 'verified', 'archive_not_verified');
        SELECT * INTO pgrow FROM public.chat_message_archive_pages p
        WHERE p.id = public.openmates_archive_text(data -> 'page_id')::uuid AND p.segment_id = seg.id FOR UPDATE;
        PERFORM public.openmates_archive_require(FOUND AND coalesce(pgrow.published, false)
            AND to_jsonb(pgrow.checksum) = data -> 'checksum' AND to_jsonb(pgrow.source_checksum) = data -> 'source_checksum',
            'archive_reader_generation_changed');
        PERFORM public.openmates_archive_source_matches(to_jsonb(pgrow));
        UPDATE public.chat_message_archive_pages SET reader_verified = true WHERE id = pgrow.id;
        RETURN jsonb_build_object('page_id', pgrow.id, 'reader_verified', true);
    ELSIF op = 'activate_segment' THEN
        SELECT * INTO rollout FROM public.chat_message_archive_rollout ro WHERE ro.id = 'agentic-storage-v2' FOR SHARE;
        PERFORM public.openmates_archive_require(FOUND AND coalesce(rollout.read_enabled, false)
            AND coalesce(rollout.compatibility_verified, false) AND public.openmates_archive_truthy(to_jsonb(rollout) -> 'reader_receipt')
            AND NOT public.openmates_archive_truthy(to_jsonb(rollout) -> 'failure_code'), 'archive_read_rollout_not_verified');
        PERFORM public.openmates_archive_require(seg.state = 'verified', 'archive_not_verified');
        PERFORM public.openmates_archive_require(
            (SELECT count(*) FROM public.chat_message_archive_pages p WHERE p.segment_id = seg.id) = seg.page_count
            AND NOT EXISTS (SELECT 1 FROM public.chat_message_archive_pages p WHERE p.segment_id = seg.id
                            AND NOT (coalesce(p.published, false) AND coalesce(p.reader_verified, false))),
            'archive_reader_verification_incomplete');
        FOR pgrow IN SELECT * FROM public.chat_message_archive_pages p WHERE p.segment_id = seg.id ORDER BY p.page_number LOOP
            PERFORM public.openmates_archive_source_matches(to_jsonb(pgrow));
        END LOOP;
        FOR pgrow IN SELECT * FROM public.chat_message_archive_pages p WHERE p.segment_id = seg.id ORDER BY p.page_number LOOP
            SELECT count(*) INTO prospective FROM public.chat_message_archive_pages o WHERE o.segment_id = seg.id
                AND public.openmates_archive_cmp(pgrow.first_timestamp, pgrow.first_message_id, o.last_timestamp, o.last_message_id) <= 0
                AND public.openmates_archive_cmp(pgrow.last_timestamp, pgrow.last_message_id, o.first_timestamp, o.first_message_id) >= 0;
            PERFORM public.openmates_archive_require(prospective <= 128, 'archive_page_overlap_budget_exceeded');
            SELECT count(*) INTO cnt FROM (SELECT 1 FROM public.chat_message_archive_pages e
                WHERE e.chat_id = c.id::text AND e.read_enabled
                  AND (e.first_timestamp, e.first_message_id) <= (pgrow.last_timestamp, pgrow.last_message_id)
                  AND (e.last_timestamp, e.last_message_id) >= (pgrow.first_timestamp, pgrow.first_message_id)
                LIMIT 129 - prospective) q;
            PERFORM public.openmates_archive_require(cnt + prospective <= 128, 'archive_page_overlap_budget_exceeded');
        END LOOP;
        UPDATE public.chat_message_archive_segments SET state = 'reader_active', reader_activated_at = now_ts,
            source_copy_until = now_ts + CASE WHEN coalesce(rollout.initial_cohort, false) THEN 86400 ELSE 0 END, version = seg.version + 1
        WHERE id = seg.id RETURNING * INTO saved;
        UPDATE public.chat_message_archive_pages SET read_enabled = true WHERE segment_id = seg.id;
        RETURN to_jsonb(saved);
    ELSIF op = 'prune_page' THEN
        PERFORM public.openmates_archive_require(public.openmates_archive_team_ready(c, env), 'team_storage_billing_not_ready');
        SELECT * INTO rollout FROM public.chat_message_archive_rollout ro WHERE ro.id = 'agentic-storage-v2' FOR SHARE;
        PERFORM public.openmates_archive_require(FOUND AND coalesce(rollout.pruning_enabled, false)
            AND coalesce(rollout.compatibility_verified, false) AND public.openmates_archive_truthy(to_jsonb(rollout) -> 'validation_receipt')
            AND NOT public.openmates_archive_truthy(to_jsonb(rollout) -> 'failure_code'), 'archive_prune_gates_not_verified');
        PERFORM public.openmates_archive_require(seg.state = 'reader_active' AND seg.source_copy_until <= now_ts, 'archive_rollback_buffer_active');
        SELECT * INTO pgrow FROM public.chat_message_archive_pages p
        WHERE p.id = public.openmates_archive_text(data -> 'page_id')::uuid AND p.segment_id = seg.id FOR UPDATE;
        PERFORM public.openmates_archive_require(FOUND AND coalesce(pgrow.read_enabled, false), 'archive_page_not_readable');
        IF coalesce(pgrow.pruned, false) THEN
            RETURN jsonb_build_object('pruned', true, 'duplicate', true, 'message_count', pgrow.message_count);
        END IF;
        PERFORM public.openmates_archive_require(NOT EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs j
                WHERE j.chat_id = c.id AND j.state IN ('AVAILABLE', 'LEASED'))
            AND NOT EXISTS (SELECT 1 FROM public.chat_recovery_outputs o WHERE (o.target_chat_id = c.id OR o.root_chat_id = c.id)
                AND o.state IN ('PREPARING', 'PENDING') AND o.deleted_at IS NULL), 'canonical_recovery_acknowledgement_required');
        rows_json := public.openmates_archive_source_matches(to_jsonb(pgrow));
        DELETE FROM public.messages m WHERE m.chat_id = c.id::text
            AND m.id::text IN (SELECT x.value ->> 'id' FROM jsonb_array_elements(rows_json) x);
        GET DIAGNOSTICS deleted = ROW_COUNT;
        UPDATE public.chats SET archived_message_count = COALESCE(archived_message_count, 0) + jsonb_array_length(rows_json) WHERE id = c.id;
        UPDATE public.chat_message_archive_pages SET pruned = true, pruned_at = now_ts WHERE id = pgrow.id;
        RETURN jsonb_build_object('pruned', true, 'message_count', jsonb_array_length(rows_json));
    ELSIF op = 'finish_pruning' THEN
        PERFORM public.openmates_archive_require(public.openmates_archive_team_ready(c, env), 'team_storage_billing_not_ready');
        PERFORM public.openmates_archive_require(seg.state = 'reader_active', 'archive_reader_not_active');
        PERFORM public.openmates_archive_require(NOT EXISTS (SELECT 1 FROM public.chat_message_archive_pages p
            WHERE p.segment_id = seg.id AND NOT coalesce(p.pruned, false)), 'archive_pruning_incomplete');
        UPDATE public.chat_message_archive_segments SET state = 'pruned', version = seg.version + 1 WHERE id = seg.id RETURNING * INTO saved;
        RETURN to_jsonb(saved);
    END IF;
    PERFORM public.openmates_archive_require(false, 'unsupported_archive_operation', 400);
    RETURN NULL;
END;
$f$;

-- ---------------------------------------------------------------- mutation operations

CREATE FUNCTION public.openmates_archive_require_mutation_owner(c public.chats, data jsonb) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE actor text;
BEGIN
    PERFORM public.openmates_archive_require(
        public.openmates_archive_bare_owner(c.hashed_team_id, c.hashed_user_id) = data ->> 'expected_owner_hash', 'archive_authority_changed');
    actor := CASE WHEN public.openmates_archive_truthy(data -> 'expected_actor_user_hash')
                  THEN data ->> 'expected_actor_user_hash' ELSE data ->> 'expected_owner_hash' END;
    PERFORM public.openmates_archive_require(actor IS NOT NULL AND actor <> '', 'invalid_archive_mutation_actor', 400);
    IF coalesce(c.hashed_team_id, '') = '' THEN
        PERFORM public.openmates_archive_require(c.hashed_user_id = actor, 'archive_authority_changed');
        RETURN;
    END IF;
    PERFORM public.openmates_archive_require(jsonb_typeof(data -> 'expected_actor_user_hash') = 'string'
        AND (data ->> 'expected_actor_user_hash') <> '', 'invalid_archive_mutation_actor', 400);
    PERFORM public.openmates_archive_require(
        EXISTS (SELECT 1 FROM public.team_memberships tm WHERE tm.hashed_team_id = c.hashed_team_id AND tm.hashed_user_id = actor
                AND tm.status = 'active' AND tm.role IN ('owner', 'admin', 'member') FOR SHARE)
        AND EXISTS (SELECT 1 FROM public.teams t WHERE t.hashed_team_id = c.hashed_team_id AND t.status = 'active' FOR SHARE),
        'team_write_permission_changed');
END;
$f$;

CREATE FUNCTION public.openmates_archive_mutation_ops(op text, data jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    c public.chats%ROWTYPE;
    pgrow public.chat_message_archive_pages%ROWTYPE;
    seg public.chat_message_archive_segments%ROWTYPE;
    pages_found integer;
    field text;
    rows_json jsonb := data -> 'source_rows';
    retained integer;
    inserted_ids jsonb;
    gen bigint;
    archived bigint;
    deleted integer;
BEGIN
    PERFORM public.openmates_archive_require(jsonb_typeof(data) = 'object', 'invalid_archive_mutation', 400);
    IF op = 'lookup_mutation_page' THEN
        PERFORM public.openmates_archive_require(jsonb_typeof(data -> 'chat_id') = 'string' AND jsonb_typeof(data -> 'message_id') = 'string'
            AND jsonb_typeof(data -> 'expected_owner_hash') = 'string', 'invalid_archive_mutation_identity', 400);
        SELECT * INTO c FROM public.chats WHERE id = (data ->> 'chat_id')::uuid FOR UPDATE;
        PERFORM public.openmates_archive_require(FOUND AND c.storage_state IS DISTINCT FROM 'deleting', 'chat_unavailable', 404);
        PERFORM public.openmates_archive_require_mutation_owner(c, data);
        SELECT count(*) INTO pages_found FROM (SELECT 1 FROM public.chat_message_archive_pages p
            WHERE p.chat_id = data ->> 'chat_id' AND p.message_ids::jsonb @> jsonb_build_array(data ->> 'message_id') LIMIT 2) q;
        PERFORM public.openmates_archive_require(pages_found <= 1, 'archive_message_has_multiple_pages');
        SELECT * INTO pgrow FROM public.chat_message_archive_pages p
        WHERE p.chat_id = data ->> 'chat_id' AND p.message_ids::jsonb @> jsonb_build_array(data ->> 'message_id') LIMIT 1;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('page', NULL, 'segment', NULL);
        END IF;
        SELECT * INTO seg FROM public.chat_message_archive_segments s WHERE s.id = pgrow.segment_id;
        PERFORM public.openmates_archive_require(FOUND AND seg.chat_id = c.id::text
            AND public.openmates_archive_bare_owner(pgrow.hashed_team_id, pgrow.hashed_user_id) = public.openmates_archive_bare_owner(c.hashed_team_id, c.hashed_user_id)
            AND public.openmates_archive_bare_owner(seg.hashed_team_id, seg.hashed_user_id) = public.openmates_archive_bare_owner(c.hashed_team_id, c.hashed_user_id),
            'archive_authority_changed');
        RETURN jsonb_build_object('page', to_jsonb(pgrow), 'segment', to_jsonb(seg));
    ELSIF op = 'abort_unpublished_page' THEN
        FOREACH field IN ARRAY ARRAY['chat_id', 'page_id', 'expected_owner_hash', 'expected_page_checksum', 'expected_object_key'] LOOP
            PERFORM public.openmates_archive_require(jsonb_typeof(data -> field) = 'string' AND (data ->> field) <> '',
                'invalid_archive_mutation_identity', 400);
        END LOOP;
        PERFORM public.openmates_archive_require(jsonb_typeof(data -> 'now') = 'number'
            AND (data ->> 'now')::numeric = trunc((data ->> 'now')::numeric), 'invalid_archive_mutation_time', 400);
        SELECT * INTO c FROM public.chats WHERE id = (data ->> 'chat_id')::uuid FOR UPDATE;
        PERFORM public.openmates_archive_require(FOUND AND c.storage_state IS DISTINCT FROM 'deleting', 'chat_unavailable', 404);
        PERFORM public.openmates_archive_require_mutation_owner(c, data);
        SELECT * INTO pgrow FROM public.chat_message_archive_pages p
        WHERE p.id = (data ->> 'page_id')::uuid AND p.chat_id = c.id::text FOR UPDATE;
        IF NOT FOUND THEN
            RETURN jsonb_build_object('aborted', false, 'duplicate', true);
        END IF;
        PERFORM public.openmates_archive_require(
            public.openmates_archive_bare_owner(pgrow.hashed_team_id, pgrow.hashed_user_id) = public.openmates_archive_bare_owner(c.hashed_team_id, c.hashed_user_id)
            AND NOT coalesce(pgrow.published, false) AND pgrow.checksum = data ->> 'expected_page_checksum'
            AND pgrow.object_key = data ->> 'expected_object_key'
            AND public.openmates_archive_stable(to_jsonb(pgrow) -> 'large_objects') = public.openmates_archive_stable(data -> 'expected_large_objects'),
            'archive_page_changed');
        SELECT * INTO seg FROM public.chat_message_archive_segments s WHERE s.id = pgrow.segment_id FOR UPDATE;
        PERFORM public.openmates_archive_require(FOUND AND seg.state = 'copying' AND seg.chat_id = c.id::text
            AND public.openmates_archive_bare_owner(seg.hashed_team_id, seg.hashed_user_id) = public.openmates_archive_bare_owner(c.hashed_team_id, c.hashed_user_id),
            'archive_authority_changed');
        PERFORM public.openmates_archive_require((data ->> 'now')::numeric >= seg.lease_until + 90, 'archive_writer_may_still_upload');
        PERFORM public.openmates_archive_require((SELECT count(*) FROM public.chat_message_archive_pages p WHERE p.segment_id = seg.id) = 1,
            'archive_segment_has_other_pages');
        UPDATE public.chat_message_archive_segments SET state = 'aborted', version = seg.version + 1 WHERE id = seg.id;
        DELETE FROM public.chat_message_archive_pages WHERE id = pgrow.id;
        GET DIAGNOSTICS deleted = ROW_COUNT;
        PERFORM public.openmates_archive_require(deleted = 1, 'archive_page_retirement_failed');
        RETURN jsonb_build_object('aborted', true, 'page_id', pgrow.id);
    END IF;
    FOREACH field IN ARRAY ARRAY['chat_id', 'page_id', 'message_id', 'expected_owner_hash', 'expected_page_checksum',
                                 'expected_source_checksum', 'expected_object_key'] LOOP
        PERFORM public.openmates_archive_require(jsonb_typeof(data -> field) = 'string' AND (data ->> field) <> '',
            'invalid_archive_mutation_identity', 400);
    END LOOP;
    PERFORM public.openmates_archive_require(jsonb_typeof(rows_json) = 'array' AND jsonb_array_length(rows_json) BETWEEN 1 AND 20,
        'invalid_archive_mutation_rows', 400);
    PERFORM public.openmates_archive_require(octet_length(public.openmates_archive_stable(rows_json)) <= 2 * 1024 * 1024 + 8192,
        'archive_mutation_budget_exceeded', 400);
    PERFORM public.openmates_archive_require(public.openmates_archive_checksum(rows_json) = data ->> 'expected_source_checksum',
        'archive_mutation_source_checksum_changed');
    SELECT * INTO c FROM public.chats WHERE id = (data ->> 'chat_id')::uuid FOR UPDATE;
    PERFORM public.openmates_archive_require(FOUND AND c.storage_state IS DISTINCT FROM 'deleting', 'chat_unavailable', 404);
    PERFORM public.openmates_archive_require_mutation_owner(c, data);
    SELECT * INTO pgrow FROM public.chat_message_archive_pages p
    WHERE p.id = (data ->> 'page_id')::uuid AND p.chat_id = data ->> 'chat_id' FOR UPDATE;
    IF NOT FOUND THEN
        RETURN jsonb_build_object('promoted', false, 'duplicate', true);
    END IF;
    PERFORM public.openmates_archive_require(
        public.openmates_archive_bare_owner(pgrow.hashed_team_id, pgrow.hashed_user_id) = public.openmates_archive_bare_owner(c.hashed_team_id, c.hashed_user_id)
        AND coalesce(pgrow.published, false), 'archive_page_not_readable');
    PERFORM public.openmates_archive_require(pgrow.checksum = data ->> 'expected_page_checksum'
        AND pgrow.source_checksum = data ->> 'expected_source_checksum' AND pgrow.object_key = data ->> 'expected_object_key'
        AND public.openmates_archive_stable(to_jsonb(pgrow) -> 'large_objects') = public.openmates_archive_stable(data -> 'expected_large_objects'),
        'archive_page_changed');
    PERFORM public.openmates_archive_require(jsonb_typeof(to_jsonb(pgrow) -> 'message_ids') = 'array'
        AND (to_jsonb(pgrow) -> 'message_ids') ? (data ->> 'message_id'), 'archive_message_not_in_page');
    PERFORM public.openmates_archive_require(jsonb_array_length(rows_json) = pgrow.message_count
        AND public.openmates_archive_stable((SELECT jsonb_agg(r.value -> 'client_message_id' ORDER BY r.ord)
            FROM jsonb_array_elements(rows_json) WITH ORDINALITY r(value, ord))) = public.openmates_archive_stable(to_jsonb(pgrow) -> 'message_ids'),
        'archive_mutation_page_identity_changed');
    PERFORM public.openmates_archive_require(NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rows_json) r
        WHERE NOT (jsonb_typeof(r.value) = 'object' AND r.value ->> 'chat_id' = c.id::text AND jsonb_typeof(r.value -> 'id') = 'string'
            AND jsonb_typeof(r.value -> 'client_message_id') = 'string' AND jsonb_typeof(r.value -> 'encrypted_content') = 'string'
            AND (r.value ->> 'encrypted_content') <> '' AND left(r.value ->> 'encrypted_content', 6) <> 'vault:')),
        'archive_mutation_not_canonical');
    SELECT * INTO seg FROM public.chat_message_archive_segments s WHERE s.id = pgrow.segment_id FOR UPDATE;
    PERFORM public.openmates_archive_require(FOUND AND seg.chat_id = c.id::text
        AND public.openmates_archive_bare_owner(seg.hashed_team_id, seg.hashed_user_id) = public.openmates_archive_bare_owner(c.hashed_team_id, c.hashed_user_id),
        'archive_authority_changed');
    PERFORM public.openmates_archive_require(seg.state IN ('verified', 'reader_active', 'pruned'), 'archive_writer_may_still_upload');
    -- ON CONFLICT DO NOTHING keeps a concurrently edited hot row; the page index is retired
    -- in this same transaction so it cannot resurrect a deleted or edited message.
    INSERT INTO public.messages SELECT (jsonb_populate_recordset(NULL::public.messages, rows_json)).* ON CONFLICT DO NOTHING;
    SELECT count(*) INTO retained FROM public.messages m WHERE m.chat_id = c.id::text
        AND m.client_message_id IN (SELECT jsonb_array_elements_text(to_jsonb(pgrow) -> 'message_ids'));
    PERFORM public.openmates_archive_require(retained = jsonb_array_length(rows_json), 'archive_restore_incomplete');
    IF coalesce(pgrow.pruned, false) THEN
        archived := coalesce(c.archived_message_count, 0);
        PERFORM public.openmates_archive_require(archived >= pgrow.message_count, 'archive_count_invalid');
        UPDATE public.chats SET archived_message_count = archived - pgrow.message_count WHERE id = c.id;
    END IF;
    PERFORM public.openmates_archive_require(coalesce(seg.page_count, 0) >= 0, 'archive_segment_count_invalid');
    IF seg.page_count > 0 THEN
        UPDATE public.chat_message_archive_segments SET page_count = seg.page_count - 1 WHERE id = seg.id;
    END IF;
    DELETE FROM public.chat_message_archive_pages WHERE id = pgrow.id;
    GET DIAGNOSTICS deleted = ROW_COUNT;
    PERFORM public.openmates_archive_require(deleted = 1, 'archive_page_retirement_failed');
    gen := coalesce(c.archive_mutation_v, 0);
    PERFORM public.openmates_archive_require(gen >= 0 AND gen < 9007199254740991, 'archive_mutation_generation_invalid');
    UPDATE public.chats SET archive_mutation_v = gen + 1 WHERE id = c.id;
    RETURN jsonb_build_object('promoted', true, 'page_id', pgrow.id, 'restored_count', jsonb_array_length(rows_json));
END;
$f$;

-- ---------------------------------------------------------------- entry point

-- env carries the process settings the extension read from its environment:
-- {"now": <unix seconds>, "team_ready": bool, "policy": {recent_main, messages, bytes, inactive_days} | null}.
CREATE FUNCTION public.openmates_chat_archive_transaction(p_operation text, p_data jsonb, p_env jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE now_ts bigint;
BEGIN
    IF p_operation IN ('lookup_mutation_page', 'abort_unpublished_page', 'restore_and_retire_page') THEN
        RETURN public.openmates_archive_mutation_ops(p_operation, p_data);
    END IF;
    PERFORM public.openmates_archive_require(jsonb_typeof(p_data) = 'object', 'invalid_request', 400);
    now_ts := public.openmates_archive_int(coalesce(nullif(p_data -> 'now', 'null'::jsonb), p_env -> 'now'));
    RETURN CASE
        WHEN p_operation = 'transfer_chat_to_team' THEN public.openmates_archive_transfer(p_data, now_ts)
        WHEN p_operation = 'policy_candidates' THEN public.openmates_archive_policy_candidates(p_data, p_env, now_ts)
        WHEN p_operation IN ('resolve_chat_hashes', 'progress_candidates', 'checkpoint_candidates', 'lookup_message', 'window_locators')
            THEN public.openmates_archive_read_ops(p_operation, p_data, now_ts)
        WHEN p_operation = 'claim_segment' THEN public.openmates_archive_claim(p_data, p_env, now_ts)
        WHEN p_operation IN ('source_page', 'prepare_page', 'publish_page', 'verify_segment', 'record_reader_verification',
                             'activate_segment', 'prune_page', 'finish_pruning')
            THEN public.openmates_archive_segment_ops(p_operation, p_data, p_env, now_ts)
        ELSE public.openmates_archive_unsupported() END;
END;
$f$;

CREATE FUNCTION public.openmates_archive_unsupported() RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    PERFORM public.openmates_archive_require(false, 'unsupported_archive_operation', 400);
    RETURN NULL;
END;
$f$;

DO $revoke$
DECLARE fn regprocedure;
BEGIN
    FOR fn IN SELECT p.oid::regprocedure FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
              WHERE n.nspname = 'public' AND (p.proname LIKE 'openmates\_archive\_%' OR p.proname = 'openmates_chat_archive_transaction')
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    END LOOP;
END;
$revoke$;

GRANT USAGE ON SCHEMA public TO om_data_chat_archive;
GRANT EXECUTE ON FUNCTION public.openmates_chat_archive_transaction(text, jsonb, jsonb) TO om_data_chat_archive;
