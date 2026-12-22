SET LOCAL search_path TO pg_catalog;

-- Queued-message edit staging (revise, commit, abort) and the consumed-steer pause.
-- Reproduces chat-recovery-transaction reviseQueuedMessageCiphertext,
-- finishQueuedMessageRevision and pauseConsumedSteersForTask. Ciphertext stays
-- opaque: only its shape is checked and it is copied verbatim.
DO $queue_revision$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_queue_revision'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing queue revision role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_queue_revision') IS NULL THEN
        CREATE ROLE om_data_chat_queue_revision NOLOGIN NOINHERIT;
    END IF;
END;
$queue_revision$;

-- Expired or malformed fences stop the edit; the extension throws 409 queued_abort_fence_invalid.
CREATE FUNCTION public.openmates_queue_abort_tokens(message public.messages)
RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog
AS $tokens$
DECLARE
    tokens jsonb := message.queue_aborted_stage_tokens::jsonb;
BEGIN
    IF tokens IS NULL OR jsonb_typeof(tokens) = 'null' THEN RETURN '[]'::jsonb; END IF;
    IF jsonb_typeof(tokens) <> 'array' OR jsonb_array_length(tokens) > 256
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(tokens) AS item
                  WHERE jsonb_typeof(item) <> 'string' OR (item #>> '{}') !~ '^[0-9a-f]{32}$') THEN
        RAISE EXCEPTION 'queued_abort_fence_invalid' USING ERRCODE = 'OM409';
    END IF;
    RETURN tokens;
END;
$tokens$;
REVOKE ALL ON FUNCTION public.openmates_queue_abort_tokens(public.messages) FROM PUBLIC;

-- Mirrors currentRoutingProof (held outbox not preserved) plus the guarded version bump.
CREATE FUNCTION public.openmates_advance_routing_proof(
    chat_key uuid, actor_hash text, previous_version integer, next_version integer
) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog
AS $proof$
DECLARE
    proof public.chat_routing_proofs%ROWTYPE;
    preflight public.chat_turn_preflights%ROWTYPE;
    outbox public.chat_inference_outbox%ROWTYPE;
    message public.messages%ROWTYPE;
BEGIN
    IF EXISTS (SELECT 1 FROM public.chat_recovery_account_fences AS fence WHERE fence.id = actor_hash)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences AS fence WHERE fence.id = chat_key)
       OR NOT EXISTS (SELECT 1 FROM public.chat_recovery_protocol_state AS state
                      WHERE state.id = 'chat-recovery' AND state.protocol_epoch = 1 AND state.sends_paused = false) THEN
        RETURN;
    END IF;
    SELECT * INTO proof FROM public.chat_routing_proofs AS current_proof
    WHERE current_proof.chat_id = chat_key FOR UPDATE;
    IF NOT FOUND OR proof.hashed_user_id IS DISTINCT FROM actor_hash THEN RETURN; END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights AS row WHERE row.id = proof.preflight_id;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT * INTO outbox FROM public.chat_inference_outbox AS row WHERE row.id = preflight.outbox_id;
    IF NOT FOUND THEN RETURN; END IF;
    SELECT * INTO message FROM public.messages AS row
    WHERE row.chat_id = chat_key::text AND row.client_message_id = preflight.user_message_id;
    IF NOT FOUND OR preflight.state IS DISTINCT FROM 'ENQUEUED' OR preflight.hashed_user_id IS DISTINCT FROM actor_hash
       OR preflight.chat_id IS DISTINCT FROM chat_key OR preflight.deletion_invalidated_at IS NOT NULL
       OR preflight.expires_at <= clock_timestamp()
       OR preflight.inference_task_id IS DISTINCT FROM proof.inference_task_id
       OR preflight.routing_message_digest IS DISTINCT FROM proof.message_digest
       OR outbox.preflight_id IS DISTINCT FROM preflight.id
       OR outbox.inference_task_id IS DISTINCT FROM proof.inference_task_id
       OR outbox.hashed_user_id IS DISTINCT FROM actor_hash OR outbox.chat_id IS DISTINCT FROM chat_key
       OR outbox.turn_id IS DISTINCT FROM preflight.turn_id
       OR coalesce(outbox.state, '') NOT IN ('PENDING','DISPATCHED')
       OR message.hashed_user_id IS DISTINCT FROM actor_hash OR message.role IS DISTINCT FROM 'user'
       OR public.openmates_routing_message_digest(message) IS DISTINCT FROM proof.message_digest
       OR proof.messages_v IS DISTINCT FROM previous_version THEN RETURN; END IF;
    UPDATE public.chat_routing_proofs AS current_proof SET messages_v = next_version
    WHERE current_proof.chat_id = chat_key AND current_proof.preflight_id = proof.preflight_id
      AND current_proof.messages_v = previous_version;
END;
$proof$;
REVOKE ALL ON FUNCTION public.openmates_advance_routing_proof(uuid,text,integer,integer) FROM PUBLIC;

CREATE FUNCTION public.openmates_write_chat_queue_revision(operation text, input jsonb)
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
    expected integer := (input ->> 'expected_revision')::numeric;
    stage_token text := input ->> 'stage_token';
    content text := input ->> 'encrypted_content';
    mappings text := input ->> 'encrypted_pii_mappings';
    mode_only boolean := coalesce((input -> 'encrypted_content') = 'null'::jsonb, false);
    queue_mode text := input ->> 'queue_mode';
    recovery_preflight uuid := (input ->> 'recovery_preflight_id')::uuid;
    recovery_task uuid := (input ->> 'recovery_task_id')::uuid;
    old_commitment text := input ->> 'expected_inference_commitment';
    next_commitment text := input ->> 'next_inference_commitment';
    steer_task text := input ->> 'task_id';
    chat public.chats%ROWTYPE;
    message public.messages%ROWTYPE;
    binding jsonb;
    revision integer;
    aborted jsonb;
    next_version integer;
    updated_seconds integer := floor(extract(epoch FROM statement_timestamp()));
    commit_it boolean := operation = 'commit_queued_message_revision';
    rows_found public.messages[];
    steer public.messages;
    changed boolean := false;
    previous_content text;
    previous_mappings text;
BEGIN
    IF operation NOT IN ('revise_queued_message_ciphertext','commit_queued_message_revision',
                         'abort_queued_message_revision','pause_consumed_steers_for_task')
       OR chat_key IS NULL OR actor_hash IS NULL OR actor_hash !~ '^[0-9a-f]{64}$'
       OR (team_hash IS NOT NULL AND team_hash !~ '^[0-9a-f]{64}$') THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    IF operation <> 'pause_consumed_steers_for_task' THEN
        IF message_key IS NULL OR octet_length(message_key) NOT BETWEEN 1 AND 255
           OR expected IS NULL OR expected < 1 OR stage_token IS NULL OR stage_token !~ '^[0-9a-f]{32}$' THEN
            RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
        END IF;
    ELSIF steer_task IS NULL OR octet_length(steer_task) NOT BETWEEN 1 AND 255 THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    IF operation = 'revise_queued_message_ciphertext' THEN
        IF expected >= 2147483647 OR queue_mode NOT IN ('steer','follow_up')
           OR (mode_only AND mappings IS NOT NULL)
           OR (NOT mode_only AND content IS NULL)
           OR ((recovery_preflight IS NULL) <> (recovery_task IS NULL))
           OR (recovery_preflight IS NULL) <> (old_commitment IS NULL)
           OR (recovery_preflight IS NULL) <> (next_commitment IS NULL)
           OR (old_commitment IS NOT NULL AND old_commitment !~ '^[0-9a-f]{64}$')
           OR (next_commitment IS NOT NULL AND next_commitment !~ '^[0-9a-f]{64}$') THEN
            RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
        END IF;
    END IF;

    SELECT * INTO chat FROM public.chats WHERE id = chat_key FOR UPDATE;
    IF NOT FOUND THEN
        RETURN CASE WHEN operation = 'pause_consumed_steers_for_task'
            THEN jsonb_build_object('status', 'not_found', 'messages', '[]'::jsonb)
            ELSE jsonb_build_object('status', 'not_persisted') END;
    END IF;
    IF team_hash IS NOT NULL THEN
        IF chat.hashed_team_id IS DISTINCT FROM team_hash THEN
            RETURN CASE WHEN operation = 'pause_consumed_steers_for_task'
                THEN jsonb_build_object('status', 'forbidden', 'messages', '[]'::jsonb)
                ELSE jsonb_build_object('status', 'forbidden') END;
        END IF;
        PERFORM public.openmates_lock_recovery_team_writer(team_hash, actor_hash,
            public.openmates_recovery_direct_participant(chat, actor_hash));
    ELSIF nullif(chat.hashed_team_id, '') IS NOT NULL OR chat.hashed_user_id IS DISTINCT FROM actor_hash THEN
        RETURN CASE WHEN operation = 'pause_consumed_steers_for_task'
            THEN jsonb_build_object('status', 'forbidden', 'messages', '[]'::jsonb)
            ELSE jsonb_build_object('status', 'forbidden') END;
    END IF;

    IF operation = 'pause_consumed_steers_for_task' THEN
        SELECT coalesce(array_agg(selected.m), '{}') INTO rows_found FROM (
            SELECT m FROM public.messages AS m
            WHERE m.chat_id = chat_key::text AND m.hashed_user_id = actor_hash AND m.role = 'user'
              AND m.queue_dispatch_mode = 'steer' AND m.queue_dispatch_task_id = steer_task
              AND m.queue_dispatch_status IN ('processing','paused')
            ORDER BY m.created_at ASC, m.id LIMIT 101) AS selected;
        IF coalesce(cardinality(rows_found), 0) > 100 THEN
            RETURN jsonb_build_object('status', 'too_many', 'messages', '[]'::jsonb);
        END IF;
        IF coalesce(cardinality(rows_found), 0) = 0 THEN
            RETURN jsonb_build_object('status', 'not_found', 'messages', '[]'::jsonb);
        END IF;
        FOREACH steer IN ARRAY rows_found LOOP
            IF steer.queue_dispatch_status = 'paused' THEN
                IF steer.queue_pause_reason IS DISTINCT FROM 'dispatch_failed' THEN
                    RETURN jsonb_build_object('status', 'conflict', 'messages', '[]'::jsonb);
                END IF;
                CONTINUE;
            END IF;
            IF steer.queue_pending_revision IS NOT NULL THEN
                RETURN jsonb_build_object('status', 'conflict', 'messages', '[]'::jsonb);
            END IF;
            IF steer.queue_recovery_preflight_id IS NOT NULL OR steer.queue_recovery_task_id IS NOT NULL THEN
                IF steer.queue_recovery_preflight_id IS NULL OR steer.queue_recovery_task_id IS NULL THEN
                    RETURN jsonb_build_object('status', 'conflict', 'messages', '[]'::jsonb);
                END IF;
                binding := public.openmates_lock_queued_recovery(chat_key, steer.client_message_id,
                    steer.hashed_user_id, steer.queue_recovery_preflight_id, steer.queue_recovery_task_id);
                IF binding IS NULL OR binding ->> 'preflight_state' IS DISTINCT FROM 'CONSUMED'
                   OR binding ->> 'outbox_state' IS DISTINCT FROM 'CONSUMED' THEN
                    RETURN jsonb_build_object('status', 'conflict', 'messages', '[]'::jsonb);
                END IF;
            END IF;
        END LOOP;
        FOREACH steer IN ARRAY rows_found LOOP
            IF steer.queue_dispatch_status <> 'processing' THEN CONTINUE; END IF;
            UPDATE public.messages SET queue_dispatch_status = 'paused', queue_pause_reason = 'dispatch_failed',
                updated_at = updated_seconds
            WHERE id = steer.id AND chat_id = chat_key::text
              AND queue_dispatch_status = 'processing' AND queue_dispatch_task_id = steer_task;
            IF NOT FOUND THEN RAISE EXCEPTION 'queued_steer_pause_conflict' USING ERRCODE = 'OM409'; END IF;
            changed := true;
        END LOOP;
        next_version := coalesce(chat.messages_v, 0) + CASE WHEN changed THEN 1 ELSE 0 END;
        IF changed THEN
            UPDATE public.chats SET messages_v = next_version, updated_at = updated_seconds WHERE id = chat_key;
        END IF;
        RETURN jsonb_build_object('status', CASE WHEN changed THEN 'paused' ELSE 'already_paused' END,
            'messages_v', next_version,
            'messages', (SELECT coalesce(jsonb_agg(jsonb_build_object('message_id', item.client_message_id,
                'queue_revision', coalesce(item.queue_revision, 1), 'queue_mode', 'steer',
                'pause_reason', 'dispatch_failed')), '[]'::jsonb) FROM unnest(rows_found) AS item));
    END IF;

    SELECT * INTO message FROM public.messages
    WHERE chat_id = chat_key::text AND client_message_id = message_key FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'not_persisted'); END IF;
    IF message.role IS DISTINCT FROM 'user' OR message.hashed_user_id IS DISTINCT FROM actor_hash THEN
        RETURN jsonb_build_object('status', 'forbidden');
    END IF;
    revision := coalesce(message.queue_revision, 1);
    IF operation <> 'revise_queued_message_ciphertext' THEN
        aborted := public.openmates_queue_abort_tokens(message);
    END IF;

    IF operation = 'revise_queued_message_ciphertext' THEN
        IF recovery_preflight IS NOT NULL THEN
            binding := CASE WHEN message.queue_recovery_preflight_id IS NOT DISTINCT FROM recovery_preflight
                             AND message.queue_recovery_task_id IS NOT DISTINCT FROM recovery_task
                THEN public.openmates_lock_queued_recovery(chat_key, message_key, actor_hash,
                    recovery_preflight, recovery_task) END;
            IF binding IS NULL OR binding ->> 'preflight_state' <> 'ENQUEUED' OR binding ->> 'outbox_state' <> 'HELD'
               OR binding ->> 'inference_commitment' IS DISTINCT FROM old_commitment THEN
                RETURN jsonb_build_object('status', 'conflict', 'queue_revision', revision);
            END IF;
        ELSIF message.queue_recovery_preflight_id IS NOT NULL OR message.queue_recovery_task_id IS NOT NULL THEN
            RETURN jsonb_build_object('status', 'conflict', 'queue_revision', revision);
        END IF;
        IF coalesce(message.queue_dispatch_status, '') IN ('processing','paused') OR revision <> expected THEN
            RETURN jsonb_build_object('status', 'conflict', 'queue_revision', revision);
        END IF;
        IF message.queue_last_aborted_stage_token IS NOT DISTINCT FROM stage_token THEN
            RETURN jsonb_build_object('status', 'conflict', 'queue_revision', expected);
        END IF;
        aborted := public.openmates_queue_abort_tokens(message);
        IF aborted ? stage_token THEN
            RETURN jsonb_build_object('status', 'conflict', 'queue_revision', expected);
        END IF;
        previous_content := message.encrypted_content;
        previous_mappings := message.encrypted_pii_mappings;
        IF message.queue_pending_revision IS NOT NULL THEN
            IF message.queue_pending_revision = expected + 1 AND message.queue_pending_token IS NOT DISTINCT FROM stage_token
               AND message.queue_pending_mode IS NOT DISTINCT FROM queue_mode
               AND message.queue_pending_expected_inference_commitment IS NOT DISTINCT FROM old_commitment
               AND message.queue_pending_inference_commitment IS NOT DISTINCT FROM next_commitment
               AND message.queue_pending_encrypted_content IS NOT DISTINCT FROM (CASE WHEN mode_only THEN previous_content ELSE content END)
               AND message.queue_pending_encrypted_pii_mappings IS NOT DISTINCT FROM (CASE WHEN mode_only THEN previous_mappings ELSE mappings END) THEN
                RETURN jsonb_build_object('status', 'staged', 'queue_revision', expected + 1, 'stage_token', stage_token,
                    'previous_encrypted_content', previous_content, 'previous_encrypted_pii_mappings', previous_mappings);
            END IF;
            RETURN jsonb_build_object('status', 'conflict', 'queue_revision', expected);
        END IF;
        UPDATE public.messages SET
            queue_pending_encrypted_content = CASE WHEN mode_only THEN previous_content ELSE content END,
            queue_pending_encrypted_pii_mappings = CASE WHEN mode_only THEN previous_mappings ELSE mappings END,
            queue_pending_revision = expected + 1, queue_pending_mode = queue_mode, queue_pending_token = stage_token,
            queue_pending_expected_inference_commitment = old_commitment,
            queue_pending_inference_commitment = next_commitment
        WHERE id = message.id AND chat_id = chat_key::text AND client_message_id = message_key;
        IF NOT FOUND THEN RAISE EXCEPTION 'queued_revision_conflict' USING ERRCODE = 'OM409'; END IF;
        RETURN jsonb_build_object('status', 'staged', 'queue_revision', expected + 1, 'stage_token', stage_token,
            'previous_encrypted_content', previous_content, 'previous_encrypted_pii_mappings', previous_mappings);
    END IF;

    -- commit_queued_message_revision / abort_queued_message_revision
    IF message.queue_pending_revision IS NULL AND commit_it AND revision = expected + 1
       AND message.queue_last_committed_stage_token IS NOT DISTINCT FROM stage_token THEN
        RETURN jsonb_build_object('status', 'already_committed', 'queue_revision', expected + 1,
            'messages_v', coalesce(chat.messages_v, 0));
    END IF;
    IF message.queue_pending_revision IS NULL AND NOT commit_it AND revision = expected
       AND (message.queue_last_aborted_stage_token IS NOT DISTINCT FROM stage_token OR aborted ? stage_token) THEN
        RETURN jsonb_build_object('status', 'already_aborted', 'queue_revision', expected,
            'messages_v', coalesce(chat.messages_v, 0));
    END IF;
    IF message.queue_pending_revision IS NULL AND NOT commit_it AND revision = expected THEN
        IF jsonb_array_length(aborted) >= 256 THEN
            RAISE EXCEPTION 'queued_abort_fence_limit' USING ERRCODE = 'OM409';
        END IF;
        UPDATE public.messages SET queue_last_aborted_stage_token = stage_token,
            queue_aborted_stage_tokens = aborted || to_jsonb(stage_token)
        WHERE id = message.id AND chat_id = chat_key::text AND client_message_id = message_key;
        IF NOT FOUND THEN RAISE EXCEPTION 'queued_revision_conflict' USING ERRCODE = 'OM409'; END IF;
        RETURN jsonb_build_object('status', 'restored', 'queue_revision', expected, 'messages_v', coalesce(chat.messages_v, 0));
    END IF;
    IF revision <> expected OR message.queue_pending_revision IS DISTINCT FROM expected + 1
       OR message.queue_pending_token IS DISTINCT FROM stage_token THEN
        RETURN jsonb_build_object('status', 'conflict', 'queue_revision', revision);
    END IF;
    IF commit_it AND message.queue_dispatch_status = 'processing' THEN
        RETURN jsonb_build_object('status', 'conflict', 'queue_revision', expected);
    END IF;
    binding := NULL;
    IF commit_it AND message.queue_recovery_preflight_id IS NOT NULL THEN
        binding := public.openmates_lock_queued_recovery(chat_key, message_key, actor_hash,
            message.queue_recovery_preflight_id, message.queue_recovery_task_id);
        IF binding IS NULL OR binding ->> 'preflight_state' <> 'ENQUEUED' OR binding ->> 'outbox_state' <> 'HELD'
           OR binding ->> 'inference_commitment' IS DISTINCT FROM message.queue_pending_expected_inference_commitment
           OR coalesce(message.queue_pending_inference_commitment, '') = '' THEN
            RETURN jsonb_build_object('status', 'conflict', 'queue_revision', expected);
        END IF;
    ELSIF commit_it AND nullif(message.queue_pending_inference_commitment, '') IS NOT NULL THEN
        RETURN jsonb_build_object('status', 'conflict', 'queue_revision', expected);
    END IF;
    old_commitment := message.queue_pending_expected_inference_commitment;
    next_commitment := message.queue_pending_inference_commitment;
    IF commit_it THEN
        UPDATE public.messages SET
            encrypted_content = message.queue_pending_encrypted_content,
            encrypted_pii_mappings = message.queue_pending_encrypted_pii_mappings,
            queue_revision = expected + 1, queue_dispatch_mode = message.queue_pending_mode,
            queue_dispatch_status = 'queued', queue_last_committed_stage_token = stage_token,
            queue_aborted_stage_tokens = '[]'::jsonb, updated_at = updated_seconds,
            queue_pending_revision = NULL, queue_pending_token = NULL, queue_pending_mode = NULL,
            queue_pending_encrypted_content = NULL, queue_pending_encrypted_pii_mappings = NULL,
            queue_pending_expected_inference_commitment = NULL, queue_pending_inference_commitment = NULL
        WHERE id = message.id AND chat_id = chat_key::text AND client_message_id = message_key;
    ELSE
        IF jsonb_array_length(aborted) >= 256 THEN
            RAISE EXCEPTION 'queued_abort_fence_limit' USING ERRCODE = 'OM409';
        END IF;
        UPDATE public.messages SET
            queue_last_aborted_stage_token = stage_token, queue_aborted_stage_tokens = aborted || to_jsonb(stage_token),
            queue_pending_revision = NULL, queue_pending_token = NULL, queue_pending_mode = NULL,
            queue_pending_encrypted_content = NULL, queue_pending_encrypted_pii_mappings = NULL,
            queue_pending_expected_inference_commitment = NULL, queue_pending_inference_commitment = NULL
        WHERE id = message.id AND chat_id = chat_key::text AND client_message_id = message_key;
    END IF;
    IF NOT FOUND THEN RAISE EXCEPTION 'queued_revision_conflict' USING ERRCODE = 'OM409'; END IF;
    IF NOT commit_it THEN
        RETURN jsonb_build_object('status', 'restored', 'queue_revision', expected, 'messages_v', coalesce(chat.messages_v, 0));
    END IF;
    IF binding IS NOT NULL THEN
        UPDATE public.chat_turn_preflights SET inference_commitment = next_commitment
        WHERE id = (binding ->> 'preflight_id')::uuid AND state = 'ENQUEUED' AND inference_commitment = old_commitment;
        IF NOT FOUND THEN RAISE EXCEPTION 'queued_recovery_commitment_conflict' USING ERRCODE = 'OM409'; END IF;
    END IF;
    next_version := coalesce(chat.messages_v, 0) + 1;
    UPDATE public.chats SET messages_v = next_version, updated_at = updated_seconds,
        last_edited_overall_timestamp = updated_seconds WHERE id = chat_key;
    IF binding IS NOT NULL AND team_hash IS NULL THEN
        PERFORM public.openmates_advance_routing_proof(chat_key, actor_hash, next_version - 1, next_version);
    END IF;
    RETURN jsonb_build_object('status', 'updated', 'queue_revision', expected + 1, 'messages_v', next_version);
END;
$write$;
REVOKE ALL ON FUNCTION public.openmates_write_chat_queue_revision(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_queue_revision(text,jsonb) TO om_data_chat_queue_revision;
GRANT USAGE ON SCHEMA public TO om_data_chat_queue_revision;
