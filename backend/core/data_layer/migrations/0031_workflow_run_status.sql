SET LOCAL search_path TO pg_catalog;

DO $workflow_run_status$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_workflow_run_status'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing workflow run status role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_workflow_run_status') IS NULL THEN
        CREATE ROLE om_data_workflow_run_status NOLOGIN NOINHERIT;
    END IF;
END;
$workflow_run_status$;

CREATE FUNCTION public.openmates_set_workflow_run_status(
    owner_hash text, target_workflow text, target_run text, run_status text, timestamp_seconds integer
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $run_status$
DECLARE
    head_id uuid;
    stored_record jsonb;
    previous_timestamp text;
    latest_timestamp integer;
BEGIN
    IF owner_hash IS NULL OR owner_hash !~ '^user_sha256:[0-9a-f]{64}$'
       OR coalesce(octet_length(target_workflow), 0) NOT BETWEEN 1 AND 255
       OR coalesce(octet_length(target_run), 0) NOT BETWEEN 1 AND 255
       OR coalesce(octet_length(run_status), 0) NOT BETWEEN 1 AND 64
       OR timestamp_seconds IS NULL OR timestamp_seconds < 0 THEN
        RAISE EXCEPTION 'Invalid workflow run status' USING ERRCODE = '22023';
    END IF;
    SELECT id, record_json::jsonb INTO head_id, stored_record FROM public.workflows
    WHERE workflow_id = target_workflow AND hashed_user_id = owner_hash
      AND status IS DISTINCT FROM 'deleted'
    FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;

    IF jsonb_typeof(stored_record) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'Invalid workflow head record';
    END IF;
    previous_timestamp := trim(stored_record ->> 'updated_at');
    latest_timestamp := greatest(timestamp_seconds, CASE
        WHEN previous_timestamp ~ '^[+-]?[0-9]+$' THEN previous_timestamp::numeric
        WHEN stored_record -> 'updated_at' = 'true'::jsonb THEN 1
        ELSE 0
    END);
    UPDATE public.workflows SET
        last_run_id = target_run,
        last_run_status = run_status,
        updated_at = latest_timestamp,
        record_json = stored_record || jsonb_build_object(
            'last_run_id', target_run, 'last_run_status', run_status, 'updated_at', latest_timestamp
        )
    WHERE id = head_id;
    RETURN true;
END;
$run_status$;
REVOKE ALL ON FUNCTION public.openmates_set_workflow_run_status(text, text, text, text, integer) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO om_data_workflow_run_status;
GRANT EXECUTE ON FUNCTION public.openmates_set_workflow_run_status(text, text, text, text, integer)
    TO om_data_workflow_run_status;
