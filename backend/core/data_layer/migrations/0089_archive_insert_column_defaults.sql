-- Archive inserts keep the column defaults the Directus extension relies on.
--
-- 0062 inserted archive pages and restored messages with
-- jsonb_populate_record(NULL::table, row), which writes NULL into every column
-- the JSON leaves out. The extension inserts through knex, which names only the
-- supplied keys, so those columns get their defaults (reader_verified = false,
-- queue_revision = 1, ...). With NULL, Directus filters such as
-- reader_verified _neq true skip the page and segment activation fails with
-- archive_reader_verification_incomplete. openmates_archive_insert_present
-- inserts only the keys a row carries (an explicit JSON null stays NULL, as in
-- knex). The two functions below are 0062's text with only those inserts
-- changed; no check, lock or ordering differs.

-- JSON carries no integer type: the extension's JavaScript reads 3.0 as 3, so an integral number
-- reaches an integer column as an integer there. This normalises an object's top-level numbers
-- the same way; otherwise an integer column refuses the text "3.0" that jsonb hands it.
CREATE FUNCTION public.openmates_json_integral_numbers(fields jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT coalesce((SELECT jsonb_object_agg(e.field_name,
            CASE WHEN jsonb_typeof(e.field_value) = 'number'
                      AND (e.field_value #>> '{}')::numeric = trunc((e.field_value #>> '{}')::numeric)
                 THEN to_jsonb(trunc((e.field_value #>> '{}')::numeric))
                 ELSE e.field_value END)
        FROM jsonb_each(fields) AS e(field_name, field_value)), '{}'::jsonb)
$f$;
REVOKE ALL ON FUNCTION public.openmates_json_integral_numbers(jsonb) FROM PUBLIC;

CREATE FUNCTION public.openmates_archive_insert_present(target regclass, row_json jsonb, skip_conflicts boolean)
RETURNS integer LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    cols text;
    inserted integer;
BEGIN
    row_json := public.openmates_json_integral_numbers(row_json);
    SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY a.attnum) INTO cols
    FROM pg_catalog.pg_attribute a
    WHERE a.attrelid = target AND a.attnum > 0 AND NOT a.attisdropped AND row_json ? a.attname::text;
    PERFORM public.openmates_archive_require(cols IS NOT NULL, 'archive_mutation_not_canonical');
    EXECUTE format('INSERT INTO %s (%s) SELECT %s FROM jsonb_populate_record(NULL::%s, $1)%s',
                   target, cols, cols, target, CASE WHEN skip_conflicts THEN ' ON CONFLICT DO NOTHING' ELSE '' END)
        USING row_json;
    GET DIAGNOSTICS inserted = ROW_COUNT;
    RETURN inserted;
END;
$f$;
REVOKE ALL ON FUNCTION public.openmates_archive_insert_present(regclass, jsonb, boolean) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.openmates_archive_page_ops(op text, data jsonb, c public.chats,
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
            PERFORM public.openmates_archive_insert_present('public.chat_message_archive_pages'::regclass, fields, false);
            SELECT * INTO existing FROM public.chat_message_archive_pages p WHERE p.id::text = fields ->> 'id';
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

CREATE OR REPLACE FUNCTION public.openmates_archive_mutation_ops(op text, data jsonb) RETURNS jsonb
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
    PERFORM public.openmates_archive_insert_present('public.messages'::regclass, r.value, true)
    FROM jsonb_array_elements(rows_json) AS r(value);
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
