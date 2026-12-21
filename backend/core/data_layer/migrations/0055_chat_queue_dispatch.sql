SET LOCAL search_path TO pg_catalog;

DO $queue_dispatch$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_queue_dispatch'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing queue dispatch role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_queue_dispatch') IS NULL THEN
        CREATE ROLE om_data_chat_queue_dispatch NOLOGIN NOINHERIT;
    END IF;
END;
$queue_dispatch$;

-- Canonical field order for the existing routing commitment. Queue metadata
-- is deliberately excluded. All members of this projection are scalars.
CREATE FUNCTION public.openmates_routing_message_digest(message public.messages)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $digest$
    SELECT encode(public.digest(public.openmates_compact_account_delta_json(json_build_object(
        'chat_id', message.chat_id, 'client_message_id', message.client_message_id, 'created_at', message.created_at,
        'encrypted_category', message.encrypted_category, 'encrypted_content', message.encrypted_content,
        'encrypted_model_name', message.encrypted_model_name, 'encrypted_pii_mappings', message.encrypted_pii_mappings,
        'encrypted_sender_name', message.encrypted_sender_name, 'encrypted_thinking_content', message.encrypted_thinking_content,
        'encrypted_thinking_signature', message.encrypted_thinking_signature, 'has_thinking', coalesce(message.has_thinking, false),
        'hashed_user_id', message.hashed_user_id, 'role', message.role, 'thinking_token_count', message.thinking_token_count,
        'updated_at', message.updated_at, 'user_message_id', message.user_message_id
    )), 'sha256'), 'hex');
$digest$;
REVOKE ALL ON FUNCTION public.openmates_routing_message_digest(public.messages) FROM PUBLIC;

CREATE FUNCTION public.openmates_advance_follower_pending_proof(
    chat_id uuid, actor_hash text, previous_version integer, next_version integer, follower jsonb
) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog SET TimeZone = 'UTC'
AS $proof$
DECLARE
    proof public.chat_routing_proofs%ROWTYPE;
    preflight public.chat_turn_preflights%ROWTYPE;
    outbox public.chat_inference_outbox%ROWTYPE;
    message public.messages%ROWTYPE;
BEGIN
    IF (follower ->> 'committed_messages_v')::integer IS DISTINCT FROM previous_version
       OR ((follower ->> 'expected_messages_v')::integer + 1) IS DISTINCT FROM previous_version
       OR EXISTS (SELECT 1 FROM public.chat_recovery_account_fences AS fence WHERE fence.id = actor_hash)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences AS fence WHERE fence.id = chat_id)
       OR NOT EXISTS (SELECT 1 FROM public.chat_recovery_protocol_state AS state
                      WHERE state.id = 'chat-recovery' AND state.protocol_epoch = 1 AND state.sends_paused = false) THEN
        RETURN;
    END IF;
    SELECT * INTO proof FROM public.chat_routing_proofs AS current_proof
    WHERE current_proof.chat_id = openmates_advance_follower_pending_proof.chat_id FOR UPDATE;
    IF NOT FOUND OR proof.hashed_user_id IS DISTINCT FROM actor_hash
       OR proof.preflight_id::text IS NOT DISTINCT FROM (follower ->> 'preflight_id')
       OR (proof.messages_v IS DISTINCT FROM previous_version
           AND proof.messages_v IS DISTINCT FROM (follower ->> 'expected_messages_v')::integer) THEN
        RETURN;
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights AS row WHERE row.id = proof.preflight_id;
    IF NOT FOUND OR preflight.state IS DISTINCT FROM 'ENQUEUED' OR preflight.hashed_user_id IS DISTINCT FROM actor_hash
       OR preflight.chat_id IS DISTINCT FROM chat_id OR preflight.deletion_invalidated_at IS NOT NULL
       OR preflight.expires_at <= clock_timestamp() OR preflight.inference_task_id IS DISTINCT FROM proof.inference_task_id
       OR preflight.routing_message_digest IS DISTINCT FROM proof.message_digest THEN RETURN; END IF;
    SELECT * INTO outbox FROM public.chat_inference_outbox AS row WHERE row.id = preflight.outbox_id;
    IF NOT FOUND OR outbox.preflight_id IS DISTINCT FROM preflight.id OR outbox.inference_task_id IS DISTINCT FROM proof.inference_task_id
       OR outbox.hashed_user_id IS DISTINCT FROM actor_hash OR outbox.chat_id IS DISTINCT FROM chat_id
       OR outbox.turn_id IS DISTINCT FROM preflight.turn_id OR coalesce(outbox.state, '') NOT IN ('PENDING','DISPATCHED') THEN RETURN; END IF;
    SELECT * INTO message FROM public.messages AS row
    WHERE row.chat_id = openmates_advance_follower_pending_proof.chat_id::text
      AND row.client_message_id = preflight.user_message_id;
    IF NOT FOUND OR message.hashed_user_id IS DISTINCT FROM actor_hash OR message.role IS DISTINCT FROM 'user'
       OR public.openmates_routing_message_digest(message) IS DISTINCT FROM proof.message_digest THEN RETURN; END IF;
    UPDATE public.chat_routing_proofs AS current_proof SET messages_v = next_version
    WHERE current_proof.chat_id = openmates_advance_follower_pending_proof.chat_id
      AND current_proof.preflight_id = proof.preflight_id AND current_proof.messages_v = proof.messages_v;
END;
$proof$;
REVOKE ALL ON FUNCTION public.openmates_advance_follower_pending_proof(uuid,text,integer,integer,jsonb) FROM PUBLIC;

CREATE FUNCTION public.openmates_lock_queued_recovery(
    chat_key uuid, message_key text, actor_hash text, preflight_key uuid, recovery_task uuid
) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog
AS $binding$
DECLARE
    preflight public.chat_turn_preflights%ROWTYPE;
    outbox public.chat_inference_outbox%ROWTYPE;
BEGIN
    SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = preflight_key FOR UPDATE;
    IF NOT FOUND OR preflight.hashed_user_id IS DISTINCT FROM actor_hash OR preflight.chat_id IS DISTINCT FROM chat_key
       OR preflight.user_message_id IS DISTINCT FROM message_key OR preflight.inference_task_id IS DISTINCT FROM recovery_task
       OR preflight.deletion_invalidated_at IS NOT NULL THEN RETURN NULL; END IF;
    SELECT * INTO outbox FROM public.chat_inference_outbox WHERE id = preflight.outbox_id FOR UPDATE;
    IF NOT FOUND OR outbox.preflight_id IS DISTINCT FROM preflight_key OR outbox.inference_task_id IS DISTINCT FROM recovery_task
       OR outbox.hashed_user_id IS DISTINCT FROM actor_hash OR outbox.chat_id IS DISTINCT FROM chat_key THEN RETURN NULL; END IF;
    RETURN jsonb_build_object('preflight_id', preflight.id, 'preflight_state', preflight.state, 'outbox_id', outbox.id,
        'outbox_state', outbox.state, 'inference_commitment', preflight.inference_commitment,
        'committed_messages_v', preflight.committed_messages_v, 'expected_messages_v', preflight.expected_messages_v);
END;
$binding$;
REVOKE ALL ON FUNCTION public.openmates_lock_queued_recovery(uuid,text,text,uuid,uuid) FROM PUBLIC;

CREATE FUNCTION public.openmates_write_chat_queue_dispatch(operation text, input jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET TimeZone = 'UTC'
AS $write$
DECLARE
    chat_key uuid := (input ->> 'chat_id')::uuid;
    message_key text := input ->> 'message_id';
    actor_hash text := input ->> 'hashed_user_id';
    team_hash text := input ->> 'hashed_team_id';
    requested_revision integer := (input ->> 'queue_revision')::numeric;
    mode text := CASE WHEN operation IN ('mark_queued_message_started','restore_queued_message_pending')
                      THEN input ->> 'mode' ELSE input ->> 'queue_mode' END;
    pause_reason text := input ->> 'reason';
    dispatch_task text := input ->> 'task_id';
    recovery_preflight uuid := (input ->> 'recovery_preflight_id')::uuid;
    recovery_task uuid := (input ->> 'recovery_task_id')::uuid;
    expected_commitment text := input ->> 'expected_inference_commitment';
    chat public.chats%ROWTYPE;
    message public.messages%ROWTYPE;
    binding jsonb;
    revision integer;
    previous_version integer;
    next_version integer;
    updated_seconds integer := floor(extract(epoch FROM statement_timestamp()));
    outcome text;
    conflict jsonb;
BEGIN
    IF chat_key IS NULL OR message_key IS NULL OR actor_hash IS NULL OR actor_hash !~ '^[0-9a-f]{64}$'
       OR (team_hash IS NOT NULL AND team_hash !~ '^[0-9a-f]{64}$') OR requested_revision IS NULL
       OR requested_revision < 1 OR ((recovery_preflight IS NULL) <> (recovery_task IS NULL)) THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    CASE operation
        WHEN 'mark_queued_message_paused' THEN
            IF coalesce(pause_reason, '') NOT IN ('queue_lost', 'dispatch_failed', 'queued_status_unavailable')
               OR (mode IS NOT NULL AND mode NOT IN ('steer','follow_up')) THEN
                RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
            END IF;
        WHEN 'mark_queued_message_pending' THEN
            IF coalesce(mode, '') NOT IN ('steer','follow_up') THEN
                RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
            END IF;
        WHEN 'mark_queued_message_started', 'restore_queued_message_pending' THEN
            IF coalesce(mode, '') NOT IN ('steer','follow_up') OR coalesce(octet_length(dispatch_task), 0) NOT BETWEEN 1 AND 255
               OR ((recovery_preflight IS NULL) <> (expected_commitment IS NULL))
               OR (expected_commitment IS NOT NULL AND expected_commitment !~ '^[0-9a-f]{64}$') THEN
                RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
            END IF;
        ELSE
            RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END CASE;
    SELECT * INTO chat FROM public.chats WHERE id = chat_key FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'not_persisted'); END IF;
    IF team_hash IS NOT NULL THEN
        IF chat.hashed_team_id IS DISTINCT FROM team_hash THEN RETURN jsonb_build_object('status', 'forbidden'); END IF;
        PERFORM public.openmates_lock_recovery_team_writer(team_hash, actor_hash,
            public.openmates_recovery_direct_participant(chat, actor_hash));
    ELSIF nullif(chat.hashed_team_id, '') IS NOT NULL OR chat.hashed_user_id IS DISTINCT FROM actor_hash THEN
        RETURN jsonb_build_object('status', 'forbidden');
    END IF;
    SELECT * INTO message FROM public.messages WHERE chat_id = chat_key::text AND client_message_id = message_key FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'not_persisted'); END IF;
    IF message.role IS DISTINCT FROM 'user' OR message.hashed_user_id IS DISTINCT FROM actor_hash THEN
        RETURN jsonb_build_object('status', 'forbidden');
    END IF;
    revision := coalesce(message.queue_revision, 1);
    conflict := jsonb_build_object('status', 'conflict', 'queue_revision', revision);
    IF revision <> requested_revision THEN RETURN conflict; END IF;
    previous_version := coalesce(chat.messages_v, 0);
    next_version := previous_version + 1;

    IF operation = 'mark_queued_message_paused' THEN
        IF message.queue_pending_revision IS NOT NULL OR message.queue_dispatch_status = 'processing'
           OR (message.queue_dispatch_status IS NULL AND mode IS NULL)
           OR (nullif(message.queue_dispatch_mode, '') IS NOT NULL AND mode IS NOT NULL AND message.queue_dispatch_mode <> mode) THEN
            RETURN conflict;
        END IF;
        mode := coalesce(message.queue_dispatch_mode, mode);
        IF message.queue_dispatch_status = 'paused' THEN
            RETURN jsonb_build_object('status', CASE WHEN message.queue_pause_reason = pause_reason THEN 'already_paused' ELSE 'conflict' END,
               'queue_revision', revision, 'queue_mode', mode, 'reason', message.queue_pause_reason, 'messages_v', previous_version);
        END IF;
        IF coalesce(message.queue_dispatch_status, '') NOT IN ('','queued') THEN RETURN conflict; END IF;
        UPDATE public.messages SET queue_dispatch_status = 'paused', queue_dispatch_mode = mode,
            queue_pause_reason = pause_reason, updated_at = updated_seconds WHERE id = message.id;
        IF NOT FOUND THEN RAISE EXCEPTION 'queued_pause_conflict' USING ERRCODE = 'OM409'; END IF;
        UPDATE public.chats SET messages_v = next_version, updated_at = updated_seconds WHERE id = chat_key;
        RETURN jsonb_build_object('status', 'paused', 'queue_revision', revision, 'queue_mode', mode,
            'reason', pause_reason, 'messages_v', next_version);
    END IF;

    IF operation = 'mark_queued_message_pending' THEN
        IF message.queue_dispatch_status = 'processing' THEN
            IF recovery_preflight IS NOT NULL AND mode = 'follow_up' AND message.queue_pending_revision IS NULL
               AND message.queue_dispatch_mode = mode AND message.queue_dispatch_task_id = recovery_task::text
               AND message.queue_recovery_preflight_id = recovery_preflight AND message.queue_recovery_task_id = recovery_task
               AND public.openmates_lock_queued_recovery(chat_key, message_key, actor_hash, recovery_preflight, recovery_task) IS NOT NULL THEN
                RETURN conflict || jsonb_build_object('status', 'already_started');
            END IF;
            RETURN conflict;
        END IF;
        IF coalesce(message.queue_dispatch_status, '') NOT IN ('','queued')
           OR (message.queue_dispatch_status = 'queued' AND message.queue_dispatch_mode IS DISTINCT FROM mode)
           OR (message.queue_recovery_preflight_id IS NOT NULL AND message.queue_recovery_preflight_id IS DISTINCT FROM recovery_preflight)
           OR (message.queue_recovery_task_id IS NOT NULL AND message.queue_recovery_task_id IS DISTINCT FROM recovery_task) THEN
            RETURN conflict;
        END IF;
        IF recovery_preflight IS NOT NULL THEN
            binding := public.openmates_lock_queued_recovery(chat_key, message_key, actor_hash, recovery_preflight, recovery_task);
            IF binding IS NULL OR binding ->> 'preflight_state' IS DISTINCT FROM 'ENQUEUED'
               OR coalesce(binding ->> 'outbox_state','') NOT IN ('PENDING','HELD') THEN RETURN conflict; END IF;
        END IF;
        IF message.queue_dispatch_status = 'queued' AND (recovery_preflight IS NULL OR
            (message.queue_recovery_preflight_id = recovery_preflight AND message.queue_recovery_task_id = recovery_task
             AND binding ->> 'outbox_state' = 'HELD')) THEN
            RETURN conflict || jsonb_build_object('status', 'already_queued', 'messages_v', previous_version);
        END IF;
        UPDATE public.messages SET queue_dispatch_status = 'queued', queue_dispatch_mode = mode, queue_recovery_preflight_id = recovery_preflight,
            queue_recovery_task_id = recovery_task, updated_at = updated_seconds WHERE id = message.id;
        IF NOT FOUND THEN RAISE EXCEPTION 'queued_pending_conflict' USING ERRCODE = 'OM409'; END IF;
        IF binding ->> 'outbox_state' = 'PENDING' THEN
            UPDATE public.chat_inference_outbox SET state = 'HELD' WHERE id = (binding ->> 'outbox_id')::uuid AND state = 'PENDING';
            IF NOT FOUND THEN RAISE EXCEPTION 'queued_outbox_hold_conflict' USING ERRCODE = 'OM409'; END IF;
        END IF;
        UPDATE public.chats SET messages_v = next_version, updated_at = updated_seconds WHERE id = chat_key;
        IF binding IS NOT NULL AND team_hash IS NULL THEN
            PERFORM public.openmates_advance_follower_pending_proof(chat_key, actor_hash, previous_version, next_version, binding);
        END IF;
        RETURN conflict || jsonb_build_object('status', 'queued', 'messages_v', next_version);
    END IF;

    IF message.queue_recovery_preflight_id IS DISTINCT FROM recovery_preflight
       OR message.queue_recovery_task_id IS DISTINCT FROM recovery_task THEN RETURN conflict; END IF;
    IF operation = 'mark_queued_message_started' THEN
        IF message.queue_pending_revision IS NOT NULL THEN RETURN conflict; END IF;
        IF message.queue_dispatch_status = 'processing' THEN
            RETURN conflict || jsonb_build_object('status', CASE WHEN message.queue_dispatch_task_id = dispatch_task
                AND message.queue_dispatch_mode = mode THEN 'already_started' ELSE 'conflict' END, 'messages_v', previous_version);
        END IF;
        IF coalesce(message.queue_dispatch_status, '') NOT IN ('','queued') OR
           (message.queue_dispatch_status = 'queued' AND message.queue_dispatch_mode IS DISTINCT FROM mode
            AND NOT coalesce(message.queue_dispatch_mode = 'steer' AND mode = 'follow_up', false)) THEN RETURN conflict; END IF;
    ELSIF operation = 'restore_queued_message_pending' THEN
        IF message.queue_dispatch_status IS DISTINCT FROM 'processing' OR message.queue_dispatch_task_id IS DISTINCT FROM dispatch_task
           OR message.queue_dispatch_mode IS DISTINCT FROM mode THEN RETURN conflict; END IF;
    END IF;

    IF recovery_preflight IS NOT NULL THEN
        binding := public.openmates_lock_queued_recovery(chat_key, message_key, actor_hash, recovery_preflight, recovery_task);
        IF binding IS NULL OR (binding ->> 'inference_commitment') IS DISTINCT FROM expected_commitment
           OR (mode = 'follow_up' AND dispatch_task IS DISTINCT FROM recovery_task::text) THEN RETURN conflict; END IF;
        IF operation = 'mark_queued_message_started' THEN
            IF (binding ->> 'preflight_state') IS DISTINCT FROM 'ENQUEUED' OR (binding ->> 'outbox_state') IS DISTINCT FROM 'HELD' THEN
                RETURN conflict;
            END IF;
        ELSIF mode = 'follow_up' THEN
            IF (binding ->> 'preflight_state') IS DISTINCT FROM 'ENQUEUED' OR (binding ->> 'outbox_state') IS DISTINCT FROM 'PENDING' THEN
                RETURN conflict;
            END IF;
        ELSIF (binding ->> 'preflight_state') IS DISTINCT FROM 'CONSUMED' OR (binding ->> 'outbox_state') IS DISTINCT FROM 'CONSUMED'
              OR EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs WHERE inference_task_id = recovery_task) THEN
            RETURN conflict;
        END IF;
    END IF;
    IF operation = 'mark_queued_message_started' THEN
        UPDATE public.messages SET queue_dispatch_status = 'processing', queue_dispatch_task_id = dispatch_task,
            queue_dispatch_mode = mode, updated_at = updated_seconds WHERE id = message.id;
        IF NOT FOUND THEN RAISE EXCEPTION 'queued_dispatch_conflict' USING ERRCODE = 'OM409'; END IF;
        IF binding IS NOT NULL THEN
            IF mode = 'steer' THEN
                UPDATE public.chat_turn_preflights SET state = 'CONSUMED', terminal_at = statement_timestamp()
                WHERE id = recovery_preflight AND state = 'ENQUEUED';
                IF NOT FOUND THEN RAISE EXCEPTION 'queued_recovery_consume_conflict' USING ERRCODE = 'OM409'; END IF;
            END IF;
            UPDATE public.chat_inference_outbox SET state = CASE WHEN mode = 'steer' THEN 'CONSUMED' ELSE 'PENDING' END
            WHERE id = (binding ->> 'outbox_id')::uuid AND state = 'HELD';
            IF NOT FOUND THEN RAISE EXCEPTION 'queued_recovery_outbox_conflict' USING ERRCODE = 'OM409'; END IF;
        END IF;
        UPDATE public.chats SET messages_v = next_version, updated_at = updated_seconds,
            last_edited_overall_timestamp = updated_seconds WHERE id = chat_key;
        outcome := 'started';
    ELSE
        UPDATE public.messages SET queue_dispatch_status = 'queued', queue_dispatch_task_id = NULL,
            queue_dispatch_mode = mode, updated_at = updated_seconds WHERE id = message.id;
        IF NOT FOUND THEN RAISE EXCEPTION 'queued_dispatch_conflict' USING ERRCODE = 'OM409'; END IF;
        IF binding IS NOT NULL THEN
            IF mode = 'steer' THEN
                UPDATE public.chat_turn_preflights SET state = 'ENQUEUED', terminal_at = NULL
                WHERE id = recovery_preflight AND state = 'CONSUMED';
                IF NOT FOUND THEN RAISE EXCEPTION 'queued_recovery_restore_conflict' USING ERRCODE = 'OM409'; END IF;
            END IF;
            UPDATE public.chat_inference_outbox SET state = 'HELD'
            WHERE id = (binding ->> 'outbox_id')::uuid AND state = CASE WHEN mode = 'steer' THEN 'CONSUMED' ELSE 'PENDING' END;
            IF NOT FOUND THEN RAISE EXCEPTION 'queued_outbox_hold_conflict' USING ERRCODE = 'OM409'; END IF;
        END IF;
        UPDATE public.chats SET messages_v = next_version, updated_at = updated_seconds WHERE id = chat_key;
        outcome := 'restored';
    END IF;
    RETURN conflict || jsonb_build_object('status', outcome, 'messages_v', next_version);
END;
$write$;
REVOKE ALL ON FUNCTION public.openmates_write_chat_queue_dispatch(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_queue_dispatch(text,jsonb) TO om_data_chat_queue_dispatch;
GRANT USAGE ON SCHEMA public TO om_data_chat_queue_dispatch;
