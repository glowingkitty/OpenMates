SET LOCAL search_path TO pg_catalog;

-- Output producer registration, claim, completion and resolution. Reproduces the
-- chat-recovery-transaction producer operations; request shape and field limits
-- are validated in Rust, every authority, fence and idempotency rule runs here
-- inside one transaction per call. Encrypted output stays opaque.
DO $producers$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_recovery_producers'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat recovery producers role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_recovery_producers') IS NULL THEN
        CREATE ROLE om_data_chat_recovery_producers NOLOGIN NOINHERIT;
    END IF;
END;
$producers$;

CREATE FUNCTION public.openmates_prod_register(operation text, input jsonb) RETURNS jsonb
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
        SELECT * INTO protocol FROM public.chat_recovery_protocol_state WHERE id = 'chat-recovery' FOR UPDATE;
        IF NOT FOUND THEN
            INSERT INTO public.chat_recovery_protocol_state (id, protocol_epoch, sends_paused, legacy_in_flight,
                active_legacy_tasks, legacy_task_lifecycle)
            VALUES ('chat-recovery', 0, false, 0, '[]'::jsonb, '[]'::jsonb)
            RETURNING * INTO protocol;
        END IF;
        IF jsonb_typeof(protocol.active_legacy_tasks::jsonb) IS DISTINCT FROM 'array'
           OR jsonb_typeof(protocol.legacy_task_lifecycle::jsonb) IS DISTINCT FROM 'array'
           OR protocol.legacy_in_flight <> jsonb_array_length(protocol.active_legacy_tasks::jsonb) THEN
            PERFORM public.openmates_prod_fail('cutover_state_corrupt');
        END IF;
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

CREATE FUNCTION public.openmates_prod_verify_actor(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    actor_key text := input ->> 'actor_user_id';
    owner_hash text := input ->> 'hashed_user_id';
    chat_key uuid := (input ->> 'target_chat_id')::uuid;
    team text := input ->> 'hashed_team_id';
    actor record;
    chat public.chats%ROWTYPE;
BEGIN
    IF public.openmates_prod_hash(actor_key) <> owner_hash THEN
        PERFORM public.openmates_prod_fail('volatile_actor_not_found');
    END IF;
    PERFORM public.openmates_prod_unfenced(owner_hash);
    PERFORM public.openmates_prod_lock_chats(chat_key);
    SELECT * INTO actor FROM public.directus_users WHERE id::text = actor_key;
    IF NOT FOUND OR actor.status IS DISTINCT FROM 'active' THEN
        PERFORM public.openmates_prod_fail('volatile_actor_not_found');
    END IF;
    IF chat_key IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences WHERE id::text = chat_key::text) THEN
            PERFORM public.openmates_prod_fail('producer_chat_deleted');
        END IF;
        chat := public.openmates_prod_output_chat(chat_key, owner_hash);
        IF coalesce(nullif(chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(team, '') THEN
            PERFORM public.openmates_prod_fail('chat_not_found');
        END IF;
    ELSIF team IS NOT NULL THEN
        PERFORM public.openmates_lock_recovery_team_writer(team, owner_hash, false);
    END IF;
    RETURN jsonb_build_object('authorized', true);
END;
$f$;

REVOKE ALL ON FUNCTION public.openmates_prod_register(text,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_prod_verify_actor(jsonb) FROM PUBLIC;

-- complete_authorized_direct_skill, complete_authorized_standalone_asset,
-- complete_authorized_rerender, complete_authorized_direct_by_embed and one
-- reconcile item (each item commits in its own transaction, driven from Rust).
CREATE FUNCTION public.openmates_prod_complete(operation text, input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    now_ts timestamptz := clock_timestamp();
    task_key uuid := (input ->> 'task_uuid')::uuid;
    target_state text := CASE input ->> 'completion' WHEN 'published' THEN 'COMPLETED' ELSE 'FAILED' END;
    snapshot_direct public.chat_recovery_authorized_direct_skills%ROWTYPE;
    direct public.chat_recovery_authorized_direct_skills%ROWTYPE;
    snapshot_rerender public.chat_recovery_authorized_rerenders%ROWTYPE;
    rerender public.chat_recovery_authorized_rerenders%ROWTYPE;
    embed public.embeds%ROWTYPE;
    asset record;
    proof_ok boolean := false;
    proof_hash text;
    variants jsonb;
    variant jsonb;
    durable boolean := true;
    encryption_proof boolean := true;
    owner_hash text := input ->> 'hashed_user_id';
    chat_key uuid;
    embed_key uuid;
    wanted_version integer;
    direct_ids uuid[];
    rerender_ids uuid[];
    row_team text;
    subject text;
    kind text;
BEGIN
    IF operation = 'complete_authorized_direct_skill' THEN
        SELECT * INTO snapshot_direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key;
        IF FOUND THEN
            PERFORM public.openmates_prod_unfenced(snapshot_direct.hashed_user_id);
            PERFORM public.openmates_prod_lock_chats(snapshot_direct.target_chat_id);
        END IF;
        SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key FOR UPDATE;
        IF NOT FOUND OR direct.task_name IS DISTINCT FROM input ->> 'task_name'
           OR direct.kwargs_binding IS DISTINCT FROM input ->> 'kwargs_binding' THEN
            PERFORM public.openmates_prod_fail('producer_intent_not_found');
        END IF;
        IF direct.state = target_state THEN
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', target_state, 'idempotent', true);
        END IF;
        IF direct.state <> 'RUNNING' THEN PERFORM public.openmates_prod_fail('direct_skill_intent_invalidated'); END IF;
        PERFORM public.openmates_prod_direct_authority(direct);
        IF target_state = 'COMPLETED' THEN
            SELECT * INTO embed FROM public.embeds
            WHERE embed_id::text = direct.primary_embed_id::text AND hashed_user_id = direct.hashed_user_id LIMIT 1;
            IF NOT FOUND OR nullif(embed.encrypted_content::text, '') IS NULL
               OR (direct.target_chat_id IS NOT NULL
                   AND embed.hashed_chat_id IS DISTINCT FROM public.openmates_prod_hash(direct.target_chat_id::text))
               OR NOT public.openmates_prod_wrappers_ok(coalesce(embed.parent_embed_id::text, direct.primary_embed_id::text),
                      direct.hashed_user_id, direct.target_chat_id, direct.hashed_team_id) THEN
                PERFORM public.openmates_prod_fail('direct_skill_canonical_embed_missing');
            END IF;
        END IF;
        UPDATE public.chat_recovery_authorized_direct_skills SET state = target_state, completed_at = now_ts
        WHERE id = task_key AND state = 'RUNNING';
        RETURN jsonb_build_object('producer_intent_id', task_key, 'status', target_state, 'idempotent', false);
    ELSIF operation = 'complete_authorized_standalone_asset' THEN
        SELECT * INTO snapshot_direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key;
        IF FOUND THEN PERFORM public.openmates_prod_unfenced(snapshot_direct.hashed_user_id); END IF;
        SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key FOR UPDATE;
        IF NOT FOUND OR direct.task_name IS DISTINCT FROM input ->> 'task_name'
           OR direct.kwargs_binding IS DISTINCT FROM input ->> 'kwargs_binding' THEN
            PERFORM public.openmates_prod_fail('producer_intent_not_found');
        END IF;
        IF direct.target_chat_id IS NOT NULL OR direct.primary_message_id IS NOT NULL
           OR direct.primary_embed_id::text IS DISTINCT FROM input ->> 'asset_id' THEN
            PERFORM public.openmates_prod_fail('standalone_asset_intent_mismatch');
        END IF;
        IF direct.state NOT IN ('RUNNING', 'COMPLETED') THEN PERFORM public.openmates_prod_fail('direct_skill_intent_invalidated'); END IF;
        PERFORM public.openmates_prod_direct_authority(direct);
        SELECT * INTO asset FROM public.upload_files
        WHERE embed_id::text = direct.primary_embed_id::text AND user_id::text = direct.actor_user_id::text LIMIT 1;
        IF FOUND THEN
            variants := CASE jsonb_typeof(to_jsonb(asset.files_metadata))
                WHEN 'object' THEN (SELECT coalesce(jsonb_agg(value), '[]'::jsonb) FROM jsonb_each(to_jsonb(asset.files_metadata)))
                WHEN 'array' THEN to_jsonb(asset.files_metadata)
                ELSE '[]'::jsonb END;
            durable := jsonb_array_length(variants) > 0;
            FOR variant IN SELECT value FROM jsonb_array_elements(variants) LOOP
                IF jsonb_typeof(variant) IS DISTINCT FROM 'object'
                   OR jsonb_typeof(variant -> 's3_key') IS DISTINCT FROM 'string' OR (variant ->> 's3_key') = ''
                   OR (variant ->> 'size_bytes') IS NULL OR (variant ->> 'size_bytes') !~ '^\s*[0-9]+(\.0*)?\s*$'
                   OR (variant ->> 'size_bytes')::numeric <= 0
                   OR coalesce(variant ->> 'encryption', '') NOT IN ('', 'aes-gcm-nonce-prefixed-v1', 'chunked-aes-256-gcm-v1') THEN
                    durable := false;
                END IF;
                IF NOT (jsonb_typeof(variant -> 'encryption') = 'string' AND (variant ->> 'encryption') <> '') THEN
                    encryption_proof := false;
                END IF;
            END LOOP;
            IF NOT (nullif(asset.vault_wrapped_aes_key::text, '') IS NOT NULL
                    AND (nullif(asset.aes_nonce::text, '') IS NOT NULL OR encryption_proof)) THEN
                durable := false;
            END IF;
            IF asset.content_hash::text ~ '^[0-9a-f]{64}$' AND asset.file_size_bytes > 0 AND durable THEN
                proof_ok := true;
                proof_hash := asset.content_hash::text;
            END IF;
        END IF;
        IF NOT proof_ok THEN PERFORM public.openmates_prod_fail('standalone_asset_proof_missing'); END IF;
        IF direct.state = 'COMPLETED' THEN
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'COMPLETED',
                'asset_id', direct.primary_embed_id, 'content_hash', proof_hash, 'idempotent', true);
        END IF;
        UPDATE public.chat_recovery_authorized_direct_skills SET state = 'COMPLETED', completed_at = now_ts
        WHERE id = task_key AND state = 'RUNNING';
        RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'COMPLETED',
            'asset_id', direct.primary_embed_id, 'content_hash', proof_hash, 'idempotent', false);
    ELSIF operation = 'complete_authorized_rerender' THEN
        SELECT * INTO snapshot_rerender FROM public.chat_recovery_authorized_rerenders WHERE id = task_key;
        IF FOUND THEN
            PERFORM public.openmates_prod_unfenced(snapshot_rerender.hashed_user_id);
            PERFORM public.openmates_prod_lock_chats(snapshot_rerender.target_chat_id);
        END IF;
        SELECT * INTO rerender FROM public.chat_recovery_authorized_rerenders WHERE id = task_key FOR UPDATE;
        IF NOT FOUND OR rerender.task_name IS DISTINCT FROM input ->> 'task_name'
           OR rerender.kwargs_binding IS DISTINCT FROM input ->> 'kwargs_binding' THEN
            PERFORM public.openmates_prod_fail('producer_intent_not_found');
        END IF;
        IF rerender.state = target_state THEN
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', target_state, 'idempotent', true);
        END IF;
        IF rerender.state <> 'RUNNING' THEN PERFORM public.openmates_prod_fail('rerender_intent_invalidated'); END IF;
        PERFORM public.openmates_prod_unfenced(rerender.hashed_user_id);
        PERFORM public.openmates_prod_scoped_chat(rerender.target_chat_id, rerender.hashed_user_id, rerender.hashed_team_id);
        IF target_state = 'COMPLETED' THEN
            SELECT * INTO embed FROM public.embeds
            WHERE embed_id::text = rerender.primary_embed_id::text AND hashed_user_id = rerender.hashed_user_id LIMIT 1;
            IF NOT FOUND OR nullif(embed.encrypted_content::text, '') IS NULL
               OR embed.hashed_chat_id IS DISTINCT FROM public.openmates_prod_hash(rerender.target_chat_id::text)
               OR coalesce(nullif(embed.version_number, 0), 1) <> rerender.expected_embed_version + 1
               OR NOT public.openmates_prod_wrappers_ok(coalesce(embed.parent_embed_id::text, rerender.primary_embed_id::text),
                      rerender.hashed_user_id, rerender.target_chat_id, rerender.hashed_team_id) THEN
                PERFORM public.openmates_prod_fail('rerender_canonical_embed_missing');
            END IF;
        END IF;
        UPDATE public.chat_recovery_authorized_rerenders SET state = target_state, completed_at = now_ts
        WHERE id = task_key AND state = 'RUNNING';
        RETURN jsonb_build_object('producer_intent_id', task_key, 'status', target_state, 'idempotent', false);
    ELSIF operation = 'complete_authorized_direct_by_embed' THEN
        chat_key := (input ->> 'target_chat_id')::uuid;
        embed_key := (input ->> 'primary_embed_id')::uuid;
        wanted_version := (input ->> 'canonical_version')::integer;
        kind := input ->> 'intent_kind';
        PERFORM public.openmates_prod_unfenced(owner_hash);
        PERFORM public.openmates_prod_lock_chats(chat_key);
        IF kind = 'direct_skill' THEN
            SELECT array_agg(id) INTO direct_ids FROM (
                SELECT id FROM public.chat_recovery_authorized_direct_skills
                WHERE hashed_user_id = owner_hash AND primary_embed_id = embed_key
                  AND target_chat_id IS NOT DISTINCT FROM chat_key AND state = 'RUNNING' FOR UPDATE) locked;
        END IF;
        IF kind = 'rerender' AND chat_key IS NOT NULL THEN
            SELECT array_agg(id) INTO rerender_ids FROM (
                SELECT id FROM public.chat_recovery_authorized_rerenders
                WHERE hashed_user_id = owner_hash AND primary_embed_id = embed_key AND target_chat_id = chat_key
                  AND expected_embed_version = wanted_version - 1 AND state = 'RUNNING' FOR UPDATE) locked;
        END IF;
        IF coalesce(cardinality(direct_ids), 0) + coalesce(cardinality(rerender_ids), 0) = 0 THEN
            IF (kind = 'direct_skill' AND EXISTS (SELECT 1 FROM public.chat_recovery_authorized_direct_skills
                    WHERE hashed_user_id = owner_hash AND primary_embed_id = embed_key
                      AND target_chat_id IS NOT DISTINCT FROM chat_key AND state = 'COMPLETED')) THEN
                RETURN jsonb_build_object('completed', true, 'idempotent', true, 'intent_kind', 'direct_skill');
            END IF;
            IF kind = 'rerender' AND chat_key IS NOT NULL AND EXISTS (SELECT 1 FROM public.chat_recovery_authorized_rerenders
                    WHERE hashed_user_id = owner_hash AND primary_embed_id = embed_key AND target_chat_id = chat_key
                      AND expected_embed_version = wanted_version - 1 AND state = 'COMPLETED') THEN
                RETURN jsonb_build_object('completed', true, 'idempotent', true, 'intent_kind', 'rerender');
            END IF;
            RETURN jsonb_build_object('completed', false, 'reason_code', 'no_pending_intent');
        END IF;
        IF coalesce(cardinality(direct_ids), 0) + coalesce(cardinality(rerender_ids), 0) <> 1 THEN
            PERFORM public.openmates_prod_fail('producer_completion_ambiguous');
        END IF;
        IF coalesce(cardinality(direct_ids), 0) = 1 THEN
            SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = direct_ids[1] FOR UPDATE;
            PERFORM public.openmates_prod_direct_authority(direct);
            row_team := direct.hashed_team_id;
        ELSE
            SELECT * INTO rerender FROM public.chat_recovery_authorized_rerenders WHERE id = rerender_ids[1] FOR UPDATE;
            PERFORM public.openmates_prod_scoped_chat(chat_key, owner_hash, rerender.hashed_team_id);
            row_team := rerender.hashed_team_id;
        END IF;
        SELECT * INTO embed FROM public.embeds WHERE embed_id::text = embed_key::text AND hashed_user_id = owner_hash LIMIT 1;
        IF NOT FOUND OR nullif(embed.encrypted_content::text, '') IS NULL
           OR coalesce(nullif(embed.version_number, 0), 1) <> wanted_version
           OR (chat_key IS NOT NULL AND embed.hashed_chat_id IS DISTINCT FROM public.openmates_prod_hash(chat_key::text)) THEN
            PERFORM public.openmates_prod_fail('producer_canonical_embed_missing');
        END IF;
        IF NOT public.openmates_prod_wrappers_ok(coalesce(embed.parent_embed_id::text, embed_key::text), owner_hash, chat_key, row_team) THEN
            RETURN jsonb_build_object('completed', false, 'reason_code', 'pending_wrappers');
        END IF;
        IF coalesce(cardinality(direct_ids), 0) = 1 THEN
            UPDATE public.chat_recovery_authorized_direct_skills SET state = 'COMPLETED', completed_at = now_ts
            WHERE id = direct.id AND state = 'RUNNING';
        ELSE
            UPDATE public.chat_recovery_authorized_rerenders SET state = 'COMPLETED', completed_at = now_ts
            WHERE id = rerender.id AND state = 'RUNNING';
        END IF;
        RETURN jsonb_build_object('completed', true, 'intent_kind', CASE WHEN coalesce(cardinality(direct_ids), 0) = 1 THEN 'direct_skill' ELSE 'rerender' END);
    ELSIF operation = 'reconcile_candidates' THEN
        RETURN coalesce((SELECT jsonb_agg(to_jsonb(page) ORDER BY page.id) FROM (
            SELECT id, hashed_user_id, primary_embed_id, target_chat_id
            FROM public.chat_recovery_authorized_direct_skills
            WHERE state = 'RUNNING' AND (input ->> 'after_id' IS NULL OR id > (input ->> 'after_id')::uuid)
            ORDER BY id LIMIT (input ->> 'limit')::integer) page), '[]'::jsonb);
    END IF;
    -- reconcile_item: one candidate per transaction
    PERFORM public.openmates_prod_unfenced(input ->> 'hashed_user_id');
    PERFORM public.openmates_prod_lock_chats((input ->> 'target_chat_id')::uuid);
    SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = (input ->> 'id')::uuid FOR UPDATE;
    IF NOT FOUND OR direct.state <> 'RUNNING' THEN RETURN jsonb_build_object('outcome', 'skipped'); END IF;
    PERFORM public.openmates_prod_direct_authority(direct);
    SELECT * INTO embed FROM public.embeds
    WHERE embed_id::text = direct.primary_embed_id::text AND hashed_user_id = direct.hashed_user_id LIMIT 1;
    IF NOT FOUND OR nullif(embed.encrypted_content::text, '') IS NULL
       OR (direct.target_chat_id IS NOT NULL
           AND embed.hashed_chat_id IS DISTINCT FROM public.openmates_prod_hash(direct.target_chat_id::text))
       OR NOT public.openmates_prod_wrappers_ok(coalesce(embed.parent_embed_id::text, direct.primary_embed_id::text),
              direct.hashed_user_id, direct.target_chat_id, direct.hashed_team_id) THEN
        RETURN jsonb_build_object('outcome', 'pending');
    END IF;
    UPDATE public.chat_recovery_authorized_direct_skills SET state = 'COMPLETED', completed_at = now_ts
    WHERE id = direct.id AND state = 'RUNNING';
    RETURN jsonb_build_object('outcome', 'completed');
END;
$f$;
REVOKE ALL ON FUNCTION public.openmates_prod_complete(text,jsonb) FROM PUBLIC;

-- claim_authorized_direct_producer, verify_claimed_output_producer and
-- resolve_output_producer. Authority failures that the extension catches as
-- protocol errors become blocked results carrying the error code.
CREATE FUNCTION public.openmates_prod_resolve(operation text, input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    now_ts timestamptz := clock_timestamp();
    task_key uuid := (input ->> 'task_uuid')::uuid;
    task_name text := input ->> 'task_name';
    binding text := input ->> 'kwargs_binding';
    direct public.chat_recovery_authorized_direct_skills%ROWTYPE;
    rerender public.chat_recovery_authorized_rerenders%ROWTYPE;
    legacy public.chat_recovery_legacy_output_producers%ROWTYPE;
    producer public.chat_recovery_output_producers%ROWTYPE;
    output public.chat_recovery_outputs%ROWTYPE;
    kind text;
    err_state text;
    err_code text;
BEGIN
    IF operation = 'resolve_output_producer' THEN
        SELECT * INTO legacy FROM public.chat_recovery_legacy_output_producers WHERE id = task_key;
        IF FOUND THEN
            IF legacy.task_name IS DISTINCT FROM task_name OR legacy.kwargs_binding IS DISTINCT FROM binding THEN
                PERFORM public.openmates_prod_fail('producer_intent_not_found');
            END IF;
            PERFORM public.openmates_prod_unfenced(legacy.hashed_user_id);
            PERFORM public.openmates_prod_lock_chats(legacy.root_chat_id, legacy.target_chat_id);
            SELECT * INTO legacy FROM public.chat_recovery_legacy_output_producers WHERE id = task_key FOR UPDATE;
            IF NOT FOUND OR legacy.state <> 'PENDING' THEN
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED',
                    'reason_code', 'legacy_producer_already_claimed');
            END IF;
            BEGIN
                PERFORM public.openmates_prod_legacy_authority(legacy, now_ts);
            EXCEPTION WHEN OTHERS THEN
                GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_code = MESSAGE_TEXT;
                IF err_state NOT LIKE 'OM%' THEN RAISE; END IF;
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED', 'reason_code', err_code);
            END;
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'LEGACY_AUTHORIZED',
                'intent_kind', 'legacy_chat', 'context', jsonb_build_object(
                    'hashed_user_id', legacy.hashed_user_id, 'hashed_team_id', legacy.hashed_team_id,
                    'root_chat_id', legacy.root_chat_id, 'target_chat_id', legacy.target_chat_id,
                    'root_turn_id', legacy.root_turn_id, 'root_user_message_id', legacy.root_user_message_id,
                    'primary_message_id', legacy.primary_message_id, 'primary_embed_id', legacy.primary_embed_id));
        END IF;
        SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key;
        IF FOUND THEN
            PERFORM public.openmates_prod_unfenced(direct.hashed_user_id);
            PERFORM public.openmates_prod_lock_chats(direct.target_chat_id);
            SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key FOR UPDATE;
            IF direct.task_name IS DISTINCT FROM task_name OR direct.kwargs_binding IS DISTINCT FROM binding THEN
                PERFORM public.openmates_prod_fail('producer_intent_not_found');
            END IF;
            IF direct.state = 'COMPLETED' THEN
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'COMPLETED',
                    'reason_code', 'direct_skill_already_completed');
            END IF;
            IF direct.state <> 'PENDING' THEN
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED',
                    'reason_code', 'direct_skill_intent_invalidated');
            END IF;
            BEGIN
                PERFORM public.openmates_prod_direct_authority(direct);
            EXCEPTION WHEN OTHERS THEN
                GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_code = MESSAGE_TEXT;
                IF err_state NOT LIKE 'OM%' THEN RAISE; END IF;
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED', 'reason_code', err_code);
            END;
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'DIRECT_AUTHORIZED',
                'intent_kind', 'direct_skill', 'context', jsonb_build_object(
                    'hashed_user_id', direct.hashed_user_id, 'hashed_team_id', direct.hashed_team_id,
                    'target_chat_id', direct.target_chat_id, 'primary_message_id', direct.primary_message_id,
                    'primary_embed_id', direct.primary_embed_id));
        END IF;
        SELECT * INTO rerender FROM public.chat_recovery_authorized_rerenders WHERE id = task_key;
        IF FOUND THEN
            PERFORM public.openmates_prod_unfenced(rerender.hashed_user_id);
            PERFORM public.openmates_prod_lock_chats(rerender.target_chat_id);
            SELECT * INTO rerender FROM public.chat_recovery_authorized_rerenders WHERE id = task_key FOR UPDATE;
            IF rerender.task_name IS DISTINCT FROM task_name OR rerender.kwargs_binding IS DISTINCT FROM binding THEN
                PERFORM public.openmates_prod_fail('producer_intent_not_found');
            END IF;
            IF rerender.state <> 'PENDING' THEN
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED',
                    'reason_code', 'rerender_intent_invalidated');
            END IF;
            BEGIN
                PERFORM public.openmates_prod_rerender_authority(rerender);
            EXCEPTION WHEN OTHERS THEN
                GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_code = MESSAGE_TEXT;
                IF err_state NOT LIKE 'OM%' THEN RAISE; END IF;
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED', 'reason_code', err_code);
            END;
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'DIRECT_AUTHORIZED',
                'intent_kind', 'rerender', 'context', jsonb_build_object(
                    'hashed_user_id', rerender.hashed_user_id, 'hashed_team_id', rerender.hashed_team_id,
                    'target_chat_id', rerender.target_chat_id, 'primary_embed_id', rerender.primary_embed_id,
                    'primary_message_id', rerender.primary_message_id, 'source_version', rerender.source_version,
                    'expected_embed_version', rerender.expected_embed_version));
        END IF;
        producer := public.openmates_prod_registered(task_key, task_name, binding, true);
        BEGIN
            PERFORM public.openmates_prod_producer_authority(producer, true);
        EXCEPTION WHEN OTHERS THEN
            GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_code = MESSAGE_TEXT;
            IF err_state NOT LIKE 'OM%' THEN RAISE; END IF;
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED', 'reason_code', err_code);
        END;
        SELECT * INTO output FROM public.chat_recovery_outputs
        WHERE producer_intent_id = task_key AND producer_ordinal = 0 LIMIT 1;
        IF FOUND AND output.state NOT IN ('PENDING', 'ACKNOWLEDGED') THEN
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED',
                'reason_code', 'producer_output_preparing');
        END IF;
        IF NOT FOUND AND EXISTS (SELECT 1 FROM public.chat_recovery_outputs WHERE producer_intent_id = task_key) THEN
            RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED',
                'reason_code', 'partial_output_pending');
        END IF;
        RETURN jsonb_build_object('producer_intent_id', task_key,
            'status', CASE WHEN output.id IS NOT NULL THEN 'SEALED' ELSE 'PENDING' END,
            'context', jsonb_build_object(
                'hashed_user_id', producer.hashed_user_id, 'hashed_team_id', producer.hashed_team_id,
                'root_chat_id', producer.root_chat_id, 'target_chat_id', producer.target_chat_id,
                'turn_id', producer.turn_id, 'preflight_id', producer.preflight_id,
                'inference_task_id', producer.inference_task_id, 'chat_key_version', producer.chat_key_version,
                'recovery_public_key', producer.recovery_public_key, 'primary_embed_id', producer.primary_embed_id,
                'primary_message_id', producer.primary_message_id))
            || CASE WHEN output.id IS NOT NULL
                    THEN jsonb_build_object('record_id', output.id, 'output_state', output.state) ELSE '{}'::jsonb END;
    ELSIF operation = 'claim_authorized_direct_producer' THEN
        kind := NULL;
        SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key;
        IF FOUND THEN kind := 'direct_skill'; ELSE
            SELECT * INTO rerender FROM public.chat_recovery_authorized_rerenders WHERE id = task_key;
            IF FOUND THEN kind := 'rerender'; ELSE
                SELECT * INTO legacy FROM public.chat_recovery_legacy_output_producers WHERE id = task_key;
                IF FOUND THEN kind := 'legacy_chat'; END IF;
            END IF;
        END IF;
        IF kind IS NULL OR (kind = 'direct_skill' AND (direct.task_name IS DISTINCT FROM task_name OR direct.kwargs_binding IS DISTINCT FROM binding))
           OR (kind = 'rerender' AND (rerender.task_name IS DISTINCT FROM task_name OR rerender.kwargs_binding IS DISTINCT FROM binding))
           OR (kind = 'legacy_chat' AND (legacy.task_name IS DISTINCT FROM task_name OR legacy.kwargs_binding IS DISTINCT FROM binding)) THEN
            PERFORM public.openmates_prod_fail('producer_intent_not_found');
        END IF;
        IF kind = 'direct_skill' THEN
            PERFORM public.openmates_prod_unfenced(direct.hashed_user_id);
            PERFORM public.openmates_prod_lock_chats(direct.target_chat_id);
            SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key FOR UPDATE;
            IF direct.state <> 'PENDING' THEN
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED', 'claimed', false,
                    'reason_code', 'direct_intent_already_claimed');
            END IF;
            PERFORM public.openmates_prod_direct_authority(direct);
            UPDATE public.chat_recovery_authorized_direct_skills SET state = 'RUNNING', started_at = now_ts
            WHERE id = task_key AND state = 'PENDING';
        ELSIF kind = 'rerender' THEN
            PERFORM public.openmates_prod_unfenced(rerender.hashed_user_id);
            PERFORM public.openmates_prod_lock_chats(rerender.target_chat_id);
            SELECT * INTO rerender FROM public.chat_recovery_authorized_rerenders WHERE id = task_key FOR UPDATE;
            IF rerender.state <> 'PENDING' THEN
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED', 'claimed', false,
                    'reason_code', 'direct_intent_already_claimed');
            END IF;
            PERFORM public.openmates_prod_rerender_authority(rerender);
            UPDATE public.chat_recovery_authorized_rerenders SET state = 'RUNNING', started_at = now_ts
            WHERE id = task_key AND state = 'PENDING';
        ELSE
            PERFORM public.openmates_prod_unfenced(legacy.hashed_user_id);
            PERFORM public.openmates_prod_lock_chats(legacy.root_chat_id, legacy.target_chat_id);
            SELECT * INTO legacy FROM public.chat_recovery_legacy_output_producers WHERE id = task_key FOR UPDATE;
            IF legacy.state <> 'PENDING' THEN
                RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'BLOCKED', 'claimed', false,
                    'reason_code', 'direct_intent_already_claimed');
            END IF;
            PERFORM public.openmates_prod_legacy_authority(legacy, now_ts);
            UPDATE public.chat_recovery_legacy_output_producers SET state = 'RUNNING', started_at = now_ts
            WHERE id = task_key AND state = 'PENDING';
        END IF;
        RETURN jsonb_build_object('producer_intent_id', task_key, 'status', 'RUNNING', 'claimed', true, 'intent_kind', kind);
    END IF;
    -- verify_claimed_output_producer
    SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key;
    IF FOUND THEN kind := 'direct_skill'; ELSE
        SELECT * INTO rerender FROM public.chat_recovery_authorized_rerenders WHERE id = task_key;
        IF FOUND THEN kind := 'rerender'; ELSE
            SELECT * INTO legacy FROM public.chat_recovery_legacy_output_producers WHERE id = task_key;
            IF FOUND THEN kind := 'legacy_chat'; END IF;
        END IF;
    END IF;
    IF kind IS NULL OR (kind = 'direct_skill' AND (direct.task_name IS DISTINCT FROM task_name OR direct.kwargs_binding IS DISTINCT FROM binding))
       OR (kind = 'rerender' AND (rerender.task_name IS DISTINCT FROM task_name OR rerender.kwargs_binding IS DISTINCT FROM binding))
       OR (kind = 'legacy_chat' AND (legacy.task_name IS DISTINCT FROM task_name OR legacy.kwargs_binding IS DISTINCT FROM binding)) THEN
        PERFORM public.openmates_prod_fail('producer_intent_not_found');
    END IF;
    IF kind = 'direct_skill' THEN
        PERFORM public.openmates_prod_unfenced(direct.hashed_user_id);
        PERFORM public.openmates_prod_lock_chats(direct.target_chat_id);
        SELECT * INTO direct FROM public.chat_recovery_authorized_direct_skills WHERE id = task_key FOR UPDATE;
        IF NOT FOUND OR direct.state <> 'RUNNING' THEN
            RETURN jsonb_build_object('producer_intent_id', task_key, 'authorized', false, 'reason_code', 'producer_not_running');
        END IF;
    ELSIF kind = 'rerender' THEN
        PERFORM public.openmates_prod_unfenced(rerender.hashed_user_id);
        PERFORM public.openmates_prod_lock_chats(rerender.target_chat_id);
        SELECT * INTO rerender FROM public.chat_recovery_authorized_rerenders WHERE id = task_key FOR UPDATE;
        IF NOT FOUND OR rerender.state <> 'RUNNING' THEN
            RETURN jsonb_build_object('producer_intent_id', task_key, 'authorized', false, 'reason_code', 'producer_not_running');
        END IF;
    ELSE
        PERFORM public.openmates_prod_unfenced(legacy.hashed_user_id);
        PERFORM public.openmates_prod_lock_chats(legacy.root_chat_id, legacy.target_chat_id);
        SELECT * INTO legacy FROM public.chat_recovery_legacy_output_producers WHERE id = task_key FOR UPDATE;
        IF NOT FOUND OR legacy.state <> 'RUNNING' THEN
            RETURN jsonb_build_object('producer_intent_id', task_key, 'authorized', false, 'reason_code', 'producer_not_running');
        END IF;
    END IF;
    BEGIN
        IF kind = 'direct_skill' THEN PERFORM public.openmates_prod_direct_authority(direct);
        ELSIF kind = 'rerender' THEN
            -- The expected source head may already have advanced: only chat and Team authority apply.
            PERFORM public.openmates_prod_scoped_chat(rerender.target_chat_id, rerender.hashed_user_id, rerender.hashed_team_id);
        ELSE PERFORM public.openmates_prod_legacy_authority(legacy, now_ts); END IF;
    EXCEPTION WHEN OTHERS THEN
        GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_code = MESSAGE_TEXT;
        IF err_state NOT LIKE 'OM%' THEN RAISE; END IF;
        RETURN jsonb_build_object('producer_intent_id', task_key, 'authorized', false, 'reason_code', err_code);
    END;
    RETURN jsonb_build_object('producer_intent_id', task_key, 'authorized', true, 'status', 'RUNNING', 'intent_kind', kind);
END;
$f$;
REVOKE ALL ON FUNCTION public.openmates_prod_resolve(text,jsonb) FROM PUBLIC;

-- register_output_producer_child, close_output_producer,
-- classify_untagged_output_producer and get_producer_output.
CREATE FUNCTION public.openmates_prod_children(operation text, input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    now_ts timestamptz := clock_timestamp();
    intent_key uuid := (input ->> 'producer_intent_id')::uuid;
    producer public.chat_recovery_output_producers%ROWTYPE;
    duplicate public.chat_recovery_output_producer_children%ROWTYPE;
    child public.chat_recovery_output_producer_children%ROWTYPE;
    requested integer := (input ->> 'ordinal')::integer;
    chosen integer;
    expected jsonb := input -> 'expected_children';
    registered jsonb;
    output_count integer;
    bad_output integer;
    preflight public.chat_turn_preflights%ROWTYPE;
    orchestration_child public.sub_chat_orchestration_children%ROWTYPE;
    orchestration public.sub_chat_orchestrations%ROWTYPE;
    owner_hash text := input ->> 'hashed_user_id';
    chat_key uuid := (input ->> 'target_chat_id')::uuid;
    message_id text := input ->> 'primary_message_id';
    err_state text;
    err_code text;
    wanted_ordinal integer;
    output public.chat_recovery_outputs%ROWTYPE;
    message_hash text := input ->> 'hashed_message_id';
BEGIN
    IF operation = 'classify_untagged_output_producer' THEN
        BEGIN
            PERFORM public.openmates_prod_unfenced(owner_hash);
            IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences WHERE id::text = chat_key::text) THEN
                RETURN jsonb_build_object('status', 'BLOCKED', 'reason_code', 'producer_chat_deleted');
            END IF;
            PERFORM public.openmates_prod_output_chat(chat_key, owner_hash);
        EXCEPTION WHEN OTHERS THEN
            GET STACKED DIAGNOSTICS err_state = RETURNED_SQLSTATE, err_code = MESSAGE_TEXT;
            IF err_state NOT LIKE 'OM%' THEN RAISE; END IF;
            RETURN jsonb_build_object('status', 'BLOCKED', 'reason_code', err_code);
        END;
        SELECT * INTO preflight FROM public.chat_turn_preflights WHERE user_message_id = message_id LIMIT 1;
        IF FOUND THEN
            IF preflight.hashed_user_id IS DISTINCT FROM owner_hash OR preflight.chat_id::text IS DISTINCT FROM chat_key::text
               OR preflight.deletion_invalidated_at IS NOT NULL OR preflight.state NOT IN ('RUNNING', 'TERMINAL') THEN
                RETURN jsonb_build_object('status', 'BLOCKED', 'reason_code', 'producer_preflight_invalid');
            END IF;
            RETURN jsonb_build_object('status', 'ADMITTED_UNTAGGED', 'preflight_id', preflight.id);
        END IF;
        SELECT * INTO orchestration_child FROM public.sub_chat_orchestration_children
        WHERE child_chat_id::text = chat_key::text AND user_message_id = message_id LIMIT 1;
        IF FOUND THEN
            SELECT * INTO orchestration FROM public.sub_chat_orchestrations WHERE id::text = orchestration_child.orchestration_id::text;
            -- Orchestration roots carry no inference task id: the extension's root
            -- preflight lookup has no usable key, so the child is never admitted here.
            RETURN jsonb_build_object('status', 'BLOCKED', 'reason_code', 'producer_preflight_invalid');
        END IF;
        RETURN jsonb_build_object('status', 'UNRELATED');
    ELSIF operation = 'register_output_producer_child' THEN
        producer := public.openmates_prod_registered(intent_key, input ->> 'task_name', input ->> 'kwargs_binding', false);
        IF requested IS NOT NULL AND (requested < 1 OR requested > producer.max_children) THEN
            PERFORM public.openmates_prod_fail('invalid_producer_ordinal');
        END IF;
        PERFORM public.openmates_prod_producer_authority(producer, true);
        SELECT * INTO duplicate FROM public.chat_recovery_output_producer_children
        WHERE producer_intent_id = intent_key AND subject_id::text = input ->> 'subject_id'
          AND output_kind = input ->> 'output_kind' AND output_version = (input ->> 'output_version')::integer LIMIT 1;
        IF FOUND THEN
            IF requested IS NOT NULL AND requested <> duplicate.ordinal THEN PERFORM public.openmates_prod_fail('producer_child_mismatch'); END IF;
            RETURN jsonb_build_object('producer_intent_id', intent_key, 'ordinal', duplicate.ordinal, 'idempotent', true);
        END IF;
        IF producer.registration_closed_at IS NOT NULL THEN PERFORM public.openmates_prod_fail('producer_registration_closed'); END IF;
        IF producer.primary_embed_id::text = input ->> 'subject_id' AND producer.primary_output_kind = input ->> 'output_kind'
           AND producer.primary_output_version = (input ->> 'output_version')::integer THEN
            PERFORM public.openmates_prod_fail('producer_child_duplicate');
        END IF;
        chosen := coalesce(requested, (SELECT min(slot) FROM generate_series(1, producer.max_children) AS slots(slot)
            WHERE NOT EXISTS (SELECT 1 FROM public.chat_recovery_output_producer_children used
                              WHERE used.producer_intent_id = intent_key AND used.ordinal = slot)));
        IF chosen IS NULL OR chosen = 0 THEN PERFORM public.openmates_prod_fail('producer_child_limit'); END IF;
        IF EXISTS (SELECT 1 FROM public.chat_recovery_output_producer_children
                   WHERE producer_intent_id = intent_key AND ordinal = chosen) THEN
            PERFORM public.openmates_prod_fail('producer_child_mismatch');
        END IF;
        INSERT INTO public.chat_recovery_output_producer_children
            (id, producer_intent_id, ordinal, subject_id, output_kind, output_version, registered_at)
        VALUES (gen_random_uuid(), intent_key, chosen, (input ->> 'subject_id')::uuid, input ->> 'output_kind',
                (input ->> 'output_version')::integer, now_ts);
        RETURN jsonb_build_object('producer_intent_id', intent_key, 'ordinal', chosen, 'idempotent', false);
    ELSIF operation = 'close_output_producer' THEN
        producer := public.openmates_prod_registered(intent_key, input ->> 'task_name', input ->> 'kwargs_binding', true);
        PERFORM public.openmates_prod_producer_authority(producer, true);
        SELECT coalesce(jsonb_agg(jsonb_build_object('subject_id', subject_id, 'output_kind', output_kind,
                   'output_version', output_version)), '[]'::jsonb) INTO registered
        FROM public.chat_recovery_output_producer_children WHERE producer_intent_id = intent_key;
        IF jsonb_array_length(registered) <> jsonb_array_length(expected)
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(registered) a(v) WHERE NOT EXISTS (
                SELECT 1 FROM jsonb_array_elements(expected) b(v) WHERE b.v = a.v)) THEN
            PERFORM public.openmates_prod_fail('producer_manifest_mismatch');
        END IF;
        SELECT count(*), count(*) FILTER (WHERE NOT (
            (CASE WHEN o.producer_ordinal = 0
                  THEN (o.subject_id::text = producer.primary_embed_id::text AND o.output_kind = producer.primary_output_kind
                        AND o.output_version = producer.primary_output_version)
                  ELSE EXISTS (SELECT 1 FROM public.chat_recovery_output_producer_children c
                               WHERE c.producer_intent_id = intent_key AND c.ordinal = o.producer_ordinal
                                 AND c.subject_id::text = o.subject_id::text AND c.output_kind = o.output_kind
                                 AND c.output_version = o.output_version) END)
            AND o.deleted_at IS NULL AND o.state IN ('PENDING', 'ACKNOWLEDGED')))
        INTO output_count, bad_output
        FROM public.chat_recovery_outputs o WHERE o.producer_intent_id = intent_key;
        IF output_count <> jsonb_array_length(registered) + 1 OR bad_output > 0 THEN
            PERFORM public.openmates_prod_fail('producer_manifest_unsealed');
        END IF;
        IF producer.registration_closed_at IS NOT NULL THEN
            IF producer.expected_children_manifest IS DISTINCT FROM input ->> 'manifest_text' THEN
                PERFORM public.openmates_prod_fail('producer_manifest_mismatch');
            END IF;
            RETURN jsonb_build_object('producer_intent_id', intent_key, 'status', producer.state, 'idempotent', true);
        END IF;
        UPDATE public.chat_recovery_output_producers
        SET registration_closed_at = now_ts, expected_children_manifest = input ->> 'manifest_text'
        WHERE id = intent_key;
        -- maybeCompleteOutputProducer
        SELECT * INTO producer FROM public.chat_recovery_output_producers WHERE id = intent_key FOR UPDATE;
        IF producer.state = 'PENDING' AND producer.registration_closed_at IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM public.chat_recovery_outputs o WHERE o.producer_intent_id = intent_key
                AND (o.state <> 'ACKNOWLEDGED' OR NOT (o.producer_ordinal = 0 OR EXISTS (
                     SELECT 1 FROM public.chat_recovery_output_producer_children c
                     WHERE c.producer_intent_id = intent_key AND c.ordinal = o.producer_ordinal)))) THEN
            UPDATE public.chat_recovery_output_producers SET state = 'COMPLETED', completed_at = now_ts
            WHERE id = intent_key AND state = 'PENDING';
        END IF;
        SELECT * INTO producer FROM public.chat_recovery_output_producers WHERE id = intent_key;
        RETURN jsonb_build_object('producer_intent_id', intent_key, 'status', producer.state, 'idempotent', false);
    END IF;
    -- get_producer_output
    wanted_ordinal := (input ->> 'ordinal')::integer;
    producer := public.openmates_prod_registered(intent_key, input ->> 'task_name', input ->> 'kwargs_binding', true);
    PERFORM public.openmates_prod_producer_authority(producer, true);
    IF wanted_ordinal <> 0 THEN
        IF wanted_ordinal < 1 OR wanted_ordinal > producer.max_children THEN PERFORM public.openmates_prod_fail('invalid_producer_ordinal'); END IF;
        IF NOT EXISTS (SELECT 1 FROM public.chat_recovery_output_producer_children c
                       WHERE c.producer_intent_id = intent_key AND c.ordinal = wanted_ordinal) THEN
            PERFORM public.openmates_prod_fail('producer_child_not_registered');
        END IF;
    END IF;
    SELECT * INTO output FROM public.chat_recovery_outputs
    WHERE producer_intent_id = intent_key AND producer_ordinal = wanted_ordinal LIMIT 1;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'ABSENT'); END IF;
    IF output.deleted_at IS NOT NULL OR output.state = 'DELETED' THEN PERFORM public.openmates_prod_fail('producer_output_invalidated'); END IF;
    IF output.hashed_message_id IS DISTINCT FROM message_hash THEN PERFORM public.openmates_prod_fail('producer_content_mismatch'); END IF;
    IF public.openmates_prod_message_fenced(output.hashed_user_id, output.target_chat_id::uuid, message_hash) THEN
        PERFORM public.openmates_prod_fail('message_output_deleted');
    END IF;
    IF NOT (input ? 'content_commitment') THEN
        RETURN jsonb_build_object('status', output.state, 'record_id', output.id);
    END IF;
    IF output.content_commitment IS DISTINCT FROM input ->> 'content_commitment' THEN
        PERFORM public.openmates_prod_fail('producer_content_mismatch');
    END IF;
    RETURN jsonb_build_object('status', output.state, 'record_id', output.id, 'idempotent', true,
        'sealed_payload', CASE WHEN output.state = 'PENDING' THEN to_jsonb(output.sealed_payload) END,
        'payload_storage', to_jsonb(output.payload_storage),
        'payload_s3_key', CASE WHEN output.state = 'PENDING' THEN to_jsonb(output.payload_s3_key) END,
        'payload_size_bytes', to_jsonb(output.payload_size_bytes),
        'sealed_payload_digest', to_jsonb(output.sealed_payload_digest),
        'payload_verified_regions', to_jsonb(output.payload_verified_regions));
END;
$f$;
REVOKE ALL ON FUNCTION public.openmates_prod_children(text,jsonb) FROM PUBLIC;

CREATE FUNCTION public.openmates_write_chat_recovery_producers(operation text, input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    RETURN CASE
        WHEN operation IN ('register_output_producer', 'register_legacy_output_producer',
                           'register_authorized_rerender', 'register_authorized_direct_skill')
            THEN public.openmates_prod_register(operation, input)
        WHEN operation = 'verify_volatile_output_actor' THEN public.openmates_prod_verify_actor(input)
        WHEN operation IN ('complete_authorized_direct_skill', 'complete_authorized_standalone_asset',
                           'complete_authorized_rerender', 'complete_authorized_direct_by_embed',
                           'reconcile_candidates', 'reconcile_item')
            THEN public.openmates_prod_complete(operation, input)
        WHEN operation IN ('claim_authorized_direct_producer', 'verify_claimed_output_producer', 'resolve_output_producer')
            THEN public.openmates_prod_resolve(operation, input)
        WHEN operation IN ('register_output_producer_child', 'close_output_producer',
                           'classify_untagged_output_producer', 'get_producer_output')
            THEN public.openmates_prod_children(operation, input)
        ELSE NULL END;
END;
$f$;
REVOKE ALL ON FUNCTION public.openmates_write_chat_recovery_producers(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_recovery_producers(text,jsonb) TO om_data_chat_recovery_producers;
GRANT USAGE ON SCHEMA public TO om_data_chat_recovery_producers;
