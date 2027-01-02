SET LOCAL search_path TO pg_catalog;

DO $workflow_runtime$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_workflow_runtime'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing Workflow runtime role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_workflow_runtime') IS NULL THEN
        CREATE ROLE om_data_workflow_runtime NOLOGIN NOINHERIT;
    END IF;
END;
$workflow_runtime$;

-- Scheduler and event-trigger transactions mirror the Directus
-- workflow-runtime-transaction extension (operations.js) statement for statement.
-- No ciphertext is read or reshaped; only claim hashes and status fields change.

CREATE FUNCTION public.openmates_list_due_workflow_triggers(current_seconds bigint, row_limit integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $list$
DECLARE
    trigger public.workflow_triggers%ROWTYPE;
    ids text[] := ARRAY[]::text[];
BEGIN
    IF current_seconds IS NULL OR current_seconds < 0 OR current_seconds > 2147483647 THEN
        RAISE EXCEPTION 'invalid_now' USING ERRCODE = 'OM400';
    END IF;
    IF row_limit IS NULL OR row_limit <= 0 OR row_limit > 500 THEN
        RAISE EXCEPTION 'invalid_limit' USING ERRCODE = 'OM400';
    END IF;
    FOR trigger IN
        SELECT * FROM public.workflow_triggers
        WHERE trigger_type = 'schedule' AND enabled = true AND next_run_at <= current_seconds
        ORDER BY next_run_at ASC, trigger_id ASC LIMIT row_limit
    LOOP
        IF trigger.claim_status = 'claimed' AND coalesce(trigger.claim_expires_at, 0) > current_seconds THEN
            CONTINUE;
        END IF;
        IF EXISTS (
            SELECT 1 FROM public.workflow_runs
            WHERE workflow_id = trigger.workflow_id AND trigger_id = trigger.trigger_id
              AND status IN ('queued', 'running', 'waiting', 'cancellation_requested')
        ) THEN CONTINUE; END IF;
        IF nullif(trigger.trigger_id, '') IS NOT NULL THEN ids := ids || trigger.trigger_id::text; END IF;
    END LOOP;
    RETURN jsonb_build_object('trigger_ids', to_jsonb(ids));
END;
$list$;

CREATE FUNCTION public.openmates_claim_due_workflow_trigger(trigger_key text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $claim$
DECLARE
    trigger public.workflow_triggers%ROWTYPE;
    run public.workflow_runs%ROWTYPE;
    existing public.workflow_runs%ROWTYPE;
    active public.workflow_runs%ROWTYPE;
    have_existing boolean;
    current_seconds bigint := floor(extract(epoch FROM statement_timestamp()));
    acceptance_key text;
    claim_token text;
    claim_hash text;
    next_generation integer;
BEGIN
    IF nullif(trigger_key, '') IS NULL OR octet_length(trigger_key) > 255 THEN
        RAISE EXCEPTION 'invalid_trigger_id' USING ERRCODE = 'OM400';
    END IF;
    SELECT * INTO trigger FROM public.workflow_triggers WHERE trigger_id = trigger_key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'trigger_not_found' USING ERRCODE = 'OM404'; END IF;
    IF trigger.trigger_type IS DISTINCT FROM 'schedule' OR NOT coalesce(trigger.enabled, false)
       OR trigger.next_run_at IS NULL OR trigger.next_run_at > current_seconds THEN
        RAISE EXCEPTION 'trigger_not_due' USING ERRCODE = 'OM409';
    END IF;
    IF nullif(trigger.encrypted_schedule_config_ref, '') IS NULL THEN
        RAISE EXCEPTION 'encrypted_schedule_required' USING ERRCODE = 'OM409';
    END IF;
    IF nullif(trigger.owner_user_id, '') IS NULL OR octet_length(trigger.owner_user_id) > 255 THEN
        RAISE EXCEPTION 'owner_reference_required' USING ERRCODE = 'OM400';
    END IF;
    acceptance_key := 'sha256:' || encode(public.digest(
        trigger.trigger_id || ':' || coalesce(trigger.version_id, 'undefined') || ':' || trigger.next_run_at::text,
        'sha256'), 'hex');
    SELECT * INTO existing FROM public.workflow_runs WHERE acceptance_idempotency_key = acceptance_key LIMIT 1;
    have_existing := FOUND;
    SELECT * INTO active FROM public.workflow_runs
    WHERE workflow_id = trigger.workflow_id AND trigger_id = trigger.trigger_id
      AND status IN ('queued', 'running', 'waiting', 'cancellation_requested') LIMIT 1;
    IF FOUND AND active.acceptance_idempotency_key IS DISTINCT FROM acceptance_key THEN
        RETURN jsonb_build_object('accepted', false, 'run_id', active.run_id, 'workflow_id', active.workflow_id,
                                  'version_id', active.version_id, 'hashed_user_id', active.hashed_user_id,
                                  'status', active.status);
    END IF;
    IF trigger.claim_status = 'claimed' AND coalesce(trigger.claim_expires_at, 0) > current_seconds THEN
        IF have_existing THEN
            RETURN jsonb_build_object('accepted', false, 'run_id', existing.run_id, 'workflow_id', existing.workflow_id,
                                      'version_id', existing.version_id, 'hashed_user_id', existing.hashed_user_id);
        END IF;
        RAISE EXCEPTION 'trigger_claimed' USING ERRCODE = 'OM409';
    END IF;
    IF have_existing AND existing.status = 'running' THEN
        RETURN jsonb_build_object('accepted', false, 'run_id', existing.run_id, 'workflow_id', existing.workflow_id,
                                  'version_id', existing.version_id, 'hashed_user_id', existing.hashed_user_id);
    END IF;
    claim_token := translate(rtrim(encode(public.gen_random_bytes(32), 'base64'), '='), '+/', '-_');
    claim_hash := encode(public.digest(claim_token, 'sha256'), 'hex');
    next_generation := coalesce(trigger.claim_generation, 0) + 1;
    IF have_existing THEN
        run := existing;
        UPDATE public.workflow_runs SET claim_token_hash = claim_hash
        WHERE run_id = existing.run_id AND status = 'queued';
    ELSE
        INSERT INTO public.workflow_runs (
            id, run_id, workflow_id, version_id, hashed_user_id, trigger_id, trigger_type, hashed_project_id,
            acceptance_idempotency_key, claim_token_hash, status, accepted_at, content_retention_mode, content_available
        ) VALUES (gen_random_uuid(), gen_random_uuid(), trigger.workflow_id, trigger.version_id, trigger.hashed_user_id,
                  trigger.trigger_id, trigger.trigger_type, nullif(trigger.hashed_project_id, ''),
                  acceptance_key, claim_hash, 'queued', current_seconds, 'last_5', false)
        RETURNING * INTO run;
    END IF;
    UPDATE public.workflow_triggers SET claim_status = 'claimed', claim_token_hash = claim_hash,
        claim_generation = next_generation, claimed_at = current_seconds, claim_expires_at = current_seconds + 120
    WHERE trigger_id = trigger_key AND claim_generation IS NOT DISTINCT FROM trigger.claim_generation;
    IF NOT FOUND THEN RAISE EXCEPTION 'claim_conflict' USING ERRCODE = 'OM409'; END IF;
    RETURN jsonb_build_object('accepted', true, 'recovered', have_existing, 'run_id', run.run_id,
        'workflow_id', run.workflow_id, 'version_id', run.version_id, 'hashed_user_id', run.hashed_user_id,
        'owner_user_id', trigger.owner_user_id, 'encrypted_schedule_config_ref', trigger.encrypted_schedule_config_ref,
        'claim_token', claim_token, 'claim_generation', next_generation);
END;
$claim$;

CREATE FUNCTION public.openmates_start_claimed_workflow_run(
    trigger_key text, run_key text, generation integer, claim_token text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $start$
DECLARE
    trigger public.workflow_triggers%ROWTYPE;
    run public.workflow_runs%ROWTYPE;
    current_seconds bigint := floor(extract(epoch FROM statement_timestamp()));
    claim_hash text;
BEGIN
    IF nullif(trigger_key, '') IS NULL OR octet_length(trigger_key) > 255 THEN
        RAISE EXCEPTION 'invalid_trigger_id' USING ERRCODE = 'OM400';
    END IF;
    IF nullif(run_key, '') IS NULL OR octet_length(run_key) > 255 THEN
        RAISE EXCEPTION 'invalid_run_id' USING ERRCODE = 'OM400';
    END IF;
    IF generation IS NULL OR generation < 0 THEN RAISE EXCEPTION 'invalid_claim_generation' USING ERRCODE = 'OM400'; END IF;
    IF nullif(claim_token, '') IS NULL OR octet_length(claim_token) > 64 THEN
        RAISE EXCEPTION 'invalid_claim_token' USING ERRCODE = 'OM400';
    END IF;
    claim_hash := encode(public.digest(claim_token, 'sha256'), 'hex');
    SELECT * INTO trigger FROM public.workflow_triggers WHERE trigger_id = trigger_key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'trigger_not_found' USING ERRCODE = 'OM404'; END IF;
    IF NOT (trigger.claim_status = 'claimed' AND coalesce(trigger.claim_expires_at, 0) > current_seconds)
       OR trigger.claim_generation IS DISTINCT FROM generation OR trigger.claim_token_hash IS DISTINCT FROM claim_hash THEN
        RAISE EXCEPTION 'stale_claim' USING ERRCODE = 'OM409';
    END IF;
    SELECT * INTO run FROM public.workflow_runs WHERE run_id = run_key AND trigger_id = trigger_key FOR UPDATE;
    IF NOT FOUND THEN
        UPDATE public.workflow_triggers SET claim_status = NULL, claim_token_hash = NULL, claimed_at = NULL, claim_expires_at = NULL
        WHERE trigger_id = trigger_key AND claim_generation IS NOT DISTINCT FROM generation;
        RETURN jsonb_build_object('started', false, 'run_id', run_key, 'status', 'missing_run', 'stale_claim_released', true);
    END IF;
    IF run.status IN ('running', 'cancellation_requested', 'cancelled', 'completed', 'failed') THEN
        RETURN jsonb_build_object('started', false, 'run_id', run.run_id, 'workflow_id', run.workflow_id,
                                  'version_id', run.version_id, 'status', run.status);
    END IF;
    IF run.status IS DISTINCT FROM 'queued' OR run.claim_token_hash IS DISTINCT FROM claim_hash THEN
        RAISE EXCEPTION 'stale_claim' USING ERRCODE = 'OM409';
    END IF;
    UPDATE public.workflow_runs SET status = 'running', started_at = current_seconds
    WHERE run_id = run_key AND status = 'queued' AND claim_token_hash = claim_hash;
    IF NOT FOUND THEN RAISE EXCEPTION 'start_conflict' USING ERRCODE = 'OM409'; END IF;
    RETURN jsonb_build_object('started', true, 'run_id', run.run_id, 'workflow_id', run.workflow_id,
                              'version_id', run.version_id, 'encrypted_schedule_config_ref', trigger.encrypted_schedule_config_ref);
END;
$start$;

CREATE FUNCTION public.openmates_advance_claimed_workflow_trigger(
    trigger_key text, generation integer, claim_token text, next_run integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $advance$
DECLARE
    trigger public.workflow_triggers%ROWTYPE;
    current_seconds bigint := floor(extract(epoch FROM statement_timestamp()));
    completes boolean;
BEGIN
    IF nullif(trigger_key, '') IS NULL OR octet_length(trigger_key) > 255 THEN
        RAISE EXCEPTION 'invalid_trigger_id' USING ERRCODE = 'OM400';
    END IF;
    IF generation IS NULL OR generation < 0 THEN RAISE EXCEPTION 'invalid_claim_generation' USING ERRCODE = 'OM400'; END IF;
    IF nullif(claim_token, '') IS NULL OR octet_length(claim_token) > 64 THEN
        RAISE EXCEPTION 'invalid_claim_token' USING ERRCODE = 'OM400';
    END IF;
    IF next_run IS NULL OR next_run < 0 THEN RAISE EXCEPTION 'invalid_next_run_at' USING ERRCODE = 'OM400'; END IF;
    SELECT * INTO trigger FROM public.workflow_triggers WHERE trigger_id = trigger_key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'trigger_not_found' USING ERRCODE = 'OM404'; END IF;
    IF NOT (trigger.claim_status = 'claimed' AND coalesce(trigger.claim_expires_at, 0) > current_seconds)
       OR trigger.claim_generation IS DISTINCT FROM generation
       OR trigger.claim_token_hash IS DISTINCT FROM encode(public.digest(claim_token, 'sha256'), 'hex') THEN
        RAISE EXCEPTION 'stale_claim' USING ERRCODE = 'OM409';
    END IF;
    completes := next_run = 0;
    IF NOT completes AND next_run <= coalesce(trigger.next_run_at, 0) THEN
        RAISE EXCEPTION 'invalid_next_run_at' USING ERRCODE = 'OM409';
    END IF;
    UPDATE public.workflow_triggers SET
        next_run_at = CASE WHEN completes THEN NULL ELSE next_run END,
        enabled = CASE WHEN completes THEN false ELSE trigger.enabled END,
        claim_status = NULL, claim_token_hash = NULL, claimed_at = NULL, claim_expires_at = NULL
    WHERE trigger_id = trigger_key AND claim_generation IS NOT DISTINCT FROM generation;
    RETURN jsonb_build_object('trigger_id', trigger_key,
                              'next_run_at', CASE WHEN completes THEN NULL ELSE next_run END, 'completed', completes);
END;
$advance$;

CREATE FUNCTION public.openmates_accept_workflow_event_trigger(
    trigger_key text, event_key text, owner_hash text, project_hash text, event_source text, kind text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $event$
DECLARE
    trigger public.workflow_triggers%ROWTYPE;
    receipt public.workflow_event_receipts%ROWTYPE;
    existing public.workflow_runs%ROWTYPE;
    run public.workflow_runs%ROWTYPE;
    current_seconds bigint := floor(extract(epoch FROM statement_timestamp()));
    acceptance_key text;
BEGIN
    IF nullif(trigger_key, '') IS NULL OR octet_length(trigger_key) > 255 THEN RAISE EXCEPTION 'invalid_trigger_id' USING ERRCODE = 'OM400'; END IF;
    IF nullif(event_key, '') IS NULL OR octet_length(event_key) > 255 THEN RAISE EXCEPTION 'invalid_event_id' USING ERRCODE = 'OM400'; END IF;
    IF nullif(owner_hash, '') IS NULL OR octet_length(owner_hash) > 128 THEN RAISE EXCEPTION 'invalid_owner' USING ERRCODE = 'OM400'; END IF;
    IF nullif(project_hash, '') IS NULL OR octet_length(project_hash) > 128 THEN RAISE EXCEPTION 'invalid_project' USING ERRCODE = 'OM400'; END IF;
    IF nullif(event_source, '') IS NULL OR octet_length(event_source) > 64 THEN RAISE EXCEPTION 'invalid_source' USING ERRCODE = 'OM400'; END IF;
    IF nullif(kind, '') IS NULL OR octet_length(kind) > 128 THEN RAISE EXCEPTION 'invalid_event_type' USING ERRCODE = 'OM400'; END IF;
    SELECT * INTO trigger FROM public.workflow_triggers WHERE trigger_id = trigger_key FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'trigger_not_found' USING ERRCODE = 'OM404'; END IF;
    IF NOT coalesce(trigger.enabled, false) OR trigger.trigger_type IS DISTINCT FROM 'event'
       OR trigger.hashed_user_id IS DISTINCT FROM owner_hash OR trigger.hashed_project_id IS DISTINCT FROM project_hash
       OR trigger.source IS DISTINCT FROM event_source OR trigger.event_type IS DISTINCT FROM kind THEN
        RAISE EXCEPTION 'event_trigger_mismatch' USING ERRCODE = 'OM409';
    END IF;
    SELECT * INTO receipt FROM public.workflow_event_receipts
    WHERE trigger_id = trigger_key AND event_id = event_key LIMIT 1 FOR UPDATE;
    IF FOUND THEN
        RETURN jsonb_build_object('accepted', false, 'run_id', nullif(receipt.run_id, ''));
    END IF;
    acceptance_key := 'sha256:' || encode(public.digest(
        trigger.trigger_id || ':' || coalesce(trigger.version_id, 'undefined') || ':event:' || event_key, 'sha256'), 'hex');
    SELECT * INTO existing FROM public.workflow_runs WHERE acceptance_idempotency_key = acceptance_key LIMIT 1;
    IF FOUND THEN RETURN jsonb_build_object('accepted', false, 'run_id', existing.run_id); END IF;
    INSERT INTO public.workflow_runs (
        id, run_id, workflow_id, version_id, hashed_user_id, trigger_id, trigger_type, hashed_project_id,
        acceptance_idempotency_key, claim_token_hash, status, accepted_at, content_retention_mode, content_available
    ) VALUES (gen_random_uuid(), gen_random_uuid(), trigger.workflow_id, trigger.version_id, trigger.hashed_user_id,
              trigger.trigger_id, trigger.trigger_type, nullif(trigger.hashed_project_id, ''),
              acceptance_key, NULL, 'queued', current_seconds, 'last_5', false)
    RETURNING * INTO run;
    INSERT INTO public.workflow_event_receipts (
        id, trigger_id, event_id, hashed_user_id, source, event_type, dispatch_status, run_id, created_at
    ) VALUES (gen_random_uuid(), trigger_key, event_key, owner_hash, event_source, kind, 'accepted', run.run_id, current_seconds);
    RETURN jsonb_build_object('accepted', true, 'run_id', run.run_id, 'version_id', run.version_id);
END;
$event$;

CREATE FUNCTION public.openmates_reconcile_stale_workflow_state(
    current_seconds bigint, row_limit integer, queued_timeout integer, active_timeout integer, wait_default_timeout integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $reconcile$
DECLARE
    candidate_key text;
    run public.workflow_runs%ROWTYPE;
    delivery public.workflow_chat_deliveries%ROWTYPE;
    pending public.workflow_chat_deliveries%ROWTYPE;
    accepted_at_seconds bigint;
    started_at_seconds bigint;
    requested_at_seconds bigint;
    wait_expires bigint;
    wait_text text;
    due boolean;
    next_status text;
    reason text;
    owner_scope text;
    persisted_ids text[];
    finished text[] := ARRAY[]::text[];
    expired text[] := ARRAY[]::text[];
BEGIN
    IF current_seconds IS NULL OR current_seconds < 0 OR current_seconds > 2147483647 THEN
        RAISE EXCEPTION 'invalid_now' USING ERRCODE = 'OM400';
    END IF;
    IF row_limit IS NULL OR row_limit <= 0 OR row_limit > 500 OR coalesce(queued_timeout, 0) = 0
       OR coalesce(active_timeout, 0) = 0 OR coalesce(wait_default_timeout, 0) = 0 THEN
        RAISE EXCEPTION 'invalid_limit' USING ERRCODE = 'OM400';
    END IF;
    -- One ordered scan equals the extension's offset paging: rows are re-read under lock and terminal rows drop out.
    FOR candidate_key IN
        SELECT r.run_id FROM public.workflow_runs AS r
        WHERE r.status IN ('queued', 'running', 'waiting', 'cancellation_requested')
        ORDER BY r.accepted_at ASC, r.run_id ASC
    LOOP
        EXIT WHEN cardinality(finished) >= row_limit;
        SELECT * INTO run FROM public.workflow_runs WHERE run_id = candidate_key FOR UPDATE;
        IF NOT FOUND OR run.status NOT IN ('queued', 'running', 'waiting', 'cancellation_requested') THEN CONTINUE; END IF;
        accepted_at_seconds := coalesce(nullif(run.accepted_at, 0), nullif(run.started_at, 0), 0);
        started_at_seconds := coalesce(nullif(run.started_at, 0), accepted_at_seconds);
        requested_at_seconds := coalesce(nullif(run.cancellation_requested_at, 0), started_at_seconds);
        wait_text := run.record_json::jsonb ->> 'wait_expires_at';
        wait_expires := CASE WHEN wait_text ~ '^[0-9]+$' AND wait_text::numeric <> 0 THEN wait_text::bigint
                             ELSE started_at_seconds + wait_default_timeout END;
        due := CASE run.status
            WHEN 'queued' THEN accepted_at_seconds + queued_timeout <= current_seconds
            WHEN 'running' THEN started_at_seconds + CASE
                WHEN run.trigger_type IN ('manual', 'test')
                THEN greatest(active_timeout, coalesce(nullif(run.reclaim_after_seconds, 0), 1860) + 180)
                ELSE active_timeout END <= current_seconds
            WHEN 'waiting' THEN wait_expires <= current_seconds
            ELSE least(started_at_seconds + active_timeout, requested_at_seconds + queued_timeout) <= current_seconds
        END;
        IF NOT due THEN CONTINUE; END IF;
        next_status := CASE WHEN run.status = 'cancellation_requested' THEN 'cancelled' ELSE 'failed' END;
        reason := CASE
            WHEN next_status = 'cancelled' THEN 'Workflow cancellation completed after the worker stopped'
            WHEN run.status = 'waiting' THEN 'Workflow user response timed out'
            WHEN run.status = 'queued' THEN 'Workflow execution did not start in time'
            ELSE 'Workflow execution timed out' END;
        UPDATE public.workflow_runs SET status = next_status, finished_at = current_seconds, error_summary = reason,
            cancelled_at = CASE WHEN next_status = 'cancelled' THEN current_seconds ELSE run.cancelled_at END,
            record_json = CASE WHEN jsonb_typeof(run.record_json::jsonb) = 'object'
                THEN run.record_json::jsonb || jsonb_build_object('status', next_status, 'finished_at', current_seconds,
                                                                  'error_summary', reason, 'wait_expires_at', NULL)
                ELSE NULL END
        WHERE id = run.id;
        owner_scope := regexp_replace(coalesce(run.hashed_user_id, ''), '^user_sha256:', '');
        persisted_ids := ARRAY[]::text[];
        FOR pending IN
            SELECT * FROM public.workflow_chat_deliveries
            WHERE workflow_id::text = run.workflow_id AND run_id::text = run.run_id AND hashed_user_id = owner_scope
              AND status IN ('delivery_pending', 'claimed')
        LOOP
            IF coalesce(pending.client_persisted_at, 0) <> 0 THEN
                persisted_ids := persisted_ids || pending.delivery_id::text;
            ELSE
                UPDATE public.workflow_chat_deliveries SET status = 'cancelled', cancelled_at = current_seconds,
                    encrypted_payload = '', claim_generation = coalesce(pending.claim_generation, 0) + 1,
                    claim_token_hash = NULL, revision = coalesce(pending.revision, 0) + 1
                WHERE id = pending.id;
            END IF;
        END LOOP;
        DELETE FROM public.workflow_delivery_history
        WHERE workflow_id::text = run.workflow_id AND run_id::text = run.run_id AND hashed_user_id = run.hashed_user_id
          AND status = 'reserved' AND NOT (delivery_id::text = ANY (persisted_ids));
        finished := finished || run.run_id::text;
    END LOOP;
    FOR candidate_key IN
        SELECT d.delivery_id::text FROM public.workflow_chat_deliveries AS d
        WHERE d.status IN ('delivery_pending', 'claimed') AND d.expires_at <= current_seconds
        ORDER BY d.expires_at ASC, d.delivery_id ASC
    LOOP
        EXIT WHEN cardinality(expired) >= row_limit;
        SELECT * INTO delivery FROM public.workflow_chat_deliveries WHERE delivery_id::text = candidate_key LIMIT 1 FOR UPDATE;
        IF NOT FOUND OR delivery.status NOT IN ('delivery_pending', 'claimed')
           OR delivery.expires_at IS NULL OR delivery.expires_at > current_seconds THEN CONTINUE; END IF;
        IF coalesce(delivery.client_persisted_at, 0) <> 0 THEN
            IF nullif(delivery.encrypted_payload, '') IS NOT NULL THEN
                UPDATE public.workflow_chat_deliveries SET encrypted_payload = '' WHERE id = delivery.id;
            END IF;
            CONTINUE;
        END IF;
        UPDATE public.workflow_chat_deliveries SET status = 'expired', expired_at = current_seconds, encrypted_payload = '',
            claim_generation = coalesce(delivery.claim_generation, 0) + 1, claim_token_hash = NULL,
            claim_issued_at = NULL, claim_expires_at = NULL, claim_device_id = NULL,
            revision = coalesce(delivery.revision, 0) + 1
        WHERE id = delivery.id;
        DELETE FROM public.workflow_delivery_history WHERE delivery_id::text = delivery.delivery_id::text AND status = 'reserved';
        expired := expired || delivery.delivery_id::text;
    END LOOP;
    RETURN jsonb_build_object('finished_run_ids', to_jsonb(finished), 'expired_delivery_ids', to_jsonb(expired));
END;
$reconcile$;

REVOKE ALL ON FUNCTION public.openmates_list_due_workflow_triggers(bigint,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_claim_due_workflow_trigger(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_start_claimed_workflow_run(text,text,integer,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_advance_claimed_workflow_trigger(text,integer,text,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_accept_workflow_event_trigger(text,text,text,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_reconcile_stale_workflow_state(bigint,integer,integer,integer,integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_list_due_workflow_triggers(bigint,integer) TO om_data_workflow_runtime;
GRANT EXECUTE ON FUNCTION public.openmates_claim_due_workflow_trigger(text) TO om_data_workflow_runtime;
GRANT EXECUTE ON FUNCTION public.openmates_start_claimed_workflow_run(text,text,integer,text) TO om_data_workflow_runtime;
GRANT EXECUTE ON FUNCTION public.openmates_advance_claimed_workflow_trigger(text,integer,text,integer) TO om_data_workflow_runtime;
GRANT EXECUTE ON FUNCTION public.openmates_accept_workflow_event_trigger(text,text,text,text,text,text) TO om_data_workflow_runtime;
GRANT EXECUTE ON FUNCTION public.openmates_reconcile_stale_workflow_state(bigint,integer,integer,integer,integer) TO om_data_workflow_runtime;
GRANT USAGE ON SCHEMA public TO om_data_workflow_runtime;
