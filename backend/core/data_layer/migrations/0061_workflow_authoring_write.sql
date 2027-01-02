SET LOCAL search_path TO pg_catalog;

DO $workflow_authoring_write$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_workflow_authoring_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing Workflow authoring write role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_workflow_authoring_write') IS NULL THEN
        CREATE ROLE om_data_workflow_authoring_write NOLOGIN NOINHERIT;
    END IF;
END;
$workflow_authoring_write$;

-- Authoring maintenance transactions mirror the Directus workflow-authoring-transaction
-- extension (operations.js): legacy head metadata, temporary/chat-embed purge and mutation pruning.
-- Blob references are deleted by name only; ciphertext is never read or reshaped.

CREATE FUNCTION public.openmates_workflow_json_text(value jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE STRICT
SET search_path = pg_catalog
AS $json_text$
    SELECT CASE WHEN jsonb_typeof(value) = 'string' THEN (value #>> '{}')::jsonb ELSE value END;
$json_text$;

CREATE FUNCTION public.openmates_workflow_truthy(value jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $truthy$
    SELECT CASE jsonb_typeof(value)
        WHEN 'boolean' THEN value = 'true'::jsonb
        WHEN 'number' THEN value <> '0'::jsonb
        WHEN 'string' THEN (value #>> '{}') <> ''
        WHEN 'null' THEN false
        WHEN NULL THEN false
        ELSE true END;
$truthy$;

CREATE FUNCTION public.openmates_workflow_clear_state(workflow_key text, owner_hash text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $clear$
DECLARE
    refs text[];
    delivery public.workflow_chat_deliveries%ROWTYPE;
    delivery_owner text := regexp_replace(owner_hash, '^user_sha256:', '');
BEGIN
    SELECT coalesce(array_agg(encrypted_ref), ARRAY[]::text[]) INTO refs FROM public.workflow_website_state
    WHERE workflow_id::text = workflow_key AND hashed_user_id = owner_hash;
    DELETE FROM public.workflow_website_state WHERE workflow_id::text = workflow_key AND hashed_user_id = owner_hash;
    IF cardinality(refs) > 0 THEN
        DELETE FROM public.workflow_encrypted_blobs WHERE hashed_user_id = owner_hash AND ref = ANY (refs);
    END IF;
    -- Workflow deletion fences all its still-undelivered messages, including retries.
    FOR delivery IN SELECT * FROM public.workflow_chat_deliveries
        WHERE workflow_id::text = workflow_key AND hashed_user_id = delivery_owner LOOP
        IF coalesce(delivery.client_persisted_at, 0) = 0 AND delivery.status NOT IN ('acknowledged', 'cancelled', 'expired') THEN
            UPDATE public.workflow_chat_deliveries SET status = 'cancelled', encrypted_payload = '',
                claim_generation = coalesce(delivery.claim_generation, 0) + 1, claim_token_hash = NULL,
                revision = coalesce(delivery.revision, 0) + 1
            WHERE id = delivery.id;
        END IF;
    END LOOP;
END;
$clear$;

CREATE FUNCTION public.openmates_workflow_expire_outcomes(outcomes jsonb, workflow_key text) RETURNS jsonb
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog
AS $expire_outcomes$
    SELECT coalesce(jsonb_agg(
        CASE WHEN workflow_key IS NULL OR element ->> 'workflow_id' = workflow_key
             THEN element || '{"after_ref": null, "expired": true}'::jsonb ELSE element END
        ORDER BY position), '[]'::jsonb)
    FROM jsonb_array_elements(outcomes) WITH ORDINALITY AS entries(element, position);
$expire_outcomes$;

CREATE FUNCTION public.openmates_update_workflow_legacy_head(
    owner_hash text, workflow_key text, expected_version integer, candidate jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $legacy$
DECLARE
    head public.workflows%ROWTYPE;
    current_record jsonb;
    updated jsonb;
    field text;
    metadata text[] := ARRAY['binding_requirements', 'completed_binding_requirements', 'lifecycle',
                             'auto_delete_at', 'kept_at', 'status', 'enabled', 'updated_at'];
    content text[] := ARRAY['current_version_id', 'encrypted_graph_ref', 'encrypted_graph_checksum',
        'encrypted_title_ref', 'encrypted_title_checksum', 'encrypted_description_ref',
        'encrypted_description_checksum', 'encrypted_category_ref', 'encrypted_category_checksum',
        'encrypted_icon_ref', 'encrypted_icon_checksum', 'encrypted_slug', 'slug_lookup_hash'];
BEGIN
    IF owner_hash !~ '^user_sha256:[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_owner' USING ERRCODE = 'OM400'; END IF;
    IF nullif(workflow_key, '') IS NULL OR octet_length(workflow_key) > 255 OR expected_version IS NULL OR expected_version < 0 THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    IF expected_version < 1 THEN RAISE EXCEPTION 'invalid_version' USING ERRCODE = 'OM400'; END IF;
    IF jsonb_typeof(candidate) IS DISTINCT FROM 'object' THEN RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400'; END IF;
    IF candidate ->> 'id' IS DISTINCT FROM workflow_key OR candidate ->> 'owner_hash' IS DISTINCT FROM owner_hash THEN
        RAISE EXCEPTION 'invalid_owner' USING ERRCODE = 'OM400';
    END IF;
    SELECT * INTO head FROM public.workflows WHERE workflow_id = workflow_key FOR UPDATE;
    IF NOT FOUND OR head.hashed_user_id IS DISTINCT FROM owner_hash
       OR nullif(head.hashed_team_id, '') IS DISTINCT FROM nullif(candidate ->> 'hashed_team_id', '')
       OR head.version IS DISTINCT FROM expected_version THEN
        RAISE EXCEPTION 'head_conflict' USING ERRCODE = 'OM409';
    END IF;
    current_record := public.openmates_workflow_json_text(head.record_json::jsonb);
    IF current_record IS NULL OR jsonb_typeof(current_record) <> 'object' THEN
        RAISE EXCEPTION 'head_content_conflict' USING ERRCODE = 'OM409';
    END IF;
    FOREACH field IN ARRAY content LOOP
        IF (CASE WHEN public.openmates_workflow_truthy(current_record -> field) THEN current_record -> field END
           IS DISTINCT FROM CASE WHEN public.openmates_workflow_truthy(candidate -> field) THEN candidate -> field END) THEN
            RAISE EXCEPTION 'head_content_conflict' USING ERRCODE = 'OM409';
        END IF;
    END LOOP;
    updated := current_record;
    FOREACH field IN ARRAY metadata LOOP
        IF candidate ? field THEN updated := jsonb_set(updated, ARRAY[field], candidate -> field, true); END IF;
    END LOOP;
    updated := jsonb_set(updated, '{version}', to_jsonb(expected_version + 1), true);
    updated := jsonb_set(updated, '{updated_at}', to_jsonb(greatest(
        CASE WHEN jsonb_typeof(updated -> 'updated_at') = 'number' THEN (updated ->> 'updated_at')::numeric ELSE 0 END,
        coalesce(head.updated_at, 0))), true);
    UPDATE public.workflows SET
        status = updated ->> 'status', enabled = public.openmates_workflow_truthy(updated -> 'enabled'),
        lifecycle = coalesce(nullif(updated ->> 'lifecycle', ''), 'persisted'),
        auto_delete_at = CASE WHEN public.openmates_workflow_truthy(updated -> 'auto_delete_at') THEN (updated ->> 'auto_delete_at')::numeric END,
        kept_at = CASE WHEN public.openmates_workflow_truthy(updated -> 'kept_at') THEN (updated ->> 'kept_at')::numeric END,
        deleted_at = CASE WHEN updated ->> 'status' = 'deleted' THEN (updated ->> 'updated_at')::numeric END,
        version = expected_version + 1, updated_at = (updated ->> 'updated_at')::numeric,
        record_json = updated
    WHERE id = head.id;
    IF updated ->> 'status' = 'deleted' THEN PERFORM public.openmates_workflow_clear_state(workflow_key, owner_hash); END IF;
    RETURN jsonb_build_object('record', updated);
END;
$legacy$;

CREATE FUNCTION public.openmates_expire_workflow(
    owner_hash text, workflow_key text, expected_version integer, cutoff_seconds integer,
    team_hash text, source_chat text, chat_owned boolean
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $expire$
DECLARE
    head public.workflows%ROWTYPE;
    head_record jsonb;
    run public.workflow_runs%ROWTYPE;
    trigger public.workflow_triggers%ROWTYPE;
    mutation public.workflow_input_mutations%ROWTYPE;
    receipt public.workflow_authoring_operations%ROWTYPE;
    outcomes jsonb;
    operation_key text;
    refs text[] := ARRAY[]::text[];
    run_record jsonb;
    field text;
    version jsonb;
BEGIN
    IF owner_hash !~ '^user_sha256:[0-9a-f]{64}$' THEN RAISE EXCEPTION 'invalid_owner' USING ERRCODE = 'OM400'; END IF;
    IF nullif(workflow_key, '') IS NULL OR octet_length(workflow_key) > 255 OR expected_version IS NULL OR expected_version < 0
       OR cutoff_seconds IS NULL OR cutoff_seconds < 0 OR (chat_owned AND (nullif(source_chat, '') IS NULL OR octet_length(source_chat) > 255)) THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    SELECT * INTO head FROM public.workflows WHERE workflow_id = workflow_key FOR UPDATE;
    IF NOT FOUND OR head.hashed_user_id IS DISTINCT FROM owner_hash
       OR nullif(head.hashed_team_id, '') IS DISTINCT FROM nullif(team_hash, '')
       OR head.version IS DISTINCT FROM expected_version THEN
        RAISE EXCEPTION 'head_conflict' USING ERRCODE = 'OM409';
    END IF;
    head_record := public.openmates_workflow_json_text(head.record_json::jsonb);
    IF chat_owned THEN
        IF head_record IS NULL OR head_record ->> 'lifecycle' IS DISTINCT FROM 'chat_embed'
           OR head_record ->> 'source_chat_id' IS DISTINCT FROM source_chat
           OR jsonb_typeof(head_record -> 'auto_delete_at') IS DISTINCT FROM 'null'
           OR public.openmates_workflow_truthy(head_record -> 'enabled') OR nullif(head.hashed_team_id, '') IS NOT NULL THEN
            RAISE EXCEPTION 'chat_purge_conflict' USING ERRCODE = 'OM409';
        END IF;
    ELSIF head_record IS NULL OR head_record ->> 'lifecycle' IS DISTINCT FROM 'temporary'
          OR jsonb_typeof(head_record -> 'auto_delete_at') IS DISTINCT FROM 'number'
          OR (head_record ->> 'auto_delete_at')::numeric <> trunc((head_record ->> 'auto_delete_at')::numeric)
          OR (head_record ->> 'auto_delete_at')::numeric > cutoff_seconds THEN
        RAISE EXCEPTION 'expiration_conflict' USING ERRCODE = 'OM409';
    END IF;
    PERFORM 1 FROM public.workflow_triggers WHERE workflow_id = workflow_key FOR UPDATE;
    PERFORM 1 FROM public.workflow_runs WHERE workflow_id = workflow_key FOR UPDATE;
    PERFORM 1 FROM public.workflow_input_mutations
    WHERE target_type = 'workflow' AND target_id = workflow_key AND hashed_user_id = owner_hash FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.workflow_triggers WHERE workflow_id = workflow_key AND hashed_user_id IS DISTINCT FROM owner_hash)
       OR EXISTS (SELECT 1 FROM public.workflow_runs WHERE workflow_id = workflow_key AND hashed_user_id IS DISTINCT FROM owner_hash) THEN
        RAISE EXCEPTION 'owner_conflict' USING ERRCODE = 'OM409';
    END IF;
    FOREACH field IN ARRAY ARRAY['encrypted_title_ref', 'encrypted_description_ref', 'encrypted_category_ref',
                                 'encrypted_icon_ref', 'encrypted_graph_ref'] LOOP
        IF public.openmates_workflow_truthy(head_record -> field) THEN refs := refs || (head_record ->> field); END IF;
    END LOOP;
    IF chat_owned AND nullif(head.encrypted_delivery_key_ref, '') IS NOT NULL THEN refs := refs || head.encrypted_delivery_key_ref::text; END IF;
    IF jsonb_typeof(head_record -> 'versions') = 'array' THEN
        FOR version IN SELECT value FROM jsonb_array_elements(head_record -> 'versions') LOOP
            IF public.openmates_workflow_truthy(version -> 'encrypted_graph_ref') THEN refs := refs || (version ->> 'encrypted_graph_ref'); END IF;
        END LOOP;
    END IF;
    FOR trigger IN SELECT * FROM public.workflow_triggers WHERE workflow_id = workflow_key LOOP
        refs := refs || ARRAY(SELECT ref::text FROM unnest(ARRAY[trigger.encrypted_schedule_config_ref,
            trigger.encrypted_event_predicate_ref, trigger.encrypted_webhook_config_ref,
            trigger.encrypted_required_start_input_schema_ref]) AS ref WHERE nullif(ref, '') IS NOT NULL);
    END LOOP;
    FOR run IN SELECT * FROM public.workflow_runs WHERE workflow_id = workflow_key LOOP
        run_record := coalesce(public.openmates_workflow_json_text(run.record_json::jsonb), '{}'::jsonb);
        IF public.openmates_workflow_truthy(run_record -> 'encrypted_content_ref') THEN refs := refs || (run_record ->> 'encrypted_content_ref'); END IF;
        IF chat_owned THEN
            refs := refs || ARRAY(SELECT ref::text FROM unnest(ARRAY[run.encrypted_input, run.encrypted_invocation_ref,
                run.encrypted_output_summary]) AS ref WHERE ref LIKE 'vault://workflows/%');
        END IF;
    END LOOP;
    FOR mutation IN SELECT * FROM public.workflow_input_mutations
        WHERE target_type = 'workflow' AND target_id = workflow_key AND hashed_user_id = owner_hash LOOP
        refs := refs || ARRAY(SELECT ref::text FROM unnest(ARRAY[mutation.encrypted_before_ref, mutation.encrypted_after_ref]) AS ref
                              WHERE nullif(ref, '') IS NOT NULL);
    END LOOP;
    FOR operation_key IN SELECT DISTINCT operation_id FROM public.workflow_input_mutations
        WHERE target_type = 'workflow' AND target_id = workflow_key AND hashed_user_id = owner_hash
          AND nullif(operation_id, '') IS NOT NULL LOOP
        SELECT * INTO receipt FROM public.workflow_authoring_operations
        WHERE operation_id = operation_key AND hashed_user_id = owner_hash LIMIT 1 FOR UPDATE;
        IF NOT FOUND THEN CONTINUE; END IF;
        outcomes := public.openmates_workflow_json_text(receipt.outcomes_json::jsonb);
        IF jsonb_typeof(outcomes) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'receipt_conflict' USING ERRCODE = 'OM409'; END IF;
        UPDATE public.workflow_authoring_operations
        SET outcomes_json = public.openmates_workflow_expire_outcomes(outcomes, workflow_key) WHERE id = receipt.id;
    END LOOP;
    DELETE FROM public.workflow_input_mutations
    WHERE target_type = 'workflow' AND target_id = workflow_key AND hashed_user_id = owner_hash;
    DELETE FROM public.workflow_triggers WHERE workflow_id = workflow_key;
    PERFORM public.openmates_workflow_clear_state(workflow_key, owner_hash);
    IF chat_owned THEN
        DELETE FROM public.workflow_chat_deliveries
        WHERE workflow_id::text = workflow_key AND hashed_user_id = regexp_replace(owner_hash, '^user_sha256:', '');
        DELETE FROM public.workflow_delivery_history WHERE workflow_id::text = workflow_key AND hashed_user_id = owner_hash;
    END IF;
    DELETE FROM public.workflow_runs WHERE workflow_id = workflow_key;
    DELETE FROM public.workflow_versions WHERE workflow_id = workflow_key;
    DELETE FROM public.workflows WHERE id = head.id;
    IF cardinality(refs) > 0 THEN
        DELETE FROM public.workflow_encrypted_blobs WHERE hashed_user_id = owner_hash AND ref = ANY (refs);
    END IF;
    RETURN CASE WHEN chat_owned THEN jsonb_build_object('purged', true) ELSE jsonb_build_object('expired', true) END;
END;
$expire$;

CREATE FUNCTION public.openmates_prune_workflow_mutations(cutoff_seconds integer, owner_filter text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $prune$
DECLARE
    candidate record;
    receipt public.workflow_authoring_operations%ROWTYPE;
    seen text[] := ARRAY[]::text[];
    refs text[];
    row_count integer;
    pruned integer := 0;
    outcomes jsonb;
BEGIN
    IF cutoff_seconds IS NULL OR cutoff_seconds < 0 THEN RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400'; END IF;
    IF owner_filter IS NOT NULL AND owner_filter !~ '^user_sha256:[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'invalid_owner' USING ERRCODE = 'OM400';
    END IF;
    FOR candidate IN
        SELECT operation_id, hashed_user_id FROM (
            SELECT m.operation_id, m.hashed_user_id, m.created_at FROM public.workflow_input_mutations AS m
            WHERE m.created_at <= cutoff_seconds AND m.operation_id IS NOT NULL
              AND (owner_filter IS NULL OR m.hashed_user_id = owner_filter)
            ORDER BY m.created_at ASC LIMIT 100) AS page
        ORDER BY created_at ASC
    LOOP
        IF candidate.operation_id = ANY (seen) THEN CONTINUE; END IF;
        seen := seen || candidate.operation_id::text;
        SELECT * INTO receipt FROM public.workflow_authoring_operations
        WHERE operation_id = candidate.operation_id AND hashed_user_id = candidate.hashed_user_id LIMIT 1 FOR UPDATE;
        PERFORM 1 FROM public.workflow_input_mutations
        WHERE operation_id = candidate.operation_id AND hashed_user_id = candidate.hashed_user_id FOR UPDATE;
        SELECT count(*), coalesce(array_agg(DISTINCT ref) FILTER (WHERE ref IS NOT NULL AND ref <> ''), ARRAY[]::text[])
        INTO row_count, refs
        FROM (SELECT unnest(ARRAY[encrypted_before_ref, encrypted_after_ref]) AS ref, created_at
              FROM public.workflow_input_mutations
              WHERE operation_id = candidate.operation_id AND hashed_user_id = candidate.hashed_user_id) AS refs_source;
        SELECT count(*) INTO row_count FROM public.workflow_input_mutations
        WHERE operation_id = candidate.operation_id AND hashed_user_id = candidate.hashed_user_id;
        IF row_count = 0 OR EXISTS (
            SELECT 1 FROM public.workflow_input_mutations
            WHERE operation_id = candidate.operation_id AND hashed_user_id = candidate.hashed_user_id
              AND created_at > cutoff_seconds) THEN CONTINUE; END IF;
        IF receipt.id IS NOT NULL THEN
            outcomes := public.openmates_workflow_json_text(receipt.outcomes_json::jsonb);
            IF jsonb_typeof(outcomes) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'receipt_conflict' USING ERRCODE = 'OM409'; END IF;
            UPDATE public.workflow_authoring_operations
            SET outcomes_json = public.openmates_workflow_expire_outcomes(outcomes, NULL) WHERE id = receipt.id;
        END IF;
        DELETE FROM public.workflow_input_mutations
        WHERE operation_id = candidate.operation_id AND hashed_user_id = candidate.hashed_user_id;
        IF cardinality(refs) > 0 THEN
            DELETE FROM public.workflow_encrypted_blobs WHERE hashed_user_id = candidate.hashed_user_id AND ref = ANY (refs);
        END IF;
        pruned := pruned + row_count;
    END LOOP;
    RETURN jsonb_build_object('pruned', pruned);
END;
$prune$;

REVOKE ALL ON FUNCTION public.openmates_workflow_clear_state(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_update_workflow_legacy_head(text,text,integer,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_expire_workflow(text,text,integer,integer,text,text,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prune_workflow_mutations(integer,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_update_workflow_legacy_head(text,text,integer,jsonb) TO om_data_workflow_authoring_write;
GRANT EXECUTE ON FUNCTION public.openmates_expire_workflow(text,text,integer,integer,text,text,boolean) TO om_data_workflow_authoring_write;
GRANT EXECUTE ON FUNCTION public.openmates_prune_workflow_mutations(integer,text) TO om_data_workflow_authoring_write;
GRANT USAGE ON SCHEMA public TO om_data_workflow_authoring_write;
