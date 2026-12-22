SET LOCAL search_path TO pg_catalog;

-- Recovery protocol control: cutover state read and the send pause switch.
-- Reproduces chat-recovery-transaction lockedProtocolState, protocolStateSnapshot,
-- validateLegacyState, getCutoverState and setSendsPaused. The protocol singleton
-- is serialised by the same advisory lock identity ('chat-recovery') as the extension.
-- A corrupt singleton raises cutover_state_corrupt (HTTP 500) as in the extension.

-- validLegacyAdmission for one lifecycle admission object.
CREATE FUNCTION public.openmates_rc_valid_admission(admission jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    keys text;
    ids jsonb;
    commitments jsonb;
BEGIN
    IF jsonb_typeof(admission) IS DISTINCT FROM 'object' THEN RETURN false; END IF;
    SELECT string_agg(k, ',' ORDER BY k COLLATE "C") INTO keys FROM jsonb_object_keys(admission) AS k;
    IF keys IS DISTINCT FROM 'actor_user_id,batch_commitment,batch_member_commitments,batch_message_ids,celery_task_id,chat_id,execution_claimed,first_message_id,hashed_team_id,hashed_user_id' THEN
        RETURN false;
    END IF;
    IF jsonb_typeof(admission -> 'actor_user_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(admission -> 'chat_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(admission -> 'hashed_user_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(admission -> 'first_message_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(admission -> 'execution_claimed') IS DISTINCT FROM 'boolean' THEN
        RETURN false;
    END IF;
    IF (admission ->> 'actor_user_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR (admission ->> 'chat_id') !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       OR (admission ->> 'hashed_user_id') !~ '^[0-9a-f]{64}$'
       OR encode(sha256(convert_to(admission ->> 'actor_user_id', 'UTF8')), 'hex') <> (admission ->> 'hashed_user_id')
       OR ((jsonb_typeof(admission -> 'hashed_team_id') IS DISTINCT FROM 'null')
           AND ((jsonb_typeof(admission -> 'hashed_team_id') IS DISTINCT FROM 'string')
                OR (admission ->> 'hashed_team_id') !~ '^[0-9a-f]{64}$'))
       OR (admission ->> 'first_message_id') = '' OR char_length(admission ->> 'first_message_id') > 255 THEN
        RETURN false;
    END IF;
    ids := admission -> 'batch_message_ids';
    commitments := admission -> 'batch_member_commitments';
    IF jsonb_typeof(ids) = 'null' THEN
        RETURN jsonb_typeof(admission -> 'batch_commitment') = 'null' AND jsonb_typeof(commitments) = 'null'
           AND jsonb_typeof(admission -> 'celery_task_id') = 'null'
           AND (admission -> 'execution_claimed') = 'false'::jsonb;
    END IF;
    RETURN jsonb_typeof(ids) = 'array' AND jsonb_array_length(ids) BETWEEN 1 AND 20
        AND (ids -> 0) = (admission -> 'first_message_id')
        AND (SELECT count(DISTINCT e.value) = jsonb_array_length(ids) FROM jsonb_array_elements(ids) AS e)
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(ids) AS e
                        WHERE jsonb_typeof(e.value) <> 'string' OR (e.value #>> '{}') = ''
                           OR char_length(e.value #>> '{}') > 255)
        AND jsonb_typeof(commitments) = 'array' AND jsonb_array_length(commitments) = jsonb_array_length(ids)
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(commitments) AS e
                        WHERE jsonb_typeof(e.value) <> 'string' OR (e.value #>> '{}') !~ '^[0-9a-f]{64}$')
        AND jsonb_typeof(admission -> 'batch_commitment') = 'string'
        AND (admission ->> 'batch_commitment') ~ '^[0-9a-f]{64}$'
        AND jsonb_typeof(admission -> 'celery_task_id') = 'string'
        AND (admission ->> 'celery_task_id') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
END;
$f$;

-- validateLegacyState: a corrupt singleton is a server fault, never repaired silently.
CREATE FUNCTION public.openmates_rc_validate_state(active jsonb, lifecycle jsonb, in_flight integer)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    item jsonb;
    record_keys text[];
    seen text[] := '{}';
    running text[] := '{}';
    active_ids text[] := '{}';
    expires text;
BEGIN
    IF jsonb_typeof(active) IS DISTINCT FROM 'array' OR jsonb_typeof(lifecycle) IS DISTINCT FROM 'array' THEN
        RAISE EXCEPTION 'cutover_state_corrupt' USING ERRCODE = 'OM500';
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(active) LOOP
        IF jsonb_typeof(item) <> 'string' OR (item #>> '{}') = '' OR octet_length(item #>> '{}') > 255
           OR (item #>> '{}') = ANY (active_ids) THEN
            RAISE EXCEPTION 'cutover_state_corrupt' USING ERRCODE = 'OM500';
        END IF;
        active_ids := active_ids || (item #>> '{}');
    END LOOP;
    IF in_flight IS DISTINCT FROM jsonb_array_length(active) THEN
        RAISE EXCEPTION 'cutover_state_corrupt' USING ERRCODE = 'OM500';
    END IF;
    FOR item IN SELECT value FROM jsonb_array_elements(lifecycle) LOOP
        IF jsonb_typeof(item) <> 'object' THEN RAISE EXCEPTION 'cutover_state_corrupt' USING ERRCODE = 'OM500'; END IF;
        SELECT array_agg(k) INTO record_keys FROM jsonb_object_keys(item) AS k;
        IF EXISTS (SELECT 1 FROM unnest(record_keys) AS k
                   WHERE k NOT IN ('task_identity', 'state', 'expires_at', 'persistence_observed', 'admission'))
           OR NOT (item ? 'task_identity' AND item ? 'state' AND item ? 'expires_at')
           OR jsonb_typeof(item -> 'task_identity') <> 'string' OR (item ->> 'task_identity') = ''
           OR octet_length(item ->> 'task_identity') > 255 OR (item ->> 'task_identity') = ANY (seen)
           OR (item ->> 'state') IS NULL OR (item ->> 'state') NOT IN ('RUNNING', 'AWAITING_PERSISTENCE', 'PERSISTED')
           OR jsonb_typeof(item -> 'state') <> 'string' OR jsonb_typeof(item -> 'expires_at') <> 'string'
           OR (item ? 'persistence_observed' AND jsonb_typeof(item -> 'persistence_observed') <> 'boolean') THEN
            RAISE EXCEPTION 'cutover_state_corrupt' USING ERRCODE = 'OM500';
        END IF;
        BEGIN
            expires := (item ->> 'expires_at')::timestamptz::text;
        EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN
            RAISE EXCEPTION 'cutover_state_corrupt' USING ERRCODE = 'OM500';
        END;
        IF item ? 'admission' AND NOT public.openmates_rc_valid_admission(item -> 'admission') THEN
            RAISE EXCEPTION 'cutover_state_corrupt' USING ERRCODE = 'OM500';
        END IF;
        seen := seen || (item ->> 'task_identity');
        IF (item ->> 'state') = 'RUNNING' THEN running := running || (item ->> 'task_identity'); END IF;
    END LOOP;
    IF cardinality(running) <> cardinality(active_ids)
       OR EXISTS (SELECT 1 FROM unnest(running) AS r WHERE NOT r = ANY (active_ids)) THEN
        RAISE EXCEPTION 'cutover_state_corrupt' USING ERRCODE = 'OM500';
    END IF;
END;
$f$;

-- protocolStateSnapshot / lockedProtocolState. A missing or placeholder singleton is
-- repaired under the exclusive advisory lock (never from the unlocked read).
CREATE FUNCTION public.openmates_rc_state(lock_row boolean)
RETURNS public.chat_recovery_protocol_state LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    state public.chat_recovery_protocol_state%ROWTYPE;
    active jsonb;
    lifecycle jsonb;
    needs_repair boolean;
BEGIN
    IF NOT lock_row THEN
        SELECT * INTO state FROM public.chat_recovery_protocol_state WHERE id = 'chat-recovery';
        active := to_jsonb(state.active_legacy_tasks);
        lifecycle := to_jsonb(state.legacy_task_lifecycle);
        needs_repair := NOT FOUND
            OR ((active IS NULL OR jsonb_typeof(active) = 'null' OR active = '{}'::jsonb)
                AND state.protocol_epoch = 0 AND state.legacy_in_flight = 0)
            OR ((lifecycle IS NULL OR jsonb_typeof(lifecycle) = 'null') AND active = '[]'::jsonb
                AND state.legacy_in_flight = 0);
        IF NOT needs_repair THEN
            PERFORM public.openmates_rc_validate_state(active, lifecycle, state.legacy_in_flight);
            RETURN state;
        END IF;
    END IF;
    PERFORM public.openmates_rj_lock('chat-recovery');
    SELECT * INTO state FROM public.chat_recovery_protocol_state WHERE id = 'chat-recovery' FOR UPDATE;
    IF NOT FOUND THEN
        INSERT INTO public.chat_recovery_protocol_state
            (id, protocol_epoch, sends_paused, legacy_in_flight, active_legacy_tasks, legacy_task_lifecycle)
        VALUES ('chat-recovery', 0, false, 0, '[]', '[]');
        SELECT * INTO state FROM public.chat_recovery_protocol_state WHERE id = 'chat-recovery' FOR UPDATE;
    END IF;
    active := to_jsonb(state.active_legacy_tasks);
    lifecycle := to_jsonb(state.legacy_task_lifecycle);
    IF (active IS NULL OR jsonb_typeof(active) = 'null' OR active = '{}'::jsonb)
       AND state.protocol_epoch = 0 AND state.legacy_in_flight = 0 THEN
        UPDATE public.chat_recovery_protocol_state SET active_legacy_tasks = '[]' WHERE id = 'chat-recovery';
        active := '[]'::jsonb;
    END IF;
    IF (lifecycle IS NULL OR jsonb_typeof(lifecycle) = 'null') AND active = '[]'::jsonb
       AND state.legacy_in_flight = 0 THEN
        UPDATE public.chat_recovery_protocol_state SET legacy_task_lifecycle = '[]' WHERE id = 'chat-recovery';
        lifecycle := '[]'::jsonb;
    END IF;
    PERFORM public.openmates_rc_validate_state(active, lifecycle, state.legacy_in_flight);
    SELECT * INTO state FROM public.chat_recovery_protocol_state WHERE id = 'chat-recovery';
    RETURN state;
END;
$f$;

CREATE FUNCTION public.openmates_write_chat_recovery_control(operation text, body jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $write$
DECLARE
    state public.chat_recovery_protocol_state%ROWTYPE;
    paused boolean;
BEGIN
    IF operation = 'get_cutover_state' THEN
        state := public.openmates_rc_state(false);
        RETURN jsonb_build_object('protocol_epoch', state.protocol_epoch, 'sends_paused', state.sends_paused,
            'legacy_in_flight', state.legacy_in_flight);
    ELSIF operation = 'set_sends_paused' THEN
        IF jsonb_typeof(body -> 'sends_paused') IS DISTINCT FROM 'boolean' THEN
            RAISE EXCEPTION 'invalid_pause_state' USING ERRCODE = 'OM400';
        END IF;
        paused := (body ->> 'sends_paused')::boolean;
        state := public.openmates_rc_state(true);
        UPDATE public.chat_recovery_protocol_state SET sends_paused = paused WHERE id = 'chat-recovery';
        RETURN jsonb_build_object('protocol_epoch', state.protocol_epoch, 'sends_paused', paused,
            'legacy_in_flight', state.legacy_in_flight);
    END IF;
    RAISE EXCEPTION 'unsupported_operation' USING ERRCODE = 'OM400';
END;
$write$;

REVOKE ALL ON FUNCTION public.openmates_rc_valid_admission(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rc_validate_state(jsonb,jsonb,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_rc_state(boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_write_chat_recovery_control(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_recovery_control(text,jsonb) TO om_data_chat_recovery_jobs;
