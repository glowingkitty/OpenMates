SET LOCAL search_path TO pg_catalog;

DO $inference_dispatch_receipt$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_inference_dispatch_receipt'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing inference dispatch receipt role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_inference_dispatch_receipt') IS NULL THEN
        CREATE ROLE om_data_inference_dispatch_receipt NOLOGIN NOINHERIT;
    END IF;
END;
$inference_dispatch_receipt$;

-- A dispatcher can acknowledge a specific previously published job. It
-- cannot list outbox rows, read job payloads, release a hold or claim a task.
CREATE FUNCTION public.openmates_mark_inference_outbox_dispatched(outbox_id uuid, task_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $dispatch$
DECLARE
    outbox_state text;
    did_dispatch boolean := false;
BEGIN
    SELECT outbox.state INTO outbox_state
    FROM public.chat_inference_outbox AS outbox
    WHERE outbox.id = outbox_id AND outbox.inference_task_id = task_id
    FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'outbox_not_found'); END IF;
    IF outbox_state = 'PENDING' THEN
        UPDATE public.chat_inference_outbox AS outbox SET
            state = 'DISPATCHED',
            published_at = date_trunc('milliseconds', statement_timestamp()),
            attempts = outbox.attempts + 1
        WHERE outbox.id = outbox_id AND outbox.state = 'PENDING';
        IF NOT FOUND THEN RETURN jsonb_build_object('error', 'outbox_dispatch_conflict'); END IF;
        outbox_state := 'DISPATCHED';
        did_dispatch := true;
    ELSIF outbox_state IS NULL OR outbox_state NOT IN ('DISPATCHED', 'FAILED') THEN
        RETURN jsonb_build_object('error', 'invalid_outbox_state');
    END IF;
    RETURN jsonb_build_object(
        'outbox_id', outbox_id, 'inference_task_id', task_id, 'dispatched', did_dispatch, 'state', outbox_state
    );
END;
$dispatch$;
REVOKE ALL ON FUNCTION public.openmates_mark_inference_outbox_dispatched(uuid, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_mark_inference_outbox_dispatched(uuid, uuid)
    TO om_data_inference_dispatch_receipt;
GRANT USAGE ON SCHEMA public TO om_data_inference_dispatch_receipt;
