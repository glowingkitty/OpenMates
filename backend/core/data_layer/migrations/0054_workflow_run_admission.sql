SET LOCAL search_path TO pg_catalog;

DO $workflow_run_admission$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_workflow_run_admission'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing Workflow admission role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_workflow_run_admission') IS NULL THEN
        CREATE ROLE om_data_workflow_run_admission NOLOGIN NOINHERIT;
    END IF;
END;
$workflow_run_admission$;

CREATE FUNCTION public.openmates_accept_workflow_run(
    workflow_key text, owner_hash text, trigger_kind text, request_key text,
    invocation_ref text, requested_invocation_hash text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $accept$
DECLARE
    workflow public.workflows%ROWTYPE;
    run public.workflow_runs%ROWTYPE;
    acceptance_key text;
    latest_version text;
    accepted boolean := false;
BEGIN
    IF workflow_key IS NULL OR owner_hash IS NULL OR request_key IS NULL
       OR trigger_kind IS NULL OR trigger_kind NOT IN ('manual', 'test') THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    IF (invocation_ref IS NULL) <> (requested_invocation_hash IS NULL)
       OR (invocation_ref IS NOT NULL AND (invocation_ref !~ '^vault://workflows/workflow_run_invocation/[a-f0-9-]{36}$'
                                           OR requested_invocation_hash !~ '^[a-f0-9]{64}$')) THEN
        RAISE EXCEPTION 'invalid_invocation' USING ERRCODE = 'OM400';
    END IF;
    acceptance_key := 'sha256:' || encode(public.digest(
        'manual:' || workflow_key || ':' || owner_hash || ':' || trigger_kind || ':' || request_key, 'sha256'), 'hex');
    SELECT * INTO workflow FROM public.workflows WHERE workflow_id = workflow_key AND hashed_user_id = owner_hash FOR UPDATE;
    IF NOT FOUND OR workflow.status = 'deleted' THEN
        RAISE EXCEPTION 'workflow_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF invocation_ref IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM public.workflow_encrypted_blobs
        WHERE ref = invocation_ref AND hashed_user_id = owner_hash AND kind = 'workflow_run_invocation'
    ) THEN RAISE EXCEPTION 'invocation_not_owned' USING ERRCODE = 'OM403'; END IF;

    SELECT * INTO run FROM public.workflow_runs WHERE acceptance_idempotency_key = acceptance_key;
    IF FOUND THEN
        IF nullif(run.invocation_hash, '') IS DISTINCT FROM requested_invocation_hash THEN
            RAISE EXCEPTION 'run_invocation_conflict' USING ERRCODE = 'OM409';
        END IF;
    ELSE
        latest_version := workflow.current_version_id;
        IF coalesce(octet_length(latest_version), 0) NOT BETWEEN 1 AND 255 THEN
            RAISE EXCEPTION 'workflow_version_required' USING ERRCODE = 'OM400';
        END IF;
        PERFORM 1 FROM public.workflow_versions
        WHERE version_id = latest_version AND workflow_id = workflow_key AND hashed_user_id = owner_hash FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'workflow_version_not_found' USING ERRCODE = 'OM409'; END IF;
        INSERT INTO public.workflow_runs (
            id, run_id, workflow_id, version_id, hashed_user_id, hashed_project_id, trigger_id,
            trigger_type, acceptance_idempotency_key, claim_token_hash, status, accepted_at,
            content_retention_mode, content_available, encrypted_invocation_ref, invocation_hash
        ) VALUES (gen_random_uuid(), gen_random_uuid(), workflow_key, latest_version, owner_hash, NULL, NULL,
                  trigger_kind, acceptance_key, NULL, 'queued', floor(extract(epoch FROM statement_timestamp())),
                  'last_5', false, invocation_ref, requested_invocation_hash) RETURNING * INTO run;
        accepted := true;
    END IF;
    RETURN jsonb_build_object('accepted', accepted, 'run_id', run.run_id, 'workflow_id', run.workflow_id,
                              'version_id', run.version_id, 'status', run.status);
END;
$accept$;
REVOKE ALL ON FUNCTION public.openmates_accept_workflow_run(text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_accept_workflow_run(text,text,text,text,text,text)
    TO om_data_workflow_run_admission;

CREATE FUNCTION public.openmates_start_accepted_workflow_run(
    workflow_key text, run_key text, owner_hash text, requested_timeout jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $start$
DECLARE
    run public.workflow_runs%ROWTYPE;
    current_time_seconds integer := floor(extract(epoch FROM statement_timestamp()));
    requested_reclaim integer := 1860;
    reclaim_after integer;
    recovered_generation integer;
    result jsonb;
BEGIN
    SELECT * INTO run FROM public.workflow_runs
    WHERE run_id = run_key AND workflow_id = workflow_key AND hashed_user_id = owner_hash FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'run_not_found' USING ERRCODE = 'OM404'; END IF;
    IF coalesce(run.trigger_type, '') NOT IN ('manual', 'test') THEN
        RAISE EXCEPTION 'run_requires_trigger_claim' USING ERRCODE = 'OM409';
    END IF;
    IF requested_timeout IS NOT NULL THEN
        IF jsonb_typeof(requested_timeout) IS DISTINCT FROM 'number' THEN
            RAISE EXCEPTION 'invalid_reclaim_timeout' USING ERRCODE = 'OM400';
        END IF;
        IF (requested_timeout #>> '{}')::numeric NOT BETWEEN 120 AND 14400
           OR trunc((requested_timeout #>> '{}')::numeric) <> (requested_timeout #>> '{}')::numeric THEN
            RAISE EXCEPTION 'invalid_reclaim_timeout' USING ERRCODE = 'OM400';
        END IF;
        requested_reclaim := (requested_timeout #>> '{}')::numeric;
    END IF;
    reclaim_after := coalesce(nullif(run.reclaim_after_seconds, 0), requested_reclaim);
    IF requested_reclaim IS DISTINCT FROM reclaim_after THEN
        RAISE EXCEPTION 'reclaim_timeout_conflict' USING ERRCODE = 'OM409';
    END IF;
    result := jsonb_build_object('run_id', run.run_id, 'workflow_id', run.workflow_id, 'version_id', run.version_id);
    IF run.status = 'running' AND coalesce(run.started_at, 0)::bigint + reclaim_after <= current_time_seconds THEN
        recovered_generation := coalesce(run.manual_recovery_generation, 0) + 1;
        UPDATE public.workflow_runs SET started_at = current_time_seconds, manual_recovery_generation = recovered_generation,
            last_recovered_at = current_time_seconds
        WHERE run_id = run_key AND status = 'running' AND started_at IS NOT DISTINCT FROM run.started_at;
        IF NOT FOUND THEN RAISE EXCEPTION 'start_conflict' USING ERRCODE = 'OM409'; END IF;
        RETURN result || jsonb_build_object('started', true, 'recovered', true,
                                            'recovery_generation', recovered_generation, 'status', 'running');
    END IF;
    IF run.status IN ('running', 'cancellation_requested', 'cancelled', 'completed', 'failed') THEN
        RETURN result || jsonb_build_object('started', false, 'status', run.status);
    END IF;
    IF run.status IS DISTINCT FROM 'queued' THEN RAISE EXCEPTION 'run_not_startable' USING ERRCODE = 'OM409'; END IF;
    UPDATE public.workflow_runs SET status = 'running', started_at = current_time_seconds, reclaim_after_seconds = reclaim_after
    WHERE run_id = run_key AND status = 'queued';
    IF NOT FOUND THEN RAISE EXCEPTION 'start_conflict' USING ERRCODE = 'OM409'; END IF;
    RETURN result || jsonb_build_object('started', true, 'status', 'running');
END;
$start$;
REVOKE ALL ON FUNCTION public.openmates_start_accepted_workflow_run(text,text,text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_start_accepted_workflow_run(text,text,text,jsonb) TO om_data_workflow_run_admission;

CREATE FUNCTION public.openmates_request_workflow_run_cancellation(workflow_key text, run_key text, owner_hash text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $cancel$
DECLARE
    run public.workflow_runs%ROWTYPE;
    trigger public.workflow_triggers%ROWTYPE;
    current_time_seconds integer := floor(extract(epoch FROM statement_timestamp()));
    next_status text;
BEGIN
    SELECT * INTO run FROM public.workflow_runs
    WHERE run_id = run_key AND workflow_id = workflow_key AND hashed_user_id = owner_hash FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'run_not_found' USING ERRCODE = 'OM404'; END IF;
    IF run.status IN ('cancellation_requested', 'cancelled') THEN
        RETURN jsonb_build_object('run_id', run.run_id, 'status', run.status);
    END IF;
    IF coalesce(run.status, '') NOT IN ('queued', 'running', 'waiting') THEN
        RAISE EXCEPTION 'run_not_cancellable' USING ERRCODE = 'OM400';
    END IF;
    next_status := CASE WHEN run.status = 'queued' THEN 'cancelled' ELSE 'cancellation_requested' END;
    UPDATE public.workflow_runs SET status = next_status, cancellation_requested_at = current_time_seconds,
        cancelled_at = CASE WHEN run.status = 'queued' THEN current_time_seconds ELSE NULL END,
        cancelled_by_hash = owner_hash WHERE run_id = run_key AND status = run.status;
    IF NOT FOUND THEN RAISE EXCEPTION 'cancellation_conflict' USING ERRCODE = 'OM409'; END IF;
    IF run.status = 'queued' AND run.trigger_type = 'schedule' AND nullif(run.trigger_id, '') IS NOT NULL THEN
        SELECT * INTO trigger FROM public.workflow_triggers WHERE trigger_id = run.trigger_id FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'trigger_not_found' USING ERRCODE = 'OM404'; END IF;
        IF trigger.claim_token_hash IS NOT DISTINCT FROM run.claim_token_hash THEN
            UPDATE public.workflow_triggers SET claim_status = NULL, claim_token_hash = NULL,
                claimed_at = NULL, claim_expires_at = NULL
            WHERE trigger_id = run.trigger_id AND claim_generation IS NOT DISTINCT FROM trigger.claim_generation;
        END IF;
        RETURN jsonb_build_object('run_id', run.run_id, 'status', next_status,
                                  'trigger_id', run.trigger_id, 'requeue_scheduled_trigger', true);
    END IF;
    RETURN jsonb_build_object('run_id', run.run_id, 'status', next_status);
END;
$cancel$;
REVOKE ALL ON FUNCTION public.openmates_request_workflow_run_cancellation(text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_request_workflow_run_cancellation(text,text,text) TO om_data_workflow_run_admission;
GRANT USAGE ON SCHEMA public TO om_data_workflow_run_admission;
