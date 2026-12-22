SET LOCAL search_path TO pg_catalog;

-- Legacy protocol state check. register_legacy_output_producer and
-- verify_committed_team_message now read the protocol singleton through
-- openmates_rc_state(true) (migration 0079), which reproduces the extension's
-- lockedProtocolState and validateLegacyState/validLegacyAdmission exactly (array
-- shapes, unique bounded task identities, lifecycle field set, states, expiry
-- timestamps, admission shape, RUNNING set equal to the active set). Earlier
-- versions only checked array types and the in-flight count.

CREATE OR REPLACE FUNCTION public.openmates_prod_register(operation text, input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    now_ts timestamptz := clock_timestamp();
    task_key uuid := (input ->> 'task_uuid')::uuid;
    intent jsonb;
    producer public.chat_recovery_output_producers%ROWTYPE;
    existing public.chat_recovery_output_producers%ROWTYPE;
    preflight public.chat_turn_preflights%ROWTYPE;
    root_chat public.chats%ROWTYPE;
    legacy public.chat_recovery_legacy_output_producers%ROWTYPE;
    legacy_existing public.chat_recovery_legacy_output_producers%ROWTYPE;
    direct public.chat_recovery_authorized_direct_skills%ROWTYPE;
    direct_existing public.chat_recovery_authorized_direct_skills%ROWTYPE;
    protocol public.chat_recovery_protocol_state%ROWTYPE;
    lifecycle jsonb;
    admission jsonb;
    execution public.chat_recovery_legacy_batch_claims%ROWTYPE;
    orchestration_child public.sub_chat_orchestration_children%ROWTYPE;
    orchestration public.sub_chat_orchestrations%ROWTYPE;
    root_found boolean := false;
    team text;
BEGIN
    IF operation = 'register_authorized_rerender' THEN
        PERFORM public.openmates_prod_fail('invalid_rerender_identity');
    END IF;
    IF operation = 'register_output_producer' THEN
        intent := input - 'protocol_version' - 'task_uuid' || jsonb_build_object('id', task_key);
        PERFORM public.openmates_prod_unfenced(intent ->> 'hashed_user_id');
        PERFORM public.openmates_prod_lock_chats((intent ->> 'root_chat_id')::uuid, (intent ->> 'target_chat_id')::uuid);
        PERFORM public.openmates_prod_lock('output-producer-task:' || task_key::text);
        IF EXISTS (SELECT 1 FROM public.chat_recovery_authorized_rerenders WHERE id = task_key)
           OR EXISTS (SELECT 1 FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key)
           OR EXISTS (SELECT 1 FROM public.chat_recovery_legacy_output_producers WHERE id = task_key) THEN
            PERFORM public.openmates_prod_fail('producer_task_identity_conflict');
        END IF;
        SELECT * INTO existing FROM public.chat_recovery_output_producers WHERE id = task_key FOR UPDATE;
        IF FOUND THEN
            IF NOT (to_jsonb(existing) @> intent) THEN PERFORM public.openmates_prod_fail('producer_intent_mismatch'); END IF;
            IF existing.state <> 'PENDING' THEN PERFORM public.openmates_prod_fail('producer_intent_invalidated'); END IF;
            PERFORM public.openmates_prod_producer_authority(existing, true);
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'PENDING', 'idempotent', true);
        END IF;
        SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = (intent ->> 'preflight_id')::uuid FOR UPDATE;
        IF NOT FOUND OR preflight.state IS DISTINCT FROM 'RUNNING' OR preflight.deletion_invalidated_at IS NOT NULL
           OR preflight.hashed_user_id IS DISTINCT FROM intent ->> 'hashed_user_id'
           OR preflight.chat_id::text IS DISTINCT FROM intent ->> 'root_chat_id'
           OR preflight.turn_id::text IS DISTINCT FROM intent ->> 'turn_id'
           OR preflight.chat_key_version IS DISTINCT FROM (intent ->> 'chat_key_version')::integer THEN
            PERFORM public.openmates_prod_fail('producer_preflight_invalid');
        END IF;
        root_chat := public.openmates_prod_output_chat((intent ->> 'root_chat_id')::uuid, intent ->> 'hashed_user_id');
        producer := jsonb_populate_record(NULL::public.chat_recovery_output_producers,
            intent || jsonb_build_object('recovery_public_key', preflight.recovery_public_key,
                'hashed_team_id', nullif(root_chat.hashed_team_id, ''), 'state', 'PENDING', 'registered_at', now_ts));
        PERFORM public.openmates_prod_producer_authority(producer, false);
        INSERT INTO public.chat_recovery_output_producers SELECT (producer).*;
        RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'PENDING', 'idempotent', false);
    ELSIF operation = 'register_legacy_output_producer' THEN
        intent := input - 'protocol_version' - 'task_uuid' || jsonb_build_object('id', task_key);
        IF intent ->> 'hashed_user_id' <> public.openmates_prod_hash(intent ->> 'actor_user_id')
           OR intent ->> 'legacy_task_identity' <> public.openmates_prod_hash(
               (intent ->> 'actor_user_id') || ':' || (intent ->> 'root_chat_id') || ':' || (intent ->> 'root_user_message_id')) THEN
            PERFORM public.openmates_prod_fail('legacy_producer_identity_mismatch');
        END IF;
        PERFORM public.openmates_prod_unfenced(intent ->> 'hashed_user_id');
        PERFORM public.openmates_prod_lock_chats((intent ->> 'root_chat_id')::uuid, (intent ->> 'target_chat_id')::uuid);
        PERFORM public.openmates_prod_lock('output-producer-task:' || task_key::text);
        IF EXISTS (SELECT 1 FROM public.chat_recovery_output_producers WHERE id = task_key)
           OR EXISTS (SELECT 1 FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key)
           OR EXISTS (SELECT 1 FROM public.chat_recovery_authorized_rerenders WHERE id = task_key) THEN
            PERFORM public.openmates_prod_fail('producer_task_identity_conflict');
        END IF;
        SELECT * INTO legacy_existing FROM public.chat_recovery_legacy_output_producers WHERE id = task_key FOR UPDATE;
        IF FOUND THEN
            IF NOT (to_jsonb(legacy_existing) @> intent) THEN PERFORM public.openmates_prod_fail('legacy_producer_intent_mismatch'); END IF;
            IF legacy_existing.state <> 'PENDING' THEN PERFORM public.openmates_prod_fail('legacy_producer_already_claimed'); END IF;
            PERFORM public.openmates_prod_legacy_authority(legacy_existing, now_ts);
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'LEGACY_AUTHORIZED', 'idempotent', true);
        END IF;
        -- lockedProtocolState
        PERFORM public.openmates_prod_lock('chat-recovery');
        protocol := public.openmates_rc_state(true);
        SELECT item INTO lifecycle FROM jsonb_array_elements(protocol.legacy_task_lifecycle::jsonb) AS entries(item)
        WHERE item ->> 'task_identity' = intent ->> 'legacy_task_identity' LIMIT 1;
        IF protocol.protocol_epoch <> 0 OR lifecycle IS NULL OR lifecycle ->> 'state' <> 'RUNNING'
           OR (lifecycle ->> 'expires_at')::timestamptz <= now_ts
           OR NOT (protocol.active_legacy_tasks::jsonb ? (intent ->> 'legacy_task_identity')) THEN
            PERFORM public.openmates_prod_fail('legacy_admission_not_running');
        END IF;
        root_chat := public.openmates_prod_output_chat((intent ->> 'root_chat_id')::uuid, intent ->> 'hashed_user_id');
        team := nullif(root_chat.hashed_team_id, '');
        admission := lifecycle -> 'admission';
        IF admission IS NOT NULL AND jsonb_typeof(admission) = 'object' THEN
            SELECT * INTO execution FROM public.chat_recovery_legacy_batch_claims
            WHERE task_identity = intent ->> 'legacy_task_identity' FOR UPDATE;
            IF admission ->> 'actor_user_id' IS DISTINCT FROM intent ->> 'actor_user_id'
               OR admission ->> 'hashed_user_id' IS DISTINCT FROM intent ->> 'hashed_user_id'
               OR admission ->> 'chat_id' IS DISTINCT FROM intent ->> 'root_chat_id'
               OR admission ->> 'first_message_id' IS DISTINCT FROM intent ->> 'root_user_message_id'
               OR coalesce(admission ->> 'hashed_team_id', '') IS DISTINCT FROM coalesce(team, '')
               OR NOT FOUND OR execution.state IS DISTINCT FROM 'CLAIMED'
               OR (jsonb_typeof(admission -> 'batch_message_ids') = 'array'
                   AND NOT coalesce((admission ->> 'execution_claimed')::boolean, false)) THEN
                PERFORM public.openmates_prod_fail('legacy_producer_admission_mismatch');
            END IF;
        ELSIF NOT EXISTS (SELECT 1 FROM public.messages
                          WHERE client_message_id = intent ->> 'root_user_message_id'
                            AND chat_id::text = intent ->> 'root_chat_id'
                            AND hashed_user_id = intent ->> 'hashed_user_id' AND role = 'user') THEN
            PERFORM public.openmates_prod_fail('legacy_root_message_missing');
        END IF;
        IF intent ->> 'target_chat_id' = intent ->> 'root_chat_id' THEN
            IF intent ->> 'primary_message_id' <> intent ->> 'root_user_message_id' THEN
                PERFORM public.openmates_prod_fail('legacy_producer_message_mismatch');
            END IF;
        ELSE
            IF intent ->> 'root_turn_id' IS NULL THEN PERFORM public.openmates_prod_fail('legacy_child_identity_mismatch'); END IF;
            SELECT * INTO orchestration_child FROM public.sub_chat_orchestration_children
            WHERE child_chat_id::text = intent ->> 'target_chat_id' AND user_message_id = intent ->> 'primary_message_id' LIMIT 1;
            IF FOUND THEN
                SELECT * INTO orchestration FROM public.sub_chat_orchestrations
                WHERE id::text = orchestration_child.orchestration_id::text;
                root_found := FOUND;
            END IF;
            IF NOT root_found OR orchestration.root_chat_id::text IS DISTINCT FROM intent ->> 'root_chat_id'
               OR orchestration.root_turn_id::text IS DISTINCT FROM intent ->> 'root_turn_id'
               OR orchestration.hashed_user_id IS DISTINCT FROM intent ->> 'hashed_user_id'
               OR coalesce(nullif(orchestration.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(team, '') THEN
                PERFORM public.openmates_prod_fail('legacy_child_identity_mismatch');
            END IF;
        END IF;
        legacy := jsonb_populate_record(NULL::public.chat_recovery_legacy_output_producers,
            intent || jsonb_build_object('hashed_team_id', team, 'expires_at', now_ts + interval '7 days',
                'state', 'PENDING', 'registered_at', now_ts));
        PERFORM public.openmates_prod_legacy_authority(legacy, now_ts);
        INSERT INTO public.chat_recovery_legacy_output_producers SELECT (legacy).*;
        RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'LEGACY_AUTHORIZED', 'idempotent', false);
    END IF;
    -- register_authorized_direct_skill
    intent := input - 'protocol_version' - 'task_uuid' || jsonb_build_object('id', task_key);
    PERFORM public.openmates_prod_unfenced(intent ->> 'hashed_user_id');
    PERFORM public.openmates_prod_lock_chats((intent ->> 'target_chat_id')::uuid);
    PERFORM public.openmates_prod_lock('output-producer-task:' || task_key::text);
    IF EXISTS (SELECT 1 FROM public.chat_recovery_output_producers WHERE id = task_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_authorized_rerenders WHERE id = task_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_legacy_output_producers WHERE id = task_key) THEN
        PERFORM public.openmates_prod_fail('producer_task_identity_conflict');
    END IF;
    SELECT * INTO direct_existing FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key FOR UPDATE;
    IF FOUND AND NOT (to_jsonb(direct_existing) @> intent) THEN
        PERFORM public.openmates_prod_fail('direct_skill_intent_mismatch');
    END IF;
    direct := jsonb_populate_record(NULL::public.chat_recovery_authorized_direct_skills,
        intent || jsonb_build_object('state', 'PENDING', 'registered_at', now_ts));
    PERFORM public.openmates_prod_direct_authority(direct);
    IF direct_existing.id IS NOT NULL THEN
        IF direct_existing.state <> 'PENDING' THEN PERFORM public.openmates_prod_fail('direct_skill_intent_invalidated'); END IF;
        RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'DIRECT_AUTHORIZED', 'idempotent', true);
    END IF;
    PERFORM public.openmates_prod_lock('direct-embed:' || (intent ->> 'hashed_user_id') || ':'
        || (intent ->> 'primary_embed_id') || ':' || coalesce(intent ->> 'target_chat_id', ''));
    IF EXISTS (SELECT 1 FROM public.chat_recovery_authorized_direct_skills
               WHERE hashed_user_id = intent ->> 'hashed_user_id'
                 AND primary_embed_id::text = intent ->> 'primary_embed_id'
                 AND target_chat_id::text IS NOT DISTINCT FROM intent ->> 'target_chat_id'
                 AND state IN ('PENDING', 'RUNNING')) THEN
        PERFORM public.openmates_prod_fail('producer_embed_intent_conflict');
    END IF;
    IF EXISTS (SELECT 1 FROM public.embeds WHERE embed_id::text = intent ->> 'primary_embed_id') THEN
        PERFORM public.openmates_prod_fail('direct_skill_embed_already_exists');
    END IF;
    INSERT INTO public.chat_recovery_authorized_direct_skills SELECT (direct).*;
    RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'DIRECT_AUTHORIZED', 'idempotent', false);
END;
$f$;

CREATE OR REPLACE FUNCTION public.openmates_verify_committed_team_message(
    p_preflight uuid, p_owner text, p_team text, p_chat uuid,
    p_message text, p_digest text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $verify$
DECLARE
    paused boolean;
    preflight public.chat_turn_preflights%ROWTYPE;
    chat public.chats%ROWTYPE;
    stored public.messages%ROWTYPE;
    allow_viewer boolean;
BEGIN
    IF p_owner IS NULL OR p_owner !~ '^[0-9a-f]{64}$'
       OR p_team IS NULL OR p_team !~ '^[0-9a-f]{64}$'
       OR p_digest IS NULL OR p_digest !~ '^[0-9a-f]{64}$'
       OR p_message IS NULL OR p_message = '' OR octet_length(p_message) > 255 THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    -- lockedProtocolState: repair under the exclusive lock, then validateLegacyState.
    paused := (public.openmates_rc_state(true)).sends_paused;
    IF paused THEN
        RAISE EXCEPTION 'inference_temporarily_paused' USING ERRCODE = 'OM503';
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights AS p
    WHERE p.id = p_preflight AND p.hashed_user_id = p_owner
      AND p.chat_id = p_chat AND p.user_message_id = p_message;
    IF NOT FOUND OR preflight.deletion_invalidated_at IS NOT NULL THEN
        RAISE EXCEPTION 'preflight_not_found' USING ERRCODE = 'OM404';
    END IF;
    SELECT * INTO chat FROM public.chats AS c
    WHERE c.id = p_chat AND c.hashed_team_id = p_team;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
    END IF;
    allow_viewer := public.openmates_recovery_direct_participant(chat, p_owner);
    PERFORM public.openmates_lock_recovery_team_writer(p_team, p_owner, allow_viewer);
    SELECT * INTO stored FROM public.messages AS m
    WHERE m.chat_id = p_chat::text
      AND m.client_message_id = p_message
      AND m.hashed_user_id = p_owner AND m.role = 'user' LIMIT 1;
    IF NOT FOUND
       OR encode(sha256(convert_to(stored.encrypted_content::text, 'UTF8')), 'hex') <> p_digest THEN
        RAISE EXCEPTION 'message_identity_mismatch' USING ERRCODE = 'OM409';
    END IF;
    RETURN jsonb_build_object('committed', true);
END;
$verify$;
