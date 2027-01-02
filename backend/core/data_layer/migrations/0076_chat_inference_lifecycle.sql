SET LOCAL search_path TO pg_catalog;

DO $chat_inference_lifecycle$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_inference_lifecycle'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat inference lifecycle role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_inference_lifecycle') IS NULL THEN
        CREATE ROLE om_data_chat_inference_lifecycle NOLOGIN NOINHERIT;
    END IF;
END;
$chat_inference_lifecycle$;

-- Inference task state machine of the chat recovery transaction: claim, skill
-- pause/resume and failure. Ports claim_inference, pause_inference_for_skill,
-- resume_inference_for_skill and mark_inference_failed of the Directus
-- extension with the same row locks, checks, error codes and response fields.
-- Inputs are validated by the Rust route; a bad value here is an OM400 refusal.
CREATE FUNCTION public.openmates_chat_inference_lifecycle(operation text, body jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $lifecycle$
DECLARE
    started_at timestamptz := clock_timestamp();
    task_id uuid;
    delivery_id uuid;
    row_preflight public.chat_turn_preflights%ROWTYPE;
    row_outbox public.chat_inference_outbox%ROWTYPE;
    row_job_id uuid;
    step text;
    category text;
    turn uuid;
    seconds integer;
    previous_state text;
    bound boolean;
    expected_failure boolean;
BEGIN
    IF operation NOT IN ('claim_inference', 'pause_inference_for_skill',
                         'resume_inference_for_skill', 'mark_inference_failed')
       OR jsonb_typeof(body) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    IF body ->> 'inference_task_id' IS NULL
       OR body ->> 'inference_task_id' !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
        RAISE EXCEPTION 'invalid_task_id' USING ERRCODE = 'OM400';
    END IF;
    task_id := (body ->> 'inference_task_id')::uuid;

    IF operation = 'claim_inference' THEN
        bound := body ? 'expected_preflight_id';
        SELECT * INTO row_preflight FROM public.chat_turn_preflights
        WHERE inference_task_id = task_id LIMIT 1 FOR UPDATE;
        IF NOT FOUND OR row_preflight.deletion_invalidated_at IS NOT NULL THEN
            RAISE EXCEPTION 'inference_task_not_found' USING ERRCODE = 'OM404';
        END IF;
        IF bound AND (
            row_preflight.id::text IS DISTINCT FROM body ->> 'expected_preflight_id'
            OR row_preflight.chat_id::text IS DISTINCT FROM body ->> 'expected_chat_id'
            OR row_preflight.hashed_user_id IS DISTINCT FROM body ->> 'expected_owner_hash'
            OR row_preflight.turn_id::text IS DISTINCT FROM body ->> 'expected_turn_id'
            OR row_preflight.outbox_id::text IS DISTINCT FROM body ->> 'expected_outbox_id') THEN
            RAISE EXCEPTION 'inference_claim_scope_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF row_preflight.state IS NOT DISTINCT FROM 'ENQUEUED' THEN
            NULL;
        ELSIF row_preflight.state IN ('RUNNING', 'TERMINAL', 'FAILED', 'CONSUMED') THEN
            RETURN jsonb_build_object('inference_task_id', task_id, 'claimed', false,
                'state', row_preflight.state)
                || CASE WHEN row_preflight.state = 'FAILED'
                        THEN jsonb_build_object('failure_category', row_preflight.failure_category)
                        ELSE '{}'::jsonb END;
        ELSE
            RAISE EXCEPTION 'invalid_inference_state' USING ERRCODE = 'OM409';
        END IF;
        SELECT * INTO row_outbox FROM public.chat_inference_outbox
        WHERE id = row_preflight.outbox_id FOR UPDATE;
        IF NOT FOUND OR row_outbox.preflight_id IS DISTINCT FROM row_preflight.id
           OR row_outbox.inference_task_id IS DISTINCT FROM task_id THEN
            RAISE EXCEPTION 'outbox_identity_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF bound AND (row_outbox.chat_id::text IS DISTINCT FROM body ->> 'expected_chat_id'
                      OR row_outbox.turn_id::text IS DISTINCT FROM body ->> 'expected_turn_id'
                      OR row_outbox.hashed_user_id IS DISTINCT FROM body ->> 'expected_owner_hash') THEN
            RAISE EXCEPTION 'inference_claim_scope_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF row_outbox.state = 'HELD' THEN
            RETURN jsonb_build_object('inference_task_id', task_id, 'claimed', false, 'state', 'HELD');
        END IF;
        IF row_outbox.state NOT IN ('PENDING', 'DISPATCHED') THEN
            RETURN jsonb_build_object('inference_task_id', task_id, 'claimed', false,
                'state', row_outbox.state);
        END IF;
        IF row_preflight.expires_at <= started_at THEN
            UPDATE public.chat_turn_preflights
            SET state = 'FAILED', failed_at = started_at, failure_category = 'claim_expired',
                failure_alert_pending_at = started_at
            WHERE id = row_preflight.id AND state = 'ENQUEUED';
            UPDATE public.chat_inference_outbox
            SET state = 'FAILED', last_error_category = 'claim_expired'
            WHERE id = row_preflight.outbox_id;
            RETURN jsonb_build_object('inference_task_id', task_id, 'claimed', false,
                'state', 'FAILED', 'failure_category', 'claim_expired');
        END IF;
        UPDATE public.chat_turn_preflights
        SET state = 'RUNNING', running_at = started_at, async_current_delivery_task_id = task_id
        WHERE id = row_preflight.id AND state = 'ENQUEUED';
        IF NOT FOUND THEN
            RAISE EXCEPTION 'inference_claim_conflict' USING ERRCODE = 'OM409';
        END IF;
        RETURN jsonb_build_object('inference_task_id', task_id, 'claimed', true, 'state', 'RUNNING',
            'preflight_id', row_preflight.id, 'hashed_user_id', row_preflight.hashed_user_id,
            'chat_id', row_preflight.chat_id, 'turn_id', row_preflight.turn_id,
            'billing_identity', row_preflight.billing_identity, 'outbox_id', row_preflight.outbox_id);
    END IF;

    IF operation = 'pause_inference_for_skill' THEN
        delivery_id := (body ->> 'delivery_task_id')::uuid;
        step := body ->> 'step_id';
        seconds := (body ->> 'deadline_seconds')::integer;
        IF delivery_id IS NULL OR step IS NULL OR seconds IS NULL OR seconds < 1 OR seconds > 5400 THEN
            RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
        END IF;
        SELECT * INTO row_preflight FROM public.chat_turn_preflights
        WHERE inference_task_id = task_id LIMIT 1 FOR UPDATE;
        IF NOT FOUND OR row_preflight.deletion_invalidated_at IS NOT NULL
           OR row_preflight.state IS DISTINCT FROM 'RUNNING' THEN
            RAISE EXCEPTION 'inference_not_running' USING ERRCODE = 'OM409';
        END IF;
        IF coalesce(row_preflight.async_current_delivery_task_id, task_id) IS DISTINCT FROM delivery_id THEN
            RAISE EXCEPTION 'inference_delivery_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF row_preflight.async_pause_step_id IS NOT NULL AND row_preflight.async_pause_step_id <> '' THEN
            RETURN jsonb_build_object('paused', row_preflight.async_pause_step_id = step,
                'state', 'PAUSED', 'step_id', row_preflight.async_pause_step_id);
        END IF;
        UPDATE public.chat_turn_preflights
        SET async_pause_step_id = step,
            async_pause_deadline_at = started_at + make_interval(secs => seconds)
        WHERE id = row_preflight.id AND state = 'RUNNING';
        RETURN jsonb_build_object('paused', true, 'state', 'PAUSED', 'step_id', step);
    END IF;

    IF operation = 'resume_inference_for_skill' THEN
        delivery_id := (body ->> 'delivery_task_id')::uuid;
        step := body ->> 'step_id';
        IF delivery_id IS NULL OR step IS NULL THEN
            RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
        END IF;
        SELECT * INTO row_preflight FROM public.chat_turn_preflights
        WHERE inference_task_id = task_id LIMIT 1 FOR UPDATE;
        IF NOT FOUND OR row_preflight.deletion_invalidated_at IS NOT NULL
           OR row_preflight.state IS DISTINCT FROM 'RUNNING' THEN
            RETURN jsonb_build_object('claimed', false,
                'state', CASE WHEN FOUND AND row_preflight.state IS NOT NULL
                              AND row_preflight.state <> '' THEN row_preflight.state ELSE 'MISSING' END);
        END IF;
        IF row_preflight.async_pause_step_id IS DISTINCT FROM step THEN
            RETURN jsonb_build_object('claimed', false, 'state', 'STEP_MISMATCH');
        END IF;
        IF row_preflight.async_pause_deadline_at IS NULL OR row_preflight.async_pause_deadline_at <= started_at THEN
            RETURN jsonb_build_object('claimed', false, 'state', 'EXPIRED');
        END IF;
        UPDATE public.chat_turn_preflights
        SET async_pause_step_id = NULL, async_pause_deadline_at = NULL,
            async_current_delivery_task_id = delivery_id
        WHERE id = row_preflight.id AND state = 'RUNNING';
        RETURN jsonb_build_object('claimed', true, 'state', 'RUNNING', 'inference_task_id', task_id);
    END IF;

    -- mark_inference_failed
    category := body ->> 'failure_category';
    IF category IS NULL OR category !~ '^[a-z0-9][a-z0-9_:-]*$' OR octet_length(category) > 64 THEN
        RAISE EXCEPTION 'invalid_failure_category' USING ERRCODE = 'OM400';
    END IF;
    delivery_id := (body ->> 'delivery_task_id')::uuid;
    step := nullif(body ->> 'step_id', '');
    turn := (body ->> 'turn_id')::uuid;
    IF (CASE WHEN delivery_id IS NOT NULL THEN 1 ELSE 0 END
        + CASE WHEN step IS NOT NULL THEN 1 ELSE 0 END
        + CASE WHEN turn IS NOT NULL THEN 1 ELSE 0 END) > 1 THEN
        RAISE EXCEPTION 'conflicting_failure_authority' USING ERRCODE = 'OM400';
    END IF;
    expected_failure := category IN ('harmful_content', 'harmful_or_illegal_detected',
        'insufficient_credits', 'insufficient_team_credits', 'misuse_detected',
        'policy_rejection', 'user_cancelled');
    SELECT * INTO row_preflight FROM public.chat_turn_preflights
    WHERE inference_task_id = task_id LIMIT 1 FOR UPDATE;
    IF NOT FOUND OR row_preflight.deletion_invalidated_at IS NOT NULL THEN
        RAISE EXCEPTION 'inference_task_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF turn IS NOT NULL AND row_preflight.turn_id IS DISTINCT FROM turn THEN
        RETURN jsonb_build_object('inference_task_id', task_id, 'failed', false, 'state', 'TURN_MISMATCH');
    END IF;
    IF step IS NOT NULL AND row_preflight.async_pause_step_id IS DISTINCT FROM step THEN
        RETURN jsonb_build_object('inference_task_id', task_id, 'failed', false, 'state', 'STEP_MISMATCH');
    END IF;
    IF delivery_id IS NOT NULL AND (
        coalesce(row_preflight.async_current_delivery_task_id, task_id) IS DISTINCT FROM delivery_id
        OR (row_preflight.async_pause_step_id IS NOT NULL AND row_preflight.async_pause_step_id <> '')) THEN
        RETURN jsonb_build_object('inference_task_id', task_id, 'failed', false, 'state', 'DELIVERY_MISMATCH');
    END IF;
    SELECT id INTO row_job_id FROM public.chat_completion_recovery_jobs
    WHERE inference_task_id = task_id LIMIT 1;
    IF FOUND THEN
        previous_state := row_preflight.state;
        IF row_preflight.state = 'RUNNING'
           AND (row_preflight.async_pause_step_id IS NULL OR row_preflight.async_pause_step_id = '') THEN
            UPDATE public.chat_turn_preflights
            SET state = 'FAILED', failed_at = started_at, failure_category = category,
                failure_alert_pending_at = CASE WHEN expected_failure THEN NULL ELSE started_at END
            WHERE id = row_preflight.id AND state = 'RUNNING';
        END IF;
        RETURN jsonb_build_object('inference_task_id', task_id, 'failed', false,
            'state', previous_state, 'sealed_job_id', row_job_id);
    END IF;
    IF row_preflight.state = 'FAILED' THEN
        IF row_preflight.failure_category IS DISTINCT FROM category THEN
            RAISE EXCEPTION 'failure_category_mismatch' USING ERRCODE = 'OM409';
        END IF;
        RETURN jsonb_build_object('inference_task_id', task_id, 'failed', false, 'state', 'FAILED');
    END IF;
    IF row_preflight.state IN ('TERMINAL', 'CONSUMED') THEN
        RETURN jsonb_build_object('inference_task_id', task_id, 'failed', false, 'state', row_preflight.state);
    END IF;
    IF row_preflight.state IS NULL OR row_preflight.state NOT IN ('ENQUEUED', 'RUNNING') THEN
        RAISE EXCEPTION 'invalid_inference_state' USING ERRCODE = 'OM409';
    END IF;
    previous_state := row_preflight.state;
    UPDATE public.chat_turn_preflights
    SET state = 'FAILED', failed_at = started_at, failure_category = category,
        failure_alert_pending_at = CASE WHEN expected_failure THEN NULL ELSE started_at END
    WHERE id = row_preflight.id AND state = previous_state;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'inference_failure_conflict' USING ERRCODE = 'OM409';
    END IF;
    UPDATE public.chat_inference_outbox
    SET state = 'FAILED', last_error_category = category
    WHERE id = row_preflight.outbox_id;
    RETURN jsonb_build_object('inference_task_id', task_id, 'failed', true, 'state', 'FAILED');
END;
$lifecycle$;
REVOKE ALL ON FUNCTION public.openmates_chat_inference_lifecycle(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_chat_inference_lifecycle(text, jsonb)
    TO om_data_chat_inference_lifecycle;
GRANT USAGE ON SCHEMA public TO om_data_chat_inference_lifecycle;
