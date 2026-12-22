SET LOCAL search_path TO pg_catalog;

-- Run-owned delivery membership and website change state. Mirrors the Directus
-- workflow-runtime-transaction extension (delivery_history.js, website_changes.js) statement for
-- statement under the existing om_data_workflow_runtime role. Ciphertext columns are moved by
-- name only and never decoded; website blobs are stored and deleted as opaque text.

CREATE FUNCTION public.openmates_wfd_fail(status_code integer, code text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $fail$
BEGIN
    RAISE EXCEPTION '%', code USING ERRCODE = CASE status_code
        WHEN 400 THEN 'OM400' WHEN 403 THEN 'OM403' WHEN 404 THEN 'OM404' ELSE 'OM409' END;
END;
$fail$;

-- JavaScript truthiness of a JSON value; a missing key is falsy.
CREATE FUNCTION public.openmates_wfd_truthy(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $truthy$
    SELECT CASE WHEN value IS NULL THEN false ELSE CASE jsonb_typeof(value)
        WHEN 'boolean' THEN value = 'true'::jsonb
        WHEN 'number' THEN value <> '0'::jsonb
        WHEN 'string' THEN (value #>> '{}') <> ''
        WHEN 'null' THEN false
        ELSE true END END;
$truthy$;

-- Number.isInteger for a JSON value.
CREATE FUNCTION public.openmates_wfd_is_integer(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $is_integer$
    SELECT coalesce(jsonb_typeof(value) = 'number' AND (value #>> '{}')::numeric = trunc((value #>> '{}')::numeric), false);
$is_integer$;

-- Non-empty string no longer than max_length characters.
CREATE FUNCTION public.openmates_wfd_text_ok(value jsonb, max_length integer) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $text_ok$
    SELECT coalesce(jsonb_typeof(value) = 'string' AND char_length(value #>> '{}') BETWEEN 1 AND max_length, false);
$text_ok$;

-- RFC 4122 name-based uuid v5 over the DNS namespace, byte-identical to the extension's uuid5().
CREATE FUNCTION public.openmates_wfd_uuid5(name text) RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public
AS $uuid5$
DECLARE
    bytes bytea;
    hex text;
BEGIN
    bytes := substring(public.digest(decode('6ba7b8119dad11d180b400c04fd430c8', 'hex') || convert_to(name, 'UTF8'), 'sha1') FROM 1 FOR 16);
    bytes := set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 80);
    bytes := set_byte(bytes, 8, (get_byte(bytes, 8) & 63) | 128);
    hex := encode(bytes, 'hex');
    RETURN substr(hex, 1, 8) || '-' || substr(hex, 9, 4) || '-' || substr(hex, 13, 4) || '-' || substr(hex, 17, 4) || '-' || substr(hex, 21);
END;
$uuid5$;

CREATE FUNCTION public.openmates_wfd_sha256(value text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public
AS $sha$ SELECT encode(public.digest(value, 'sha256'), 'hex'); $sha$;

-- Insert a JSON object as one row; keys must be real columns, absent columns keep their defaults.
CREATE FUNCTION public.openmates_wfd_insert(table_name text, fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $insert$
DECLARE
    cols text;
BEGIN
    IF table_name NOT IN ('workflow_runs', 'workflow_chat_deliveries', 'workflow_website_state', 'workflows', 'workflow_versions',
                          'workflow_triggers', 'workflow_input_mutations', 'workflow_authoring_operations') THEN
        RAISE EXCEPTION 'transaction_failed';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(fields) AS key WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute AS a WHERE a.attrelid = ('public.' || table_name)::regclass
          AND a.attname = key AND a.attnum > 0 AND NOT a.attisdropped)) THEN
        RAISE EXCEPTION 'transaction_failed';
    END IF;
    SELECT string_agg(format('%I', key), ',') INTO cols FROM jsonb_object_keys(fields) AS key;
    EXECUTE format('INSERT INTO public.%1$I (%2$s) SELECT %2$s FROM jsonb_populate_record(NULL::public.%1$I, $1)',
                   table_name, cols) USING fields;
END;
$insert$;

-- Update the row with the given id from a JSON object of columns.
CREATE FUNCTION public.openmates_wfd_update(table_name text, row_id uuid, fields jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $update$
DECLARE
    cols text;
    selected text;
BEGIN
    IF table_name NOT IN ('workflow_runs', 'workflow_chat_deliveries', 'workflows', 'workflow_triggers', 'workflow_versions') THEN
        RAISE EXCEPTION 'transaction_failed';
    END IF;
    IF EXISTS (SELECT 1 FROM jsonb_object_keys(fields) AS key WHERE NOT EXISTS (
        SELECT 1 FROM pg_attribute AS a WHERE a.attrelid = ('public.' || table_name)::regclass
          AND a.attname = key AND a.attnum > 0 AND NOT a.attisdropped)) THEN
        RAISE EXCEPTION 'transaction_failed';
    END IF;
    SELECT string_agg(format('%I', key), ','), string_agg(format('r.%I', key), ',')
    INTO cols, selected FROM jsonb_object_keys(fields) AS key;
    IF cols IS NULL THEN RETURN; END IF;
    EXECUTE format('UPDATE public.%1$I AS t SET (%2$s) = (SELECT %3$s FROM jsonb_populate_record(NULL::public.%1$I, $1) AS r) WHERE t.id = $2',
                   table_name, cols, selected) USING fields, row_id;
END;
$update$;

-- Cancel still-undelivered chat messages that belong to website events being removed.
CREATE FUNCTION public.openmates_wfd_fence_website(workflow_key text, owner_key text, event_ids uuid[], now_ts bigint)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $fence$
DECLARE
    member record;
    delivery public.workflow_chat_deliveries%ROWTYPE;
    delivery_owner text := regexp_replace(owner_key, '^user_sha256:', '');
BEGIN
    IF coalesce(cardinality(event_ids), 0) = 0 THEN RETURN; END IF;
    FOR member IN SELECT DISTINCT h.delivery_id AS delivery_key FROM public.workflow_delivery_history AS h
        WHERE h.workflow_id = workflow_key::uuid AND h.hashed_user_id = owner_key AND h.change_id = ANY (event_ids) LOOP
        SELECT * INTO delivery FROM public.workflow_chat_deliveries AS d
        WHERE d.workflow_id = workflow_key::uuid AND d.hashed_user_id = delivery_owner AND d.delivery_id = member.delivery_key
        LIMIT 1;
        IF FOUND AND coalesce(delivery.client_persisted_at, 0) = 0
           AND coalesce(delivery.status, '') NOT IN ('acknowledged', 'cancelled', 'expired') THEN
            UPDATE public.workflow_chat_deliveries SET status = 'cancelled', cancelled_at = now_ts,
                encrypted_payload = '', claim_generation = coalesce(delivery.claim_generation, 0) + 1,
                claim_token_hash = NULL, revision = coalesce(delivery.revision, 0) + 1
            WHERE id = delivery.id;
            DELETE FROM public.workflow_delivery_history AS h
            WHERE h.workflow_id = workflow_key::uuid AND h.hashed_user_id = owner_key
              AND h.delivery_id = member.delivery_key AND h.status = 'reserved';
        END IF;
    END LOOP;
END;
$fence$;

CREATE FUNCTION public.openmates_workflow_delivery_history(body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $delivery$
#variable_conflict use_column
DECLARE
    now_ts bigint := floor(extract(epoch FROM statement_timestamp()));
    allowed_fields text[] := ARRAY['protocol_version','action','hashed_user_id','workflow_id','run_id','node_id',
        'delivery_id','destination_hash','candidates','expires_at','encrypted_key_ref','delivery','run','content_ref',
        'notification_owner_user_id'];
    action text := body ->> 'action';
    owner_key text := body ->> 'hashed_user_id';
    workflow_key text := body ->> 'workflow_id';
    delivery_owner text;
    wf public.workflows%ROWTYPE;
    key_ref text;
    persisted public.workflow_chat_deliveries%ROWTYPE;
    run_row public.workflow_runs%ROWTYPE;
    existing_run public.workflow_runs%ROWTYPE;
    record jsonb;
    row_json jsonb;
    run_key text;
    definition boolean;
    refs jsonb;
    item record;
    pending public.workflow_chat_deliveries%ROWTYPE;
    persisted_ids uuid[] := ARRAY[]::uuid[];
    candidate jsonb;
    fingerprints text[];
    seen text[] := ARRAY[]::text[];
    known text[];
    selected jsonb := '[]'::jsonb;
    event_row public.workflow_website_state%ROWTYPE;
    own jsonb;
    d jsonb;
    existing public.workflow_chat_deliveries%ROWTYPE;
    notify_owner text;
    notification_id text;
    metadata jsonb;
    message jsonb;
    embeds jsonb;
    embed jsonb;
    key_item jsonb;
    expected text[];
    members_count integer;
    hash_chat text;
    hash_embed text;
    chat public.chats%ROWTYPE;
    owner_chat public.chats%ROWTYPE;
    previous_embed public.embeds%ROWTYPE;
    existing_message public.messages%ROWTYPE;
    update_fields jsonb;
    website_member boolean;
BEGIN
    IF jsonb_typeof(body) IS DISTINCT FROM 'object' OR body -> 'protocol_version' IS DISTINCT FROM '1'::jsonb
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(body) AS k WHERE k <> ALL (allowed_fields)) THEN
        PERFORM public.openmates_wfd_fail(400, 'invalid_request');
    END IF;
    IF jsonb_typeof(body -> 'workflow_id') IS DISTINCT FROM 'string' OR jsonb_typeof(body -> 'hashed_user_id') IS DISTINCT FROM 'string' THEN
        PERFORM public.openmates_wfd_fail(400, 'invalid_owner');
    END IF;
    delivery_owner := regexp_replace(owner_key, '^user_sha256:', '');
    SELECT * INTO wf FROM public.workflows WHERE workflow_id = workflow_key AND hashed_user_id = owner_key FOR UPDATE;
    IF NOT FOUND OR wf.status = 'deleted' THEN PERFORM public.openmates_wfd_fail(404, 'workflow_not_found'); END IF;

    IF action = 'key' THEN
        key_ref := nullif(wf.encrypted_delivery_key_ref, '');
        IF key_ref IS NULL AND public.openmates_wfd_truthy(body -> 'encrypted_key_ref') THEN
            IF jsonb_typeof(body -> 'encrypted_key_ref') <> 'string'
               OR NOT starts_with(body ->> 'encrypted_key_ref', 'vault://workflows/delivery_identity_key/') THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_key_ref');
            END IF;
            IF NOT EXISTS (SELECT 1 FROM public.workflow_encrypted_blobs WHERE ref = body ->> 'encrypted_key_ref' AND hashed_user_id = owner_key) THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_key_ref');
            END IF;
            key_ref := body ->> 'encrypted_key_ref';
            UPDATE public.workflows SET encrypted_delivery_key_ref = key_ref WHERE id = wf.id;
        END IF;
        RETURN jsonb_build_object('encrypted_key_ref', to_jsonb(key_ref));
    END IF;

    IF action = 'release' THEN
        SELECT * INTO persisted FROM public.workflow_chat_deliveries
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = delivery_owner AND delivery_id = (body ->> 'delivery_id')::uuid LIMIT 1;
        IF FOUND AND coalesce(persisted.client_persisted_at, 0) <> 0 THEN RETURN jsonb_build_object('released', false); END IF;
        DELETE FROM public.workflow_delivery_history
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND delivery_id = (body ->> 'delivery_id')::uuid AND status = 'reserved';
        RETURN jsonb_build_object('released', true);
    END IF;

    IF action = 'prune_run_content' THEN
        IF NOT public.openmates_wfd_text_ok(body -> 'run_id', 2147483647) OR jsonb_typeof(body -> 'content_ref') IS DISTINCT FROM 'string'
           OR NOT starts_with(body ->> 'content_ref', 'vault://workflows/') THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_content_ref');
        END IF;
        SELECT * INTO existing_run FROM public.workflow_runs
        WHERE workflow_id = workflow_key AND hashed_user_id = owner_key AND run_id = body ->> 'run_id' FOR UPDATE;
        IF NOT FOUND OR existing_run.status NOT IN ('completed', 'failed', 'cancelled') THEN
            PERFORM public.openmates_wfd_fail(409, 'run_not_prunable');
        END IF;
        IF existing_run.encrypted_output_summary IS DISTINCT FROM body ->> 'content_ref' THEN
            RETURN jsonb_build_object('pruned', false);
        END IF;
        record := existing_run.record_json::jsonb;
        IF record IS NULL OR record ->> 'encrypted_content_ref' IS DISTINCT FROM body ->> 'content_ref' THEN
            PERFORM public.openmates_wfd_fail(409, 'run_content_mismatch');
        END IF;
        record := record || jsonb_build_object('content_available', false, 'content_storage', 'deleted',
            'content_expires_at', NULL, 'encrypted_content_ref', NULL, 'encrypted_content_checksum', NULL);
        UPDATE public.workflow_runs SET record_json = record, encrypted_output_summary = NULL, content_available = false,
            content_storage = 'deleted', content_expires_at = NULL WHERE id = existing_run.id;
        RETURN jsonb_build_object('pruned', true);
    END IF;

    IF action = 'save_run' THEN
        row_json := body -> 'run';
        IF jsonb_typeof(row_json) IS DISTINCT FROM 'object' OR row_json -> 'run_id' IS DISTINCT FROM body -> 'run_id'
           OR row_json -> 'workflow_id' IS DISTINCT FROM body -> 'workflow_id'
           OR row_json -> 'hashed_user_id' IS DISTINCT FROM body -> 'hashed_user_id' THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_run');
        END IF;
        run_key := body ->> 'run_id';
        SELECT * INTO existing_run FROM public.workflow_runs
        WHERE workflow_id = workflow_key AND hashed_user_id = owner_key AND run_id = run_key FOR UPDATE;
        IF FOUND AND existing_run.status = 'deleted' THEN PERFORM public.openmates_wfd_fail(409, 'run_deleted'); END IF;
        IF FOUND AND existing_run.status IN ('completed', 'failed', 'cancelled') THEN PERFORM public.openmates_wfd_fail(409, 'run_terminal'); END IF;
        -- A JSON text value in a json column is stored as the parsed document, as the driver did.
        IF jsonb_typeof(row_json -> 'record_json') = 'string' THEN
            row_json := jsonb_set(row_json, '{record_json}', (row_json #>> '{record_json}')::jsonb);
        END IF;
        IF jsonb_typeof(row_json -> 'cost_summary') = 'string' THEN
            row_json := jsonb_set(row_json, '{cost_summary}', (row_json #>> '{cost_summary}')::jsonb);
        END IF;
        IF FOUND AND coalesce(existing_run.encrypted_invocation_ref, '') <> '' THEN
            IF public.openmates_wfd_truthy(row_json -> 'encrypted_invocation_ref')
               AND row_json ->> 'encrypted_invocation_ref' <> existing_run.encrypted_invocation_ref THEN
                PERFORM public.openmates_wfd_fail(409, 'run_invocation_conflict');
            END IF;
            row_json := row_json || jsonb_build_object('encrypted_invocation_ref', existing_run.encrypted_invocation_ref,
                'invocation_hash', existing_run.invocation_hash,
                'record_json', CASE WHEN jsonb_typeof(row_json -> 'record_json') = 'object' THEN row_json -> 'record_json' ELSE '{}'::jsonb END
                    || jsonb_build_object('encrypted_invocation_ref', existing_run.encrypted_invocation_ref));
        END IF;
        -- Preserve a concurrent cancellation checkpoint, even if the worker has an older snapshot.
        IF FOUND AND existing_run.status = 'cancellation_requested' AND row_json ->> 'status' = 'running' THEN
            row_json := row_json || jsonb_build_object('status', 'cancellation_requested',
                'record_json', CASE WHEN jsonb_typeof(row_json -> 'record_json') = 'object' THEN row_json -> 'record_json' ELSE '{}'::jsonb END
                    || jsonb_build_object('status', 'cancellation_requested',
                                          'cancellation_requested_at', existing_run.cancellation_requested_at));
        END IF;
        IF FOUND THEN
            PERFORM public.openmates_wfd_update('workflow_runs', existing_run.id, row_json - 'id');
        ELSE
            PERFORM public.openmates_wfd_insert('workflow_runs', row_json);
        END IF;
        IF row_json ->> 'status' IN ('failed', 'cancelled') THEN
            FOR pending IN SELECT * FROM public.workflow_chat_deliveries
                WHERE workflow_id = workflow_key::uuid AND hashed_user_id = delivery_owner AND run_id = run_key::uuid
                  AND status IN ('delivery_pending', 'claimed') LOOP
                IF coalesce(pending.client_persisted_at, 0) <> 0 THEN
                    persisted_ids := persisted_ids || pending.delivery_id;
                ELSE
                    UPDATE public.workflow_chat_deliveries SET status = 'cancelled', cancelled_at = now_ts, encrypted_payload = '',
                        claim_generation = coalesce(pending.claim_generation, 0) + 1, claim_token_hash = NULL,
                        revision = coalesce(pending.revision, 0) + 1
                    WHERE id = pending.id;
                END IF;
            END LOOP;
            DELETE FROM public.workflow_delivery_history
            WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND run_id = run_key::uuid
              AND status = 'reserved' AND NOT (delivery_id = ANY (persisted_ids));
        END IF;
        RETURN jsonb_build_object('saved', true);
    END IF;

    run_key := CASE WHEN public.openmates_wfd_truthy(body -> 'run_id') THEN body ->> 'run_id' ELSE body #>> '{delivery,run_id}' END;
    definition := action = 'save_delivery' AND body #>> '{delivery,node_id}' = '__chat_definition__';
    IF run_key IS NOT NULL THEN
        SELECT * INTO run_row FROM public.workflow_runs WHERE workflow_id = workflow_key AND hashed_user_id = owner_key AND run_id = run_key;
    END IF;
    IF NOT definition AND (run_key IS NULL OR run_row.id IS NULL OR run_row.status = 'deleted') THEN
        PERFORM public.openmates_wfd_fail(409, 'run_deleted');
    END IF;

    IF action = 'delete_run' THEN
        refs := '[]'::jsonb;
        IF coalesce(run_row.encrypted_output_summary, '') <> '' THEN refs := refs || to_jsonb(run_row.encrypted_output_summary); END IF;
        SELECT refs || coalesce(jsonb_agg(to_jsonb(s.encrypted_ref)), '[]'::jsonb) INTO refs
        FROM public.workflow_website_state AS s WHERE s.workflow_id = workflow_key::uuid AND s.hashed_user_id = owner_key AND s.origin_run_id = run_key::uuid;
        PERFORM public.openmates_wfd_fence_website(workflow_key, owner_key,
            ARRAY(SELECT s.id FROM public.workflow_website_state AS s WHERE s.workflow_id = workflow_key::uuid
                  AND s.hashed_user_id = owner_key AND s.origin_run_id = run_key::uuid AND s.kind = 'event'), now_ts);
        DELETE FROM public.workflow_website_state WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND origin_run_id = run_key::uuid;
        UPDATE public.workflow_chat_deliveries SET status = 'cancelled', cancelled_at = now_ts,
            claim_generation = coalesce(claim_generation, 0) + 1, claim_token_hash = NULL, encrypted_payload = '',
            encrypted_chat_metadata = NULL, encrypted_message = NULL
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = delivery_owner AND run_id = run_key::uuid
          AND status IS DISTINCT FROM 'acknowledged';
        DELETE FROM public.workflow_delivery_history WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND run_id = run_key::uuid;
        -- A scrubbed ID tombstone fences stale workers; it contains no result memory.
        IF coalesce(run_row.encrypted_invocation_ref, '') <> '' THEN refs := refs || to_jsonb(run_row.encrypted_invocation_ref); END IF;
        UPDATE public.workflow_runs SET status = 'deleted', record_json = NULL, encrypted_input = NULL, encrypted_invocation_ref = NULL,
            invocation_hash = NULL, encrypted_output_summary = NULL, error_summary = NULL, cost_summary = NULL,
            content_available = false, content_storage = 'deleted' WHERE id = run_row.id;
        RETURN jsonb_build_object('run_id', run_key, 'status', 'deleted', 'content_refs', refs);
    END IF;

    IF action = 'reserve' THEN
        IF run_row.trigger_type = 'step_test' OR run_row.status IN ('cancellation_requested', 'cancelled', 'failed') THEN
            PERFORM public.openmates_wfd_fail(409, 'run_not_deliverable');
        END IF;
        IF jsonb_typeof(body -> 'delivery_id') IS DISTINCT FROM 'string' OR jsonb_typeof(body -> 'node_id') IS DISTINCT FROM 'string'
           OR coalesce(body ->> 'destination_hash', '') !~ '^[a-f0-9]{64}$' THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_delivery');
        END IF;
        IF jsonb_typeof(body -> 'candidates') IS DISTINCT FROM 'array' OR jsonb_array_length(body -> 'candidates') > 500
           OR NOT public.openmates_wfd_is_integer(body -> 'expires_at') OR (body ->> 'expires_at')::numeric <= now_ts THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_candidates');
        END IF;
        -- Pending expiry releases reservations. Delivered membership survives payload expiry.
        DELETE FROM public.workflow_delivery_history WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key
            AND status = 'reserved' AND expires_at <= now_ts;
        SELECT coalesce(jsonb_agg(candidate_index), '[]'::jsonb) INTO own FROM public.workflow_delivery_history
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND delivery_id = (body ->> 'delivery_id')::uuid;
        IF own <> '[]'::jsonb THEN RETURN jsonb_build_object('selected_indexes', own); END IF;
        SELECT coalesce(array_agg(c ->> 'fingerprint'), ARRAY[]::text[]) INTO fingerprints
        FROM jsonb_array_elements(body -> 'candidates') AS c WHERE jsonb_typeof(c -> 'fingerprint') = 'string';
        SELECT coalesce(array_agg(DISTINCT h.fingerprint), ARRAY[]::text[]) INTO known FROM public.workflow_delivery_history AS h
        WHERE h.workflow_id = workflow_key::uuid AND h.hashed_user_id = owner_key AND h.destination_hash = body ->> 'destination_hash'
          AND h.fingerprint = ANY (fingerprints) AND h.status IN ('reserved', 'delivered');
        FOR candidate IN SELECT c FROM jsonb_array_elements(body -> 'candidates') AS c LOOP
            IF jsonb_typeof(candidate) IS DISTINCT FROM 'object'
               OR EXISTS (SELECT 1 FROM jsonb_object_keys(candidate) AS k WHERE k <> ALL (ARRAY['index','fingerprint','only_new','membership_kind','change_id']))
               OR NOT public.openmates_wfd_is_integer(candidate -> 'index') OR (candidate ->> 'index')::numeric < 0
               OR coalesce(candidate ->> 'fingerprint', '') !~ '^[a-f0-9]{64}$'
               OR jsonb_typeof(candidate -> 'only_new') IS DISTINCT FROM 'boolean' THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_candidate');
            END IF;
            IF public.openmates_wfd_truthy(candidate -> 'membership_kind') AND candidate ->> 'membership_kind' IS DISTINCT FROM 'website_change' THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_membership_kind');
            END IF;
            IF candidate ->> 'membership_kind' = 'website_change' THEN
                IF run_row.version_id IS DISTINCT FROM wf.current_version_id THEN PERFORM public.openmates_wfd_fail(409, 'website_version_changed'); END IF;
                SELECT * INTO event_row FROM public.workflow_website_state
                WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND id = (candidate ->> 'change_id')::uuid AND kind = 'event';
                IF NOT FOUND THEN PERFORM public.openmates_wfd_fail(409, 'website_event_unavailable'); END IF;
                IF event_row.processing_run_id IS NOT NULL AND (event_row.processing_run_id::text IS DISTINCT FROM run_key
                   OR coalesce(event_row.processing_expires_at, 0) <= now_ts) THEN
                    PERFORM public.openmates_wfd_fail(409, 'website_event_lease_lost');
                END IF;
            ELSIF public.openmates_wfd_truthy(candidate -> 'change_id') THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_change_id');
            END IF;
            IF candidate ->> 'fingerprint' = ANY (seen) THEN CONTINUE; END IF;
            seen := seen || (candidate ->> 'fingerprint');
            IF (candidate ->> 'only_new')::boolean AND candidate ->> 'fingerprint' = ANY (known) THEN CONTINUE; END IF;
            selected := selected || (candidate -> 'index');
            INSERT INTO public.workflow_delivery_history (id, workflow_id, hashed_user_id, run_id, node_id, delivery_id,
                destination_hash, fingerprint, candidate_index, membership_kind, change_id, status, created_at, expires_at)
            VALUES (gen_random_uuid(), workflow_key::uuid, owner_key, run_key::uuid, body ->> 'node_id', (body ->> 'delivery_id')::uuid,
                body ->> 'destination_hash', candidate ->> 'fingerprint', (candidate ->> 'index')::integer,
                CASE WHEN public.openmates_wfd_truthy(candidate -> 'membership_kind') THEN candidate ->> 'membership_kind' ELSE 'result' END,
                CASE WHEN public.openmates_wfd_truthy(candidate -> 'change_id') THEN (candidate ->> 'change_id')::uuid END,
                'reserved', now_ts, (body ->> 'expires_at')::integer);
        END LOOP;
        RETURN jsonb_build_object('selected_indexes', selected);
    END IF;

    IF action = 'save_delivery' THEN
        d := body -> 'delivery';
        IF jsonb_typeof(d) IS DISTINCT FROM 'object'
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(d) AS k WHERE k <> ALL (ARRAY['delivery_id','hashed_user_id','workflow_id',
                'run_id','node_id','chat_id','message_id','encrypted_payload','status','revision','claim_generation','claim_token_hash',
                'claim_issued_at','claim_expires_at','claim_device_id','encrypted_chat_metadata','encrypted_message','client_persisted_at',
                'acknowledged_at','cancelled_at','expired_at','created_at','expires_at']))
           OR d -> 'workflow_id' IS DISTINCT FROM body -> 'workflow_id'
           OR d ->> 'hashed_user_id' IS DISTINCT FROM delivery_owner
           OR d ->> 'run_id' IS DISTINCT FROM run_key THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_delivery');
        END IF;
        IF definition THEN
            record := wf.record_json::jsonb;
            IF jsonb_typeof(record) = 'string' THEN
                BEGIN
                    record := (record #>> '{}')::jsonb;
                EXCEPTION WHEN invalid_text_representation THEN
                    PERFORM public.openmates_wfd_fail(409, 'definition_unavailable');
                END;
            END IF;
            SELECT * INTO owner_chat FROM public.chats WHERE id = (d ->> 'chat_id')::uuid AND hashed_user_id = delivery_owner;
            IF record IS NULL OR record ->> 'lifecycle' IS DISTINCT FROM 'chat_embed' OR record ->> 'source_chat_id' IS DISTINCT FROM d ->> 'chat_id'
               OR wf.status = 'deleted' OR owner_chat.id IS NULL OR coalesce(owner_chat.hashed_team_id, '') <> ''
               OR run_key IS NOT NULL OR jsonb_typeof(d -> 'expires_at') IS DISTINCT FROM 'null'
               OR d ->> 'delivery_id' IS DISTINCT FROM public.openmates_wfd_uuid5('openmates:workflow:' || workflow_key || ':definition-delivery')
               OR d ->> 'message_id' IS DISTINCT FROM public.openmates_wfd_uuid5('openmates:workflow:' || workflow_key || ':definition-message') THEN
                PERFORM public.openmates_wfd_fail(409, 'definition_unavailable');
            END IF;
        ELSIF NOT public.openmates_wfd_is_integer(d -> 'expires_at') OR (d ->> 'expires_at')::numeric <= 0 THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_delivery_expiry');
        END IF;
        SELECT * INTO existing FROM public.workflow_chat_deliveries
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = delivery_owner AND delivery_id = (d ->> 'delivery_id')::uuid LIMIT 1;
        -- Only the actual Send-message adapter supplies this internal admission.
        IF body ? 'notification_owner_user_id' THEN
            notify_owner := CASE WHEN jsonb_typeof(body -> 'notification_owner_user_id') = 'string' THEN body ->> 'notification_owner_user_id' END;
            IF coalesce(notify_owner, '') = '' OR public.openmates_wfd_sha256(notify_owner) IS DISTINCT FROM d ->> 'hashed_user_id'
               OR definition OR run_key IS NULL OR NOT public.openmates_wfd_truthy(d -> 'node_id') OR starts_with(d ->> 'node_id', '__')
               OR d ->> 'delivery_id' IS DISTINCT FROM public.openmates_wfd_uuid5('openmates:workflow:' || run_key || ':' || (d ->> 'node_id') || ':delivery')
               OR d ->> 'message_id' IS DISTINCT FROM public.openmates_wfd_uuid5('openmates:workflow:' || run_key || ':' || (d ->> 'node_id') || ':message') THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_notification_admission');
            END IF;
            notification_id := public.openmates_wfd_uuid5('openmates:chat-notification:' || notify_owner || ':' || (d ->> 'chat_id') || ':' || (d ->> 'message_id'));
            IF NOT EXISTS (SELECT 1 FROM public.workflow_chat_notifications WHERE id = notification_id::uuid) THEN
                INSERT INTO public.workflow_chat_notifications (id, owner_user_id, workflow_id, run_id, delivery_id, chat_id, message_id,
                    notification_id, event_state, push_state, email_state, created_at, updated_at)
                VALUES (notification_id::uuid, notify_owner::uuid, (d ->> 'workflow_id')::uuid, run_key::uuid, (d ->> 'delivery_id')::uuid,
                    (d ->> 'chat_id')::uuid, (d ->> 'message_id')::uuid, 'chat-message-' || notification_id, 'pending', 'pending', 'pending',
                    now_ts, now_ts);
            END IF;
        END IF;

        SELECT EXISTS (SELECT 1 FROM public.workflow_delivery_history WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key
            AND delivery_id = (d ->> 'delivery_id')::uuid AND membership_kind = 'website_change') INTO website_member;
        -- Already persisted owner ciphertext still needs its ACK. Unpersisted notifications from an obsolete definition must not cross the edit.
        IF website_member AND coalesce(existing.client_persisted_at, 0) = 0 AND run_row.version_id IS DISTINCT FROM wf.current_version_id THEN
            PERFORM public.openmates_wfd_fail(409, 'website_version_changed');
        END IF;
        IF public.openmates_wfd_truthy(d -> 'client_persisted_at') AND coalesce(existing.client_persisted_at, 0) = 0 THEN
            IF existing.id IS NULL OR existing.status IS DISTINCT FROM 'claimed' OR coalesce(existing.claim_expires_at, 0) <= now_ts THEN
                PERFORM public.openmates_wfd_fail(409, 'delivery_claim_expired');
            END IF;
            BEGIN
                metadata := (d ->> 'encrypted_chat_metadata')::jsonb;
                message := (d ->> 'encrypted_message')::jsonb;
            EXCEPTION WHEN invalid_text_representation OR untranslatable_character THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_client_ciphertext');
            END;
            IF jsonb_typeof(metadata) IS DISTINCT FROM 'object' OR jsonb_typeof(message) IS DISTINCT FROM 'object'
               OR EXISTS (SELECT 1 FROM jsonb_object_keys(metadata) AS k WHERE k <> ALL (ARRAY['encrypted_title','encrypted_category','encrypted_chat_key','created_at','messages_v','title_v']))
               OR EXISTS (SELECT 1 FROM jsonb_object_keys(message) AS k WHERE k <> ALL (ARRAY['role','encrypted_content','encrypted_category','created_at','embeds']))
               OR message ->> 'role' IS DISTINCT FROM 'assistant'
               OR NOT public.openmates_wfd_text_ok(metadata -> 'encrypted_title', 4000000)
               OR NOT public.openmates_wfd_text_ok(metadata -> 'encrypted_category', 4000000)
               OR NOT public.openmates_wfd_text_ok(metadata -> 'encrypted_chat_key', 4000000)
               OR NOT public.openmates_wfd_text_ok(message -> 'encrypted_content', 4000000) THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_client_ciphertext');
            END IF;
            embeds := CASE WHEN public.openmates_wfd_truthy(message -> 'embeds') THEN message -> 'embeds' ELSE '[]'::jsonb END;
            IF jsonb_typeof(embeds) <> 'array' OR jsonb_array_length(embeds) > 500 THEN PERFORM public.openmates_wfd_fail(400, 'invalid_client_embeds'); END IF;
            IF definition THEN
                expected := ARRAY[public.openmates_wfd_uuid5('openmates:workflow:' || workflow_key || ':definition')];
            ELSE
                SELECT coalesce(array_agg(DISTINCT public.openmates_wfd_uuid5((d ->> 'delivery_id') || ':embed:' || h.fingerprint)), ARRAY[]::text[])
                INTO expected FROM public.workflow_delivery_history AS h
                WHERE h.workflow_id = workflow_key::uuid AND h.hashed_user_id = owner_key AND h.delivery_id = (d ->> 'delivery_id')::uuid
                  AND h.membership_kind <> 'website_change';
            END IF;
            IF jsonb_array_length(embeds) <> cardinality(expected) THEN PERFORM public.openmates_wfd_fail(400, 'selected_embeds_required'); END IF;
            hash_chat := public.openmates_wfd_sha256(d ->> 'chat_id');
            FOR embed IN SELECT e FROM jsonb_array_elements(embeds) AS e LOOP
                IF jsonb_typeof(embed) IS DISTINCT FROM 'object'
                   OR EXISTS (SELECT 1 FROM jsonb_object_keys(embed) AS k WHERE k <> ALL (ARRAY['embed_id','encrypted_content','encrypted_type','encrypted_text_preview','embed_keys']))
                   OR NOT coalesce((embed ->> 'embed_id') = ANY (expected), false) THEN
                    PERFORM public.openmates_wfd_fail(400, 'invalid_client_embeds');
                END IF;
                expected := array_remove(expected, embed ->> 'embed_id');
                IF NOT public.openmates_wfd_text_ok(embed -> 'encrypted_content', 4000000) OR NOT public.openmates_wfd_text_ok(embed -> 'encrypted_type', 4000000)
                   OR NOT public.openmates_wfd_text_ok(embed -> 'encrypted_text_preview', 4000000) THEN
                    PERFORM public.openmates_wfd_fail(400, 'invalid_client_embeds');
                END IF;
                IF jsonb_typeof(embed -> 'embed_keys') IS DISTINCT FROM 'array' OR jsonb_array_length(embed -> 'embed_keys') <> 2
                   OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(embed -> 'embed_keys') AS k WHERE k ->> 'key_type' = 'master')
                   OR NOT EXISTS (SELECT 1 FROM jsonb_array_elements(embed -> 'embed_keys') AS k WHERE k ->> 'key_type' = 'chat') THEN
                    PERFORM public.openmates_wfd_fail(400, 'invalid_embed_keys');
                END IF;
                hash_embed := public.openmates_wfd_sha256(embed ->> 'embed_id');
                SELECT * INTO previous_embed FROM public.embeds WHERE embed_id = embed ->> 'embed_id' LIMIT 1;
                IF FOUND AND previous_embed.hashed_user_id IS DISTINCT FROM delivery_owner THEN PERFORM public.openmates_wfd_fail(409, 'embed_conflict'); END IF;
                IF NOT FOUND THEN
                    INSERT INTO public.embeds (id, embed_id, hashed_embed_id, hashed_chat_id, hashed_message_id, hashed_user_id,
                        encrypted_content, encrypted_type, encrypted_text_preview, status, encryption_mode, created_at, updated_at)
                    VALUES (gen_random_uuid(), embed ->> 'embed_id', hash_embed, hash_chat, public.openmates_wfd_sha256(d ->> 'message_id'),
                        delivery_owner, embed ->> 'encrypted_content', embed ->> 'encrypted_type', embed ->> 'encrypted_text_preview',
                        'finished', 'client', now_ts, now_ts);
                    FOR key_item IN SELECT k FROM jsonb_array_elements(embed -> 'embed_keys') AS k LOOP
                        IF jsonb_typeof(key_item) IS DISTINCT FROM 'object'
                           OR EXISTS (SELECT 1 FROM jsonb_object_keys(key_item) AS k WHERE k <> ALL (ARRAY['key_type','encrypted_embed_key']))
                           OR NOT public.openmates_wfd_text_ok(key_item -> 'encrypted_embed_key', 2147483647) THEN
                            PERFORM public.openmates_wfd_fail(400, 'invalid_embed_keys');
                        END IF;
                        INSERT INTO public.embed_keys (id, hashed_embed_id, key_type, hashed_chat_id, encrypted_embed_key, hashed_user_id, created_at)
                        VALUES (gen_random_uuid(), hash_embed, key_item ->> 'key_type',
                            CASE WHEN key_item ->> 'key_type' = 'chat' THEN hash_chat END,
                            key_item ->> 'encrypted_embed_key', delivery_owner, now_ts);
                    END LOOP;
                END IF;
            END LOOP;
            SELECT * INTO chat FROM public.chats WHERE id = (d ->> 'chat_id')::uuid FOR UPDATE;
            IF FOUND AND (chat.hashed_user_id IS DISTINCT FROM delivery_owner OR coalesce(chat.hashed_team_id, '') <> '') THEN
                PERFORM public.openmates_wfd_fail(403, 'chat_not_owned');
            END IF;
            IF FOUND AND chat.encrypted_chat_key IS DISTINCT FROM metadata ->> 'encrypted_chat_key' THEN
                PERFORM public.openmates_wfd_fail(409, 'chat_key_resync_required');
            END IF;
            SELECT * INTO existing_message FROM public.messages WHERE client_message_id = d ->> 'message_id' LIMIT 1;
            IF FOUND AND existing_message.chat_id IS DISTINCT FROM d ->> 'chat_id' THEN PERFORM public.openmates_wfd_fail(409, 'message_conflict'); END IF;
            IF chat.id IS NULL THEN
                INSERT INTO public.chats (id, hashed_user_id, encrypted_title, encrypted_category, encrypted_chat_key, messages_v, title_v,
                    created_at, updated_at, last_edited_overall_timestamp, last_message_timestamp, unread_count)
                VALUES ((d ->> 'chat_id')::uuid, delivery_owner, metadata ->> 'encrypted_title', metadata ->> 'encrypted_category',
                    metadata ->> 'encrypted_chat_key', 1, 1, now_ts, now_ts, now_ts, now_ts, 1);
            ELSIF existing_message.id IS NULL THEN
                UPDATE public.chats SET messages_v = coalesce(chat.messages_v, 0) + 1, updated_at = now_ts,
                    last_edited_overall_timestamp = now_ts, last_message_timestamp = now_ts,
                    unread_count = coalesce(chat.unread_count, 0) + 1 WHERE id = chat.id;
            END IF;
            IF existing_message.id IS NULL THEN
                INSERT INTO public.messages (id, client_message_id, chat_id, hashed_user_id, role, encrypted_content, encrypted_category, created_at, updated_at)
                VALUES (gen_random_uuid(), d ->> 'message_id', d ->> 'chat_id', delivery_owner, 'assistant', message ->> 'encrypted_content',
                    metadata ->> 'encrypted_category', now_ts, now_ts);
            END IF;
        END IF;

        IF existing.id IS NULL THEN
            IF d ->> 'status' IS DISTINCT FROM 'delivery_pending' OR d -> 'revision' IS DISTINCT FROM '0'::jsonb THEN
                PERFORM public.openmates_wfd_fail(409, 'delivery_conflict');
            END IF;
            PERFORM public.openmates_wfd_insert('workflow_chat_deliveries', d || jsonb_build_object('revision', 1, 'id', gen_random_uuid()));
        ELSE
            -- Retrying delivery creation returns the original ciphertext and stable IDs.
            IF d -> 'revision' = '0'::jsonb AND d ->> 'status' = 'delivery_pending' THEN
                RETURN jsonb_build_object('delivery', to_jsonb(existing));
            END IF;
            IF NOT public.openmates_wfd_is_integer(d -> 'revision') OR coalesce(existing.revision, 0) <> (d ->> 'revision')::numeric THEN
                PERFORM public.openmates_wfd_fail(409, 'delivery_conflict');
            END IF;
            IF existing.status IN ('acknowledged', 'cancelled', 'expired', 'failed') AND d ->> 'status' IS DISTINCT FROM existing.status THEN
                PERFORM public.openmates_wfd_fail(409, 'delivery_terminal');
            END IF;
            IF d ->> 'chat_id' IS DISTINCT FROM existing.chat_id::text OR d ->> 'message_id' IS DISTINCT FROM existing.message_id::text
               OR d ->> 'node_id' IS DISTINCT FROM existing.node_id OR d ->> 'run_id' IS DISTINCT FROM existing.run_id::text
               OR nullif(d -> 'expires_at', 'null'::jsonb) IS DISTINCT FROM to_jsonb(existing.expires_at) THEN
                PERFORM public.openmates_wfd_fail(409, 'delivery_identity_conflict');
            END IF;
            IF d ->> 'status' = 'acknowledged' AND (coalesce(existing.client_persisted_at, 0) = 0
               OR nullif(d -> 'claim_generation', 'null'::jsonb) IS DISTINCT FROM to_jsonb(existing.claim_generation)
               OR d ->> 'claim_token_hash' IS DISTINCT FROM existing.claim_token_hash) THEN
                PERFORM public.openmates_wfd_fail(409, 'delivery_ack_not_persisted');
            END IF;
            IF d ->> 'status' = 'failed' AND (existing.status IS DISTINCT FROM 'claimed' OR coalesce(existing.client_persisted_at, 0) <> 0
               OR public.openmates_wfd_truthy(d -> 'client_persisted_at') OR d ->> 'encrypted_payload' IS DISTINCT FROM ''
               OR nullif(d -> 'claim_generation', 'null'::jsonb) IS DISTINCT FROM to_jsonb(existing.claim_generation)
               OR d ->> 'claim_token_hash' IS DISTINCT FROM existing.claim_token_hash
               OR d ->> 'claim_device_id' IS DISTINCT FROM existing.claim_device_id
               OR coalesce(existing.claim_token_hash, '') = '' OR coalesce(existing.claim_expires_at, 0) <= now_ts) THEN
                PERFORM public.openmates_wfd_fail(409, 'delivery_claim_expired');
            END IF;
            update_fields := d || jsonb_build_object('revision', (d ->> 'revision')::bigint + 1);
            IF d ->> 'status' = 'failed' THEN
                update_fields := update_fields || '{"claim_token_hash": null, "claim_issued_at": null, "claim_expires_at": null, "claim_device_id": null}'::jsonb;
            END IF;
            PERFORM public.openmates_wfd_update('workflow_chat_deliveries', existing.id, update_fields);
        END IF;
        -- Durable ciphertext proves this is no longer an undelivered reservation.
        IF public.openmates_wfd_truthy(d -> 'client_persisted_at') THEN
            UPDATE public.workflow_delivery_history SET expires_at = NULL WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key
                AND run_id = run_key::uuid AND delivery_id = (d ->> 'delivery_id')::uuid AND status = 'reserved';
        END IF;
        IF d ->> 'status' = 'acknowledged' THEN
            UPDATE public.workflow_delivery_history SET status = 'delivered', delivered_at = now_ts, expires_at = NULL
            WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND run_id = run_key::uuid
              AND delivery_id = (d ->> 'delivery_id')::uuid AND status = 'reserved';
        ELSIF d ->> 'status' IN ('cancelled', 'expired', 'failed') AND NOT public.openmates_wfd_truthy(d -> 'client_persisted_at') THEN
            DELETE FROM public.workflow_delivery_history WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key
                AND run_id = run_key::uuid AND delivery_id = (d ->> 'delivery_id')::uuid AND status = 'reserved';
        END IF;
        SELECT * INTO existing FROM public.workflow_chat_deliveries
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = delivery_owner AND delivery_id = (d ->> 'delivery_id')::uuid LIMIT 1;
        RETURN jsonb_build_object('delivery', to_jsonb(existing));
    END IF;
    PERFORM public.openmates_wfd_fail(400, 'unsupported_delivery_action');
    RETURN NULL;
END;
$delivery$;

CREATE FUNCTION public.openmates_wfd_save_blob(body jsonb, blob jsonb) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $blob$
BEGIN
    IF jsonb_typeof(blob) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(blob) AS k WHERE k <> ALL (ARRAY['ref','kind','hashed_user_id','ciphertext','checksum',
            'vault_key_ref','key_version','expires_at','created_at']))
       OR blob -> 'hashed_user_id' IS DISTINCT FROM body -> 'hashed_user_id' OR blob ->> 'kind' IS DISTINCT FROM 'website_state'
       OR jsonb_typeof(blob -> 'ref') IS DISTINCT FROM 'string' OR NOT starts_with(blob ->> 'ref', 'vault://workflows/website_state/')
       OR NOT public.openmates_wfd_text_ok(blob -> 'ciphertext', 8000000) OR jsonb_typeof(blob -> 'checksum') IS DISTINCT FROM 'string' THEN
        PERFORM public.openmates_wfd_fail(400, 'invalid_blob');
    END IF;
    IF EXISTS (SELECT 1 FROM public.workflow_encrypted_blobs WHERE ref = blob ->> 'ref') THEN
        PERFORM public.openmates_wfd_fail(409, 'blob_exists');
    END IF;
    INSERT INTO public.workflow_encrypted_blobs (id, ref, kind, hashed_user_id, ciphertext, checksum, vault_key_ref, key_version, expires_at, created_at)
    VALUES (gen_random_uuid(), blob ->> 'ref', blob ->> 'kind', blob ->> 'hashed_user_id', blob ->> 'ciphertext', blob ->> 'checksum',
        blob ->> 'vault_key_ref', blob ->> 'key_version', (blob ->> 'expires_at')::bigint, (blob ->> 'created_at')::bigint);
END;
$blob$;

CREATE FUNCTION public.openmates_wfd_remove_rows(workflow_key text, owner_key text, row_ids uuid[], now_ts bigint) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $remove$
BEGIN
    PERFORM public.openmates_wfd_fence_website(workflow_key, owner_key,
        ARRAY(SELECT s.id FROM public.workflow_website_state AS s WHERE s.workflow_id = workflow_key::uuid
              AND s.hashed_user_id = owner_key AND s.id = ANY (row_ids) AND s.kind = 'event'), now_ts);
    DELETE FROM public.workflow_encrypted_blobs WHERE hashed_user_id = owner_key AND ref IN (
        SELECT s.encrypted_ref FROM public.workflow_website_state AS s
        WHERE s.workflow_id = workflow_key::uuid AND s.hashed_user_id = owner_key AND s.id = ANY (row_ids));
    DELETE FROM public.workflow_website_state WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND id = ANY (row_ids);
END;
$remove$;

CREATE FUNCTION public.openmates_workflow_website_changes(body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $website$
#variable_conflict use_column
DECLARE
    now_ts bigint := floor(extract(epoch FROM statement_timestamp()));
    action text := body ->> 'action';
    owner_key text := body ->> 'hashed_user_id';
    workflow_key text := body ->> 'workflow_id';
    wf public.workflows%ROWTYPE;
    run_row public.workflow_runs%ROWTYPE;
    source_row public.workflow_website_state%ROWTYPE;
    previous public.workflow_website_state%ROWTYPE;
    event_row public.workflow_website_state%ROWTYPE;
    events jsonb;
    memberships jsonb;
    member record;
    member_run public.workflow_runs%ROWTYPE;
    refs jsonb;
    item jsonb;
    snapshot jsonb;
    removable uuid[];
    old_count integer;
    removed_count integer;
BEGIN
    IF jsonb_typeof(body) IS DISTINCT FROM 'object' OR body -> 'protocol_version' IS DISTINCT FROM '1'::jsonb
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(body) AS k WHERE k <> ALL (ARRAY['protocol_version','action','workflow_id','hashed_user_id',
            'run_id','version_id','source_id','expected_revision','rows','blobs','remove_ids','event_id','blob'])) THEN
        PERFORM public.openmates_wfd_fail(400, 'invalid_request');
    END IF;
    IF NOT (public.openmates_wfd_text_ok(body -> 'workflow_id', 128) AND public.openmates_wfd_text_ok(body -> 'hashed_user_id', 128)
            AND public.openmates_wfd_text_ok(body -> 'run_id', 128) AND public.openmates_wfd_text_ok(body -> 'version_id', 128)) THEN
        PERFORM public.openmates_wfd_fail(400, 'invalid_owner');
    END IF;
    SELECT * INTO wf FROM public.workflows WHERE workflow_id = workflow_key AND hashed_user_id = owner_key FOR UPDATE;
    IF NOT FOUND OR wf.status = 'deleted' THEN PERFORM public.openmates_wfd_fail(404, 'workflow_not_found'); END IF;
    SELECT * INTO run_row FROM public.workflow_runs WHERE workflow_id = workflow_key AND hashed_user_id = owner_key AND run_id = body ->> 'run_id';
    IF NOT FOUND OR run_row.status IN ('deleted', 'cancelled', 'cancellation_requested', 'failed', 'completed') OR run_row.trigger_type = 'step_test' THEN
        PERFORM public.openmates_wfd_fail(409, 'run_not_writable');
    END IF;
    IF run_row.version_id IS DISTINCT FROM body ->> 'version_id' OR wf.current_version_id IS DISTINCT FROM body ->> 'version_id' THEN
        PERFORM public.openmates_wfd_fail(409, 'workflow_version_changed');
    END IF;

    IF action = 'read' THEN
        SELECT * INTO source_row FROM public.workflow_website_state
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND id = (body ->> 'source_id')::uuid AND kind = 'snapshot';
        SELECT coalesce(jsonb_agg(to_jsonb(e) ORDER BY e.created_at), '[]'::jsonb) INTO events FROM public.workflow_website_state AS e
        WHERE e.workflow_id = workflow_key::uuid AND e.hashed_user_id = owner_key AND e.source_id = (body ->> 'source_id')::uuid AND e.kind = 'event';
        FOR member IN SELECT h.change_id AS change_key, h.run_id AS run_ref FROM public.workflow_delivery_history AS h
            WHERE h.workflow_id = workflow_key::uuid AND h.hashed_user_id = owner_key AND h.status = 'reserved'
              AND h.change_id IN (SELECT e.id FROM public.workflow_website_state AS e WHERE e.workflow_id = workflow_key::uuid
                  AND e.hashed_user_id = owner_key AND e.source_id = (body ->> 'source_id')::uuid AND e.kind = 'event') LOOP
            SELECT * INTO member_run FROM public.workflow_runs WHERE workflow_id = workflow_key AND hashed_user_id = owner_key AND run_id = member.run_ref::text;
            IF FOUND AND member_run.version_id IS DISTINCT FROM body ->> 'version_id' THEN
                PERFORM public.openmates_wfd_fence_website(workflow_key, owner_key, ARRAY[member.change_key], now_ts);
            END IF;
        END LOOP;
        SELECT coalesce(jsonb_agg(to_jsonb(h)), '[]'::jsonb) INTO memberships FROM public.workflow_delivery_history AS h
        WHERE h.workflow_id = workflow_key::uuid AND h.hashed_user_id = owner_key AND h.change_id IN (
            SELECT e.id FROM public.workflow_website_state AS e WHERE e.workflow_id = workflow_key::uuid AND e.hashed_user_id = owner_key
              AND e.source_id = (body ->> 'source_id')::uuid AND e.kind = 'event');
        RETURN jsonb_build_object('source', CASE WHEN source_row.id IS NULL THEN 'null'::jsonb ELSE to_jsonb(source_row) END,
                                  'events', events, 'memberships', memberships);
    END IF;

    IF action = 'commit' THEN
        SELECT * INTO previous FROM public.workflow_website_state
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND id = (body ->> 'source_id')::uuid AND kind = 'snapshot';
        IF NOT public.openmates_wfd_is_integer(body -> 'expected_revision')
           OR coalesce(previous.revision, 0) <> (body ->> 'expected_revision')::numeric THEN
            RETURN jsonb_build_object('conflict', true);
        END IF;
        IF jsonb_typeof(body -> 'rows') IS DISTINCT FROM 'array' OR jsonb_array_length(body -> 'rows') NOT BETWEEN 1 AND 101
           OR jsonb_typeof(body -> 'blobs') IS DISTINCT FROM 'array' OR jsonb_array_length(body -> 'rows') <> jsonb_array_length(body -> 'blobs')
           OR jsonb_typeof(body -> 'remove_ids') IS DISTINCT FROM 'array' OR jsonb_array_length(body -> 'remove_ids') > 100 THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_rows');
        END IF;
        SELECT coalesce(jsonb_agg(DISTINCT coalesce(b -> 'ref', 'null'::jsonb)), '[]'::jsonb) INTO refs FROM jsonb_array_elements(body -> 'blobs') AS b;
        IF jsonb_array_length(refs) <> jsonb_array_length(body -> 'blobs') THEN PERFORM public.openmates_wfd_fail(400, 'invalid_blobs'); END IF;
        FOR item IN SELECT r FROM jsonb_array_elements(body -> 'rows') AS r LOOP
            IF jsonb_typeof(item) IS DISTINCT FROM 'object'
               OR EXISTS (SELECT 1 FROM jsonb_object_keys(item) AS k WHERE k <> ALL (ARRAY['id','workflow_id','hashed_user_id','source_id','origin_run_id',
                    'generation','created_at','observed_at','kind','consumer_key','revision','source_revision','encrypted_ref']))
               OR item -> 'workflow_id' IS DISTINCT FROM body -> 'workflow_id' OR item -> 'hashed_user_id' IS DISTINCT FROM body -> 'hashed_user_id'
               OR item -> 'source_id' IS DISTINCT FROM body -> 'source_id' OR item -> 'origin_run_id' IS DISTINCT FROM body -> 'run_id'
               OR NOT (refs @> jsonb_build_array(item -> 'encrypted_ref'))
               OR coalesce(item ->> 'generation', '') !~ '^[a-f0-9]{64}$' OR coalesce(item ->> 'kind', '') NOT IN ('snapshot', 'event')
               OR NOT public.openmates_wfd_is_integer(item -> 'revision') OR (item ->> 'revision')::numeric < 1
               OR (item ->> 'revision')::numeric > 9007199254740991 OR jsonb_typeof(item -> 'id') IS DISTINCT FROM 'string'
               OR (item ->> 'kind' = 'event' AND coalesce(item ->> 'consumer_key', '') !~ '^[a-f0-9]{64}$') THEN
                PERFORM public.openmates_wfd_fail(400, 'invalid_row');
            END IF;
        END LOOP;
        SELECT coalesce(jsonb_agg(r), '[]'::jsonb) INTO snapshot FROM jsonb_array_elements(body -> 'rows') AS r WHERE r ->> 'kind' = 'snapshot';
        IF jsonb_array_length(snapshot) <> 1 OR snapshot -> 0 -> 'id' IS DISTINCT FROM body -> 'source_id'
           OR (snapshot -> 0 ->> 'revision')::numeric <> (body ->> 'expected_revision')::numeric + 1 THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_snapshot');
        END IF;
        IF NOT public.openmates_wfd_is_integer(snapshot -> 0 -> 'observed_at') OR abs((snapshot -> 0 ->> 'observed_at')::numeric) > 9007199254740991 THEN
            PERFORM public.openmates_wfd_fail(400, 'invalid_observation');
        END IF;
        IF previous.id IS NOT NULL AND (snapshot -> 0 ->> 'observed_at')::numeric < coalesce(nullif(previous.observed_at::text, '')::numeric, 0) THEN
            PERFORM public.openmates_wfd_fail(409, 'website_stale_read');
        END IF;
        SELECT count(*), coalesce(array_agg(e.id) FILTER (WHERE e.id::text IN (SELECT jsonb_array_elements_text(body -> 'remove_ids'))), ARRAY[]::uuid[]),
               count(*) FILTER (WHERE e.id::text IN (SELECT jsonb_array_elements_text(body -> 'remove_ids')))
        INTO old_count, removable, removed_count FROM public.workflow_website_state AS e
        WHERE e.workflow_id = workflow_key::uuid AND e.hashed_user_id = owner_key AND e.source_id = (body ->> 'source_id')::uuid AND e.kind = 'event';
        IF old_count - removed_count + jsonb_array_length(body -> 'rows') - 1 > 100 THEN PERFORM public.openmates_wfd_fail(409, 'pending_limit'); END IF;
        IF previous.id IS NOT NULL THEN removable := removable || previous.id; END IF;
        PERFORM public.openmates_wfd_remove_rows(workflow_key, owner_key, removable, now_ts);
        FOR item IN SELECT b FROM jsonb_array_elements(body -> 'blobs') AS b LOOP
            PERFORM public.openmates_wfd_save_blob(body, item);
        END LOOP;
        FOR item IN SELECT r FROM jsonb_array_elements(body -> 'rows') AS r LOOP
            PERFORM public.openmates_wfd_insert('workflow_website_state', item);
        END LOOP;
        RETURN jsonb_build_object('committed', true);
    END IF;

    IF action = 'claim_event' THEN
        SELECT * INTO event_row FROM public.workflow_website_state
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND id = (body ->> 'event_id')::uuid AND kind = 'event';
        IF NOT FOUND THEN RETURN jsonb_build_object('claimed', false); END IF;
        IF event_row.processing_run_id IS NOT NULL THEN
            SELECT * INTO member_run FROM public.workflow_runs
            WHERE workflow_id = workflow_key AND hashed_user_id = owner_key AND run_id = event_row.processing_run_id::text;
        END IF;
        IF event_row.processing_run_id::text IS DISTINCT FROM body ->> 'run_id' AND coalesce(event_row.processing_expires_at, 0) > now_ts
           AND member_run.status IN ('running', 'queued') THEN
            RETURN jsonb_build_object('claimed', false);
        END IF;
        UPDATE public.workflow_website_state SET processing_run_id = (body ->> 'run_id')::uuid, processing_expires_at = now_ts + 300
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND id = event_row.id;
        RETURN jsonb_build_object('claimed', true);
    END IF;

    IF action = 'update_event' THEN
        SELECT * INTO event_row FROM public.workflow_website_state
        WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND id = (body ->> 'event_id')::uuid AND kind = 'event';
        IF NOT FOUND OR NOT public.openmates_wfd_is_integer(body -> 'expected_revision')
           OR event_row.revision IS DISTINCT FROM (body ->> 'expected_revision')::integer THEN
            RETURN jsonb_build_object('conflict', true);
        END IF;
        IF event_row.processing_run_id IS NOT NULL AND (event_row.processing_run_id::text IS DISTINCT FROM body ->> 'run_id'
           OR coalesce(event_row.processing_expires_at, 0) <= now_ts) THEN
            RETURN jsonb_build_object('conflict', true);
        END IF;
        IF public.openmates_wfd_truthy(body -> 'blob') THEN
            PERFORM public.openmates_wfd_save_blob(body, body -> 'blob');
            UPDATE public.workflow_website_state SET encrypted_ref = body -> 'blob' ->> 'ref', revision = event_row.revision + 1
            WHERE workflow_id = workflow_key::uuid AND hashed_user_id = owner_key AND id = event_row.id;
            DELETE FROM public.workflow_encrypted_blobs WHERE hashed_user_id = owner_key AND ref = event_row.encrypted_ref;
        ELSE
            PERFORM public.openmates_wfd_remove_rows(workflow_key, owner_key, ARRAY[event_row.id], now_ts);
        END IF;
        RETURN jsonb_build_object('updated', true);
    END IF;
    PERFORM public.openmates_wfd_fail(400, 'unsupported_website_action');
    RETURN NULL;
END;
$website$;

REVOKE ALL ON FUNCTION public.openmates_wfd_fail(integer, text), public.openmates_wfd_truthy(jsonb),
    public.openmates_wfd_is_integer(jsonb), public.openmates_wfd_text_ok(jsonb, integer), public.openmates_wfd_uuid5(text),
    public.openmates_wfd_sha256(text), public.openmates_wfd_insert(text, jsonb), public.openmates_wfd_update(text, uuid, jsonb),
    public.openmates_wfd_fence_website(text, text, uuid[], bigint), public.openmates_wfd_save_blob(jsonb, jsonb),
    public.openmates_wfd_remove_rows(text, text, uuid[], bigint), public.openmates_workflow_delivery_history(jsonb),
    public.openmates_workflow_website_changes(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_workflow_delivery_history(jsonb), public.openmates_workflow_website_changes(jsonb)
    TO om_data_workflow_runtime;
