SET LOCAL search_path TO pg_catalog;

-- Atomic workflow head/version/trigger publication and undo. Mirrors the Directus
-- workflow-authoring-transaction extension (operations.js commit()) under the existing
-- om_data_workflow_authoring_write role. Encrypted blobs are stored and deleted as opaque text.
-- Helpers openmates_wfd_* come from 0063.

CREATE FUNCTION public.openmates_wfa_string(value jsonb, max_bytes integer) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $string$
    SELECT coalesce(jsonb_typeof(value) = 'string' AND octet_length(value #>> '{}') BETWEEN 1 AND max_bytes, false);
$string$;

-- Number.isSafeInteger within the 31-bit range the extension accepts.
CREATE FUNCTION public.openmates_wfa_int(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $int$
    SELECT coalesce(public.openmates_wfd_is_integer(value) AND (value #>> '{}')::numeric BETWEEN 0 AND 2147483647, false);
$int$;

-- JavaScript `value || null`.
CREATE FUNCTION public.openmates_wfa_or_null(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $or_null$
    SELECT CASE WHEN public.openmates_wfd_truthy(value) THEN value ELSE 'null'::jsonb END;
$or_null$;

-- Register a blob reference (and optional checksum) in the live-reference map.
CREATE FUNCTION public.openmates_wfa_add_ref(refs jsonb, ref jsonb, checksum jsonb) RETURNS jsonb
LANGUAGE plpgsql
SET search_path = pg_catalog, public
AS $add_ref$
DECLARE
    earlier jsonb;
    stored jsonb;
    key text;
BEGIN
    IF ref IS NULL OR jsonb_typeof(ref) = 'null' THEN RETURN refs; END IF;
    IF NOT public.openmates_wfa_string(ref, 512) THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
    key := ref #>> '{}';
    IF key !~ '^vault://workflows/[A-Za-z0-9_/-]+$' THEN PERFORM public.openmates_wfd_fail(400, 'invalid_blob_ref'); END IF;
    IF checksum IS NOT NULL AND jsonb_typeof(checksum) <> 'null' THEN
        IF NOT public.openmates_wfa_string(checksum, 72) THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
        IF (checksum #>> '{}') !~ '^sha256:[0-9a-f]{64}$' THEN PERFORM public.openmates_wfd_fail(400, 'invalid_blob_checksum'); END IF;
    END IF;
    earlier := refs -> key;
    IF public.openmates_wfd_truthy(earlier) AND public.openmates_wfd_truthy(checksum) AND earlier <> checksum THEN
        PERFORM public.openmates_wfd_fail(400, 'blob_checksum_conflict');
    END IF;
    stored := CASE WHEN public.openmates_wfd_truthy(checksum) THEN checksum
                   WHEN public.openmates_wfd_truthy(earlier) THEN earlier ELSE 'null'::jsonb END;
    RETURN jsonb_set(refs, ARRAY[key], stored, true);
END;
$add_ref$;

CREATE FUNCTION public.openmates_workflow_authoring_commit(body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $commit$
#variable_conflict use_column
DECLARE
    now_ts bigint := floor(extract(epoch FROM statement_timestamp()));
    owner_key text;
    team_key text;
    write_count integer;
    writes jsonb;
    w jsonb;
    rec jsonb;
    trig jsonb;
    mutation jsonb;
    outcome jsonb;
    version jsonb;
    blob jsonb;
    ref_value jsonb;
    live_refs jsonb := '{}'::jsonb;
    staged jsonb := '{}'::jsonb;
    obsolete jsonb;
    missing text[] := ARRAY[]::text[];
    i integer;
    expected jsonb;
    prior public.workflow_authoring_operations%ROWTYPE;
    original public.workflow_authoring_operations%ROWTYPE;
    original_outcomes jsonb;
    original_rows integer;
    undo_key text;
    head public.workflows%ROWTYPE;
    existing_version public.workflow_versions%ROWTYPE;
    existing_trigger public.workflow_triggers%ROWTYPE;
    head_json jsonb;
    trigger_json jsonb;
    same_definition boolean;
    explicitly_enabling boolean;
    current_record jsonb;
    ref_row record;
    name text;
    owner_ok boolean;
BEGIN
    IF jsonb_typeof(body) IS DISTINCT FROM 'object' THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
    owner_key := body ->> 'owner_hash';
    IF NOT public.openmates_wfa_string(body -> 'owner_hash', 80) OR owner_key !~ '^user_sha256:[0-9a-f]{64}$'
       OR NOT public.openmates_wfa_string(body -> 'operation_id', 160) OR (body ->> 'operation_id') !~ '^[A-Za-z0-9._:-]{1,160}$'
       OR (body ? 'request_hash' AND (NOT public.openmates_wfa_string(body -> 'request_hash', 72)
           OR (body ->> 'request_hash') !~ '^sha256:[0-9a-f]{64}$')) THEN
        PERFORM public.openmates_wfd_fail(400, 'invalid_request');
    END IF;
    team_key := CASE WHEN public.openmates_wfd_truthy(body -> 'hashed_team_id') THEN body ->> 'hashed_team_id' END;
    IF team_key IS NOT NULL AND team_key !~ '^[0-9a-f]{64}$' THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
    obsolete := CASE WHEN public.openmates_wfd_truthy(body -> 'obsolete_refs') THEN body -> 'obsolete_refs' ELSE '[]'::jsonb END;
    IF NOT public.openmates_wfa_string(body -> 'request_hash', 72) OR (body ->> 'request_hash') !~ '^sha256:[0-9a-f]{64}$'
       OR jsonb_typeof(body -> 'writes') IS DISTINCT FROM 'array' OR jsonb_array_length(body -> 'writes') NOT BETWEEN 1 AND 32
       OR jsonb_typeof(body -> 'blobs') IS DISTINCT FROM 'array' OR jsonb_array_length(body -> 'blobs') > 512
       OR jsonb_typeof(body -> 'mutations') IS DISTINCT FROM 'array'
       OR jsonb_array_length(body -> 'mutations') <> jsonb_array_length(body -> 'writes')
       OR jsonb_typeof(body -> 'outcomes') IS DISTINCT FROM 'array'
       OR jsonb_array_length(body -> 'outcomes') <> jsonb_array_length(body -> 'writes')
       OR jsonb_typeof(obsolete) IS DISTINCT FROM 'array' OR jsonb_array_length(obsolete) > 512 THEN
        PERFORM public.openmates_wfd_fail(400, 'invalid_request');
    END IF;
    writes := body -> 'writes';
    write_count := jsonb_array_length(writes);

    FOR i IN 0 .. write_count - 1 LOOP
        w := writes -> i;
        IF jsonb_typeof(w) IS DISTINCT FROM 'object' OR NOT public.openmates_wfa_string(w -> 'workflow_id', 255)
           OR jsonb_typeof(w -> 'record') IS DISTINCT FROM 'object' THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_request');
        END IF;
        rec := w -> 'record';
        IF rec -> 'id' IS DISTINCT FROM w -> 'workflow_id' OR rec -> 'owner_hash' IS DISTINCT FROM body -> 'owner_hash'
           OR (CASE WHEN public.openmates_wfd_truthy(rec -> 'hashed_team_id') THEN rec ->> 'hashed_team_id' END) IS DISTINCT FROM team_key THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_owner');
        END IF;
        expected := w -> 'expected_version';
        IF expected IS DISTINCT FROM 'null'::jsonb AND NOT public.openmates_wfa_int(expected) THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_request');
        END IF;
        IF NOT public.openmates_wfa_int(rec -> 'version') THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
        IF ((rec ->> 'version')::numeric <> CASE WHEN expected = 'null'::jsonb THEN 1 ELSE (expected #>> '{}')::numeric + 1 END) THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_version');
        END IF;
        IF jsonb_typeof(rec -> 'versions') IS DISTINCT FROM 'array' OR jsonb_array_length(rec -> 'versions') NOT BETWEEN 1 AND 100
           OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(rec -> 'versions') AS entry
               WHERE entry -> 'id' IS NOT DISTINCT FROM rec -> 'current_version_id'
                 AND coalesce(entry -> 'encrypted_graph_ref', 'null'::jsonb) = coalesce(rec -> 'encrypted_graph_ref', 'null'::jsonb)
                 AND coalesce(entry -> 'encrypted_graph_checksum', 'null'::jsonb) = coalesce(rec -> 'encrypted_graph_checksum', 'null'::jsonb)) THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_versions');
        END IF;
        IF w -> 'trigger' IS DISTINCT FROM 'null'::jsonb THEN
            trig := w -> 'trigger';
            IF jsonb_typeof(trig) IS DISTINCT FROM 'object' THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
            IF trig -> 'workflow_id' IS DISTINCT FROM w -> 'workflow_id' OR trig -> 'owner_hash' IS DISTINCT FROM body -> 'owner_hash'
               OR trig -> 'version_id' IS DISTINCT FROM rec -> 'current_version_id' THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_trigger');
            END IF;
        END IF;
    END LOOP;
    IF (SELECT count(DISTINCT x -> 'workflow_id') FROM jsonb_array_elements(writes) AS x) <> write_count THEN
        PERFORM public.openmates_wfd_fail(400, 'duplicate_target');
    END IF;
    IF (SELECT count(DISTINCT x -> 'record' ->> 'slug_lookup_hash') FROM jsonb_array_elements(writes) AS x
        WHERE public.openmates_wfd_truthy(x -> 'record' -> 'slug_lookup_hash'))
       <> (SELECT count(*) FROM jsonb_array_elements(writes) AS x WHERE public.openmates_wfd_truthy(x -> 'record' -> 'slug_lookup_hash')) THEN
        PERFORM public.openmates_wfd_fail(409, 'slug_conflict');
    END IF;
    FOR i IN 0 .. write_count - 1 LOOP
        mutation := body -> 'mutations' -> i;
        outcome := body -> 'outcomes' -> i;
        w := writes -> i;
        IF jsonb_typeof(mutation) IS DISTINCT FROM 'object' OR jsonb_typeof(outcome) IS DISTINCT FROM 'object' THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_request');
        END IF;
        IF mutation -> 'operation_id' IS DISTINCT FROM body -> 'operation_id' OR mutation -> 'hashed_user_id' IS DISTINCT FROM body -> 'owner_hash'
           OR mutation -> 'target_id' IS DISTINCT FROM w -> 'workflow_id' OR mutation ->> 'target_type' IS DISTINCT FROM 'workflow'
           OR outcome -> 'workflow_id' IS DISTINCT FROM w -> 'workflow_id' OR outcome -> 'version' IS DISTINCT FROM w -> 'record' -> 'version'
           OR coalesce(outcome -> 'after_ref', 'null'::jsonb) IS DISTINCT FROM coalesce(mutation -> 'encrypted_after_ref', 'null'::jsonb) THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_mutation');
        END IF;
    END LOOP;

    PERFORM pg_advisory_xact_lock(hashtext('workflow-authoring:' || (body ->> 'operation_id')));
    SELECT * INTO prior FROM public.workflow_authoring_operations WHERE operation_id = body ->> 'operation_id' LIMIT 1;
    IF FOUND THEN
        IF prior.hashed_user_id IS DISTINCT FROM owner_key OR prior.request_hash IS DISTINCT FROM body ->> 'request_hash' THEN
            PERFORM public.openmates_wfd_fail(409, 'operation_conflict');
        END IF;
        RETURN jsonb_build_object('operation_id', prior.operation_id, 'owner_hash', prior.hashed_user_id,
            'request_hash', prior.request_hash, 'outcomes', public.openmates_workflow_json_text(prior.outcomes_json::jsonb));
    END IF;

    IF public.openmates_wfd_truthy(body -> 'undo_of_operation_id') THEN
        IF NOT public.openmates_wfa_string(body -> 'undo_of_operation_id', 160) THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
        undo_key := body ->> 'undo_of_operation_id';
        IF undo_key !~ '^[A-Za-z0-9._:-]{1,160}$' THEN PERFORM public.openmates_wfd_fail(400, 'invalid_undo'); END IF;
        SELECT * INTO original FROM public.workflow_authoring_operations
        WHERE operation_id = undo_key AND hashed_user_id = owner_key LIMIT 1 FOR UPDATE;
        IF NOT FOUND THEN PERFORM public.openmates_wfd_fail(409, 'undo_conflict'); END IF;
        PERFORM 1 FROM public.workflow_input_mutations WHERE operation_id = undo_key AND hashed_user_id = owner_key FOR UPDATE;
        SELECT count(*) INTO original_rows FROM public.workflow_input_mutations WHERE operation_id = undo_key AND hashed_user_id = owner_key;
        original_outcomes := public.openmates_workflow_json_text(original.outcomes_json::jsonb);
        IF original_rows <> write_count OR EXISTS (SELECT 1 FROM public.workflow_input_mutations
               WHERE operation_id = undo_key AND hashed_user_id = owner_key AND undone_at IS NOT NULL) THEN
            PERFORM public.openmates_wfd_fail(409, 'undo_conflict');
        END IF;
        IF jsonb_typeof(original_outcomes) IS DISTINCT FROM 'array' OR jsonb_array_length(original_outcomes) <> write_count
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(writes) AS x WHERE NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(original_outcomes) AS o
               WHERE o -> 'workflow_id' IS NOT DISTINCT FROM x -> 'workflow_id'
                 AND o -> 'version' IS NOT DISTINCT FROM x -> 'expected_version')) THEN
            PERFORM public.openmates_wfd_fail(409, 'undo_conflict');
        END IF;
        IF (SELECT count(DISTINCT target_id) FROM public.workflow_input_mutations WHERE operation_id = undo_key AND hashed_user_id = owner_key) <> write_count
           OR EXISTS (SELECT 1 FROM public.workflow_input_mutations AS m WHERE m.operation_id = undo_key AND m.hashed_user_id = owner_key
               AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(writes) AS x WHERE (x ->> 'workflow_id') = m.target_id)) THEN
            PERFORM public.openmates_wfd_fail(409, 'undo_conflict');
        END IF;
    END IF;

    -- Lock the heads in a stable order so overlapping batches cannot deadlock.
    FOR ref_row IN SELECT x ->> 'workflow_id' AS workflow_key, x -> 'expected_version' AS expected_version
        FROM jsonb_array_elements(writes) AS x ORDER BY (x ->> 'workflow_id') COLLATE "C" LOOP
        SELECT * INTO head FROM public.workflows WHERE workflow_id = ref_row.workflow_key FOR UPDATE;
        IF ref_row.expected_version = 'null'::jsonb THEN
            IF FOUND THEN PERFORM public.openmates_wfd_fail(409, 'head_conflict'); END IF;
        ELSIF NOT FOUND OR head.hashed_user_id IS DISTINCT FROM owner_key
              OR nullif(head.hashed_team_id, '') IS DISTINCT FROM team_key
              OR head.version::numeric <> (ref_row.expected_version #>> '{}')::numeric THEN
            PERFORM public.openmates_wfd_fail(409, 'head_conflict');
        END IF;
    END LOOP;

    -- Verify every referenced blob is staged here or already stored for this owner.
    FOR i IN 0 .. write_count - 1 LOOP
        rec := writes -> i -> 'record';
        FOREACH name IN ARRAY ARRAY['title', 'description', 'category', 'icon', 'graph'] LOOP
            live_refs := public.openmates_wfa_add_ref(live_refs, rec -> ('encrypted_' || name || '_ref'),
                public.openmates_wfa_or_null(rec -> ('encrypted_' || name || '_checksum')));
        END LOOP;
        FOR version IN SELECT v FROM jsonb_array_elements(rec -> 'versions') AS v LOOP
            live_refs := public.openmates_wfa_add_ref(live_refs, version -> 'encrypted_graph_ref', version -> 'encrypted_graph_checksum');
        END LOOP;
        IF writes -> i -> 'trigger' IS DISTINCT FROM 'null'::jsonb THEN
            FOREACH name IN ARRAY ARRAY['schedule_config', 'event_predicate', 'webhook_config', 'required_start_input_schema'] LOOP
                live_refs := public.openmates_wfa_add_ref(live_refs, writes -> i -> 'trigger' -> ('encrypted_' || name || '_ref'), NULL);
            END LOOP;
        END IF;
    END LOOP;
    FOR mutation IN SELECT m FROM jsonb_array_elements(body -> 'mutations') AS m LOOP
        live_refs := public.openmates_wfa_add_ref(live_refs, mutation -> 'encrypted_before_ref', mutation -> 'encrypted_before_checksum');
        live_refs := public.openmates_wfa_add_ref(live_refs, mutation -> 'encrypted_after_ref', mutation -> 'encrypted_after_checksum');
    END LOOP;
    FOR blob IN SELECT b FROM jsonb_array_elements(body -> 'blobs') AS b LOOP
        IF jsonb_typeof(blob) IS DISTINCT FROM 'object' OR NOT public.openmates_wfa_string(blob -> 'ref', 512) THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_request');
        END IF;
        IF (blob ->> 'ref') !~ '^vault://workflows/[A-Za-z0-9_/-]+$' OR blob -> 'owner_hash' IS DISTINCT FROM body -> 'owner_hash' THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_blob');
        END IF;
        IF NOT public.openmates_wfa_string(blob -> 'checksum', 72) THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
        IF (blob ->> 'checksum') !~ '^sha256:[0-9a-f]{64}$' THEN PERFORM public.openmates_wfd_fail(400, 'invalid_blob'); END IF;
        IF NOT public.openmates_wfa_string(blob -> 'ciphertext', 2 * 1024 * 1024) THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
        IF staged ? (blob ->> 'ref') THEN PERFORM public.openmates_wfd_fail(400, 'duplicate_blob'); END IF;
        staged := jsonb_set(staged, ARRAY[blob ->> 'ref'], blob -> 'checksum', true);
    END LOOP;
    FOR ref_row IN SELECT key, value FROM jsonb_each(live_refs) LOOP
        IF staged ? ref_row.key THEN
            IF public.openmates_wfd_truthy(ref_row.value) AND staged -> ref_row.key IS DISTINCT FROM ref_row.value THEN
                PERFORM public.openmates_wfd_fail(400, 'blob_checksum_conflict');
            END IF;
        ELSE
            missing := missing || ref_row.key;
        END IF;
    END LOOP;
    FOREACH name IN ARRAY missing LOOP
        IF NOT EXISTS (SELECT 1 FROM public.workflow_encrypted_blobs AS b WHERE b.ref = name AND b.hashed_user_id = owner_key
               AND (NOT public.openmates_wfd_truthy(live_refs -> name) OR b.checksum = live_refs ->> name)) THEN
            PERFORM public.openmates_wfd_fail(409, 'blob_reference_conflict');
        END IF;
    END LOOP;
    FOR ref_value IN SELECT r FROM jsonb_array_elements(obsolete) AS r LOOP
        IF NOT public.openmates_wfa_string(ref_value, 512) THEN PERFORM public.openmates_wfd_fail(400, 'invalid_request'); END IF;
        IF (ref_value #>> '{}') !~ '^vault://workflows/[A-Za-z0-9_/-]+$' OR live_refs ? (ref_value #>> '{}') THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_obsolete_ref');
        END IF;
    END LOOP;

    FOR blob IN SELECT b FROM jsonb_array_elements(body -> 'blobs') AS b LOOP
        INSERT INTO public.workflow_encrypted_blobs (id, ref, hashed_user_id, kind, ciphertext, checksum, vault_key_ref, key_version, expires_at, created_at)
        VALUES (gen_random_uuid(), blob ->> 'ref', owner_key, blob ->> 'kind', blob ->> 'ciphertext', blob ->> 'checksum',
            CASE WHEN public.openmates_wfd_truthy(blob -> 'vault_key_ref') THEN blob ->> 'vault_key_ref' END,
            CASE WHEN public.openmates_wfd_truthy(blob -> 'key_version') THEN blob ->> 'key_version' END,
            CASE WHEN public.openmates_wfd_truthy(blob -> 'expires_at') THEN (blob ->> 'expires_at')::bigint END,
            (blob ->> 'created_at')::bigint);
    END LOOP;

    FOR i IN 0 .. write_count - 1 LOOP
        w := writes -> i;
        rec := w -> 'record';
        SELECT * INTO head FROM public.workflows WHERE workflow_id = w ->> 'workflow_id';
        -- Runs update these fields without changing the authoring version. Keep their latest values when a run and an edit overlap.
        IF FOUND THEN
            current_record := coalesce(public.openmates_workflow_json_text(head.record_json::jsonb), '{}'::jsonb);
            IF jsonb_typeof(current_record) <> 'object' THEN current_record := '{}'::jsonb; END IF;
            rec := rec || jsonb_build_object('last_run_id', head.last_run_id, 'last_run_status', head.last_run_status,
                'updated_at', greatest((rec ->> 'updated_at')::numeric, coalesce(head.updated_at, 0)));
            IF public.openmates_wfd_truthy(current_record -> 'encrypted_delivery_key_ref') THEN
                rec := rec || jsonb_build_object('encrypted_delivery_key_ref', current_record -> 'encrypted_delivery_key_ref');
            END IF;
        END IF;
        FOR version IN SELECT v FROM jsonb_array_elements(rec -> 'versions') AS v LOOP
            SELECT * INTO existing_version FROM public.workflow_versions WHERE version_id = version ->> 'id' LIMIT 1;
            IF FOUND THEN
                IF existing_version.workflow_id IS DISTINCT FROM w ->> 'workflow_id' OR existing_version.hashed_user_id IS DISTINCT FROM owner_key
                   OR existing_version.encrypted_graph_secrets IS DISTINCT FROM version ->> 'encrypted_graph_ref' THEN
                    PERFORM public.openmates_wfd_fail(409, 'version_conflict');
                END IF;
                IF jsonb_typeof(version -> 'pruned_at') IS NOT NULL AND jsonb_typeof(version -> 'pruned_at') <> 'null'
                   AND existing_version.pruned_at::text IS DISTINCT FROM version ->> 'pruned_at' THEN
                    UPDATE public.workflow_versions SET pruned_at = (version ->> 'pruned_at')::bigint WHERE id = existing_version.id;
                END IF;
            ELSE
                PERFORM public.openmates_wfd_insert('workflow_versions', jsonb_build_object(
                    'id', gen_random_uuid(), 'version_id', version -> 'id', 'workflow_id', w -> 'workflow_id', 'hashed_user_id', body -> 'owner_hash',
                    'version_number', CASE WHEN public.openmates_wfd_truthy(version -> 'version_number') THEN version -> 'version_number' ELSE '1'::jsonb END,
                    'graph_json', jsonb_build_object('encrypted_graph_ref', version -> 'encrypted_graph_ref'),
                    'graph_hash', version -> 'encrypted_graph_checksum', 'encrypted_graph_secrets', version -> 'encrypted_graph_ref',
                    'created_by_client', CASE WHEN public.openmates_wfd_truthy(version -> 'created_by_client') THEN version -> 'created_by_client'
                        WHEN public.openmates_wfd_truthy(rec -> 'source') THEN rec -> 'source' ELSE '"system"'::jsonb END,
                    'restored_from_version_id', public.openmates_wfa_or_null(version -> 'restored_from_version_id'),
                    'pruned_at', public.openmates_wfa_or_null(version -> 'pruned_at'),
                    'created_at', CASE WHEN public.openmates_wfd_truthy(version -> 'created_at') THEN version -> 'created_at' ELSE rec -> 'created_at' END));
            END IF;
        END LOOP;
        IF rec ->> 'status' = 'deleted' THEN PERFORM public.openmates_workflow_clear_state(w ->> 'workflow_id', owner_key); END IF;
        head_json := jsonb_build_object(
            'id', rec -> 'id', 'workflow_id', rec -> 'id', 'hashed_user_id', rec -> 'owner_hash',
            'hashed_team_id', public.openmates_wfa_or_null(rec -> 'hashed_team_id'),
            'encrypted_title', rec -> 'encrypted_title_ref', 'encrypted_description', public.openmates_wfa_or_null(rec -> 'encrypted_description_ref'),
            'encrypted_category', public.openmates_wfa_or_null(rec -> 'encrypted_category_ref'), 'encrypted_icon', public.openmates_wfa_or_null(rec -> 'encrypted_icon_ref'),
            'encrypted_slug', public.openmates_wfa_or_null(rec -> 'encrypted_slug'), 'slug_lookup_hash', public.openmates_wfa_or_null(rec -> 'slug_lookup_hash'),
            'status', rec -> 'status', 'enabled', public.openmates_wfd_truthy(rec -> 'enabled'),
            'lifecycle', CASE WHEN public.openmates_wfd_truthy(rec -> 'lifecycle') THEN rec -> 'lifecycle' ELSE '"persisted"'::jsonb END,
            'source', CASE WHEN public.openmates_wfd_truthy(rec -> 'source') THEN rec -> 'source' ELSE '"manual"'::jsonb END,
            'source_chat_id', public.openmates_wfa_or_null(rec -> 'source_chat_id'),
            'created_by_assistant', public.openmates_wfd_truthy(rec -> 'created_by_assistant'),
            'auto_delete_at', public.openmates_wfa_or_null(rec -> 'auto_delete_at'), 'kept_at', public.openmates_wfa_or_null(rec -> 'kept_at'),
            'version', rec -> 'version', 'current_version_id', rec -> 'current_version_id',
            'trigger_type', CASE WHEN public.openmates_wfd_truthy(rec -> 'trigger_type') THEN rec -> 'trigger_type'
                WHEN public.openmates_wfd_truthy(rec -> 'trigger_summary') THEN rec -> 'trigger_summary' ELSE 'null'::jsonb END,
            'trigger_summary', public.openmates_wfa_or_null(rec -> 'trigger_summary'), 'next_run_at', public.openmates_wfa_or_null(rec -> 'next_run_at'),
            'last_run_id', public.openmates_wfa_or_null(rec -> 'last_run_id'), 'last_run_status', public.openmates_wfa_or_null(rec -> 'last_run_status'),
            'run_content_retention', public.openmates_wfa_or_null(rec -> 'run_content_retention'),
            'deleted_at', CASE WHEN rec ->> 'status' = 'deleted' THEN rec -> 'updated_at' ELSE 'null'::jsonb END,
            'record_json', rec, 'created_at', rec -> 'created_at', 'updated_at', rec -> 'updated_at');
        IF head.id IS NOT NULL THEN
            PERFORM public.openmates_wfd_update('workflows', head.id, head_json - 'id');
        ELSE
            PERFORM public.openmates_wfd_insert('workflows', head_json);
        END IF;
        SELECT * INTO existing_trigger FROM public.workflow_triggers WHERE workflow_id = w ->> 'workflow_id' LIMIT 1 FOR UPDATE;
        IF FOUND AND existing_trigger.hashed_user_id IS DISTINCT FROM owner_key THEN PERFORM public.openmates_wfd_fail(409, 'trigger_conflict'); END IF;
        trigger_json := NULL;
        IF w -> 'trigger' IS DISTINCT FROM 'null'::jsonb THEN
            trig := w -> 'trigger';
            trigger_json := jsonb_build_object(
                'trigger_id', trig -> 'trigger_id', 'workflow_id', trig -> 'workflow_id', 'version_id', trig -> 'version_id',
                'hashed_user_id', trig -> 'owner_hash', 'owner_user_id', trig -> 'owner_user_id',
                'hashed_project_id', public.openmates_wfa_or_null(trig -> 'hashed_project_id'), 'trigger_type', trig -> 'trigger_type',
                'source', public.openmates_wfa_or_null(trig -> 'source'), 'event_type', public.openmates_wfa_or_null(trig -> 'event_type'),
                'encrypted_schedule_config_ref', public.openmates_wfa_or_null(trig -> 'encrypted_schedule_config_ref'),
                'encrypted_event_predicate_ref', public.openmates_wfa_or_null(trig -> 'encrypted_event_predicate_ref'),
                'encrypted_webhook_config_ref', public.openmates_wfa_or_null(trig -> 'encrypted_webhook_config_ref'),
                'encrypted_required_start_input_schema_ref', public.openmates_wfa_or_null(trig -> 'encrypted_required_start_input_schema_ref'),
                'enabled', public.openmates_wfd_truthy(trig -> 'enabled'), 'next_run_at', public.openmates_wfa_or_null(trig -> 'next_run_at'),
                'claim_status', public.openmates_wfa_or_null(trig -> 'claim_status'), 'claim_token_hash', public.openmates_wfa_or_null(trig -> 'claim_token_hash'),
                'claim_generation', CASE WHEN public.openmates_wfd_truthy(trig -> 'claim_generation') THEN trig -> 'claim_generation' ELSE '0'::jsonb END,
                'claimed_at', public.openmates_wfa_or_null(trig -> 'claimed_at'), 'claim_expires_at', public.openmates_wfa_or_null(trig -> 'claim_expires_at'),
                'created_at', trig -> 'created_at', 'updated_at', trig -> 'updated_at');
        END IF;
        IF existing_trigger.id IS NOT NULL THEN
            same_definition := trigger_json IS NOT NULL AND existing_trigger.version_id IS NOT DISTINCT FROM trigger_json ->> 'version_id'
                AND existing_trigger.trigger_type IS NOT DISTINCT FROM trigger_json ->> 'trigger_type'
                AND nullif(existing_trigger.encrypted_schedule_config_ref, '') IS NOT DISTINCT FROM trigger_json ->> 'encrypted_schedule_config_ref'
                AND nullif(existing_trigger.encrypted_event_predicate_ref, '') IS NOT DISTINCT FROM trigger_json ->> 'encrypted_event_predicate_ref'
                AND nullif(existing_trigger.encrypted_webhook_config_ref, '') IS NOT DISTINCT FROM trigger_json ->> 'encrypted_webhook_config_ref'
                AND nullif(existing_trigger.encrypted_required_start_input_schema_ref, '') IS NOT DISTINCT FROM trigger_json ->> 'encrypted_required_start_input_schema_ref';
            -- A claimed occurrence already has a pinned run; replacing its trigger would make the worker's claim token stale.
            IF existing_trigger.claim_status = 'claimed' AND NOT coalesce(same_definition, false) THEN
                PERFORM public.openmates_wfd_fail(409, 'trigger_claim_conflict');
            END IF;
            IF trigger_json IS NOT NULL THEN
                trigger_json := trigger_json || jsonb_build_object('claim_status', existing_trigger.claim_status,
                    'claim_token_hash', existing_trigger.claim_token_hash, 'claim_generation', existing_trigger.claim_generation,
                    'claimed_at', existing_trigger.claimed_at, 'claim_expires_at', existing_trigger.claim_expires_at);
                IF same_definition AND trigger_json ->> 'trigger_type' = 'schedule' THEN
                    explicitly_enabling := head.id IS NOT NULL AND NOT coalesce(head.enabled, false) AND public.openmates_wfd_truthy(rec -> 'enabled');
                    IF (trigger_json ->> 'enabled')::boolean AND NOT coalesce(existing_trigger.enabled, false) AND NOT explicitly_enabling THEN
                        trigger_json := trigger_json || '{"enabled": false}'::jsonb;
                    END IF;
                    IF NOT (trigger_json ->> 'enabled')::boolean THEN
                        trigger_json := trigger_json || '{"next_run_at": null}'::jsonb;
                    ELSIF coalesce(existing_trigger.enabled, false) AND NOT explicitly_enabling THEN
                        trigger_json := trigger_json || jsonb_build_object('next_run_at', existing_trigger.next_run_at);
                    END IF;
                END IF;
            END IF;
        END IF;
        IF trigger_json IS NOT NULL AND existing_trigger.id IS NOT NULL THEN
            PERFORM public.openmates_wfd_update('workflow_triggers', existing_trigger.id, trigger_json);
        ELSIF trigger_json IS NOT NULL THEN
            PERFORM public.openmates_wfd_insert('workflow_triggers', trigger_json || jsonb_build_object('id', gen_random_uuid()));
        ELSIF existing_trigger.id IS NOT NULL THEN
            DELETE FROM public.workflow_triggers WHERE id = existing_trigger.id;
        END IF;
    END LOOP;

    FOR mutation IN SELECT m FROM jsonb_array_elements(body -> 'mutations') AS m LOOP
        PERFORM public.openmates_wfd_insert('workflow_input_mutations', mutation);
    END LOOP;
    IF jsonb_array_length(obsolete) > 0 THEN
        DELETE FROM public.workflow_encrypted_blobs WHERE hashed_user_id = owner_key AND ref IN (SELECT jsonb_array_elements_text(obsolete));
    END IF;
    IF public.openmates_wfd_truthy(body -> 'undo_of_operation_id') THEN
        UPDATE public.workflow_input_mutations SET undone_at = now_ts WHERE operation_id = undo_key AND hashed_user_id = owner_key;
    END IF;
    PERFORM public.openmates_wfd_insert('workflow_authoring_operations', jsonb_build_object(
        'id', gen_random_uuid(), 'operation_id', body -> 'operation_id', 'hashed_user_id', body -> 'owner_hash',
        'request_hash', body -> 'request_hash', 'session_id', public.openmates_wfa_or_null(body -> 'session_id'),
        'undo_of_operation_id', public.openmates_wfa_or_null(body -> 'undo_of_operation_id'),
        'outcomes_json', body -> 'outcomes', 'created_at', now_ts));
    RETURN jsonb_build_object('operation_id', body -> 'operation_id', 'owner_hash', body -> 'owner_hash',
        'request_hash', body -> 'request_hash', 'outcomes', body -> 'outcomes');
END;
$commit$;

REVOKE ALL ON FUNCTION public.openmates_wfa_string(jsonb, integer), public.openmates_wfa_int(jsonb), public.openmates_wfa_or_null(jsonb),
    public.openmates_wfa_add_ref(jsonb, jsonb, jsonb), public.openmates_workflow_authoring_commit(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_workflow_authoring_commit(jsonb) TO om_data_workflow_authoring_write;
