SET LOCAL search_path TO pg_catalog;

-- Sealed recovery job creation and recovery invalidation for chat deletion and rewind.
-- Reproduces chat-recovery-transaction createSealedJob, invalidateDeletion, invalidateRewind and
-- their helpers (validateEnvelope, invalidateRecoveryState, assertNoPendingTeamAccountRecovery,
-- assertEmptyCallCleanup, authorizedTeamDeleter, messageDeletionFenceId).
-- Reuses the field validators and chat/account helpers of 0078 (openmates_rj_*) and the error
-- raiser of 0090 (openmates_turn_fail). The entry function belongs to the chat turn admission role.
-- Named deviations: the operational event id and every clock value come from the database.

-- validateEnvelope: one base64url field. Canonical, unpadded, decoded length within [min, max].
CREATE FUNCTION public.openmates_jobs_b64url(value jsonb, min_bytes integer, max_bytes integer, max_text integer)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    encoded text;
    decoded bytea;
BEGIN
    IF jsonb_typeof(value) IS DISTINCT FROM 'string' OR (value #>> '{}') = ''
       OR octet_length(value #>> '{}') > max_text THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
    END IF;
    encoded := value #>> '{}';
    IF encoded !~ '^[A-Za-z0-9_-]+$' OR length(encoded) % 4 = 1 THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
    END IF;
    BEGIN
        decoded := decode(translate(encoded, '-_', '+/') || repeat('=', (4 - length(encoded) % 4) % 4), 'base64');
    EXCEPTION WHEN data_exception THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
    END;
    IF octet_length(decoded) < min_bytes OR octet_length(decoded) > max_bytes
       OR translate(replace(replace(encode(decoded, 'base64'), E'\n', ''), '=', ''), '+/', '-_') <> encoded THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
    END IF;
END;
$f$;

-- validateEnvelope: the serialized sealed payload, returned unchanged.
CREATE FUNCTION public.openmates_jobs_envelope(body jsonb)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    serialized text;
    hybrid boolean;
    fields text[];
    field text;
    envelope jsonb;
BEGIN
    IF jsonb_typeof(body -> 'sealed_payload') IS DISTINCT FROM 'string' OR (body ->> 'sealed_payload') = ''
       OR octet_length(body ->> 'sealed_payload') > 24 * 1024 * 1024 THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
    END IF;
    serialized := body ->> 'sealed_payload';
    hybrid := serialized ~ '"ct"\s*:';
    fields := CASE WHEN hybrid THEN ARRAY['v', 'ct', 'nonce', 'ciphertext']
                   ELSE ARRAY['v', 'epk', 'nonce', 'ciphertext'] END;
    FOREACH field IN ARRAY fields LOOP
        IF (SELECT count(*) FROM regexp_matches(serialized, '"' || field || '"\s*:', 'g')) <> 1 THEN
            PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
        END IF;
    END LOOP;
    BEGIN
        envelope := serialized::jsonb;
    EXCEPTION WHEN invalid_text_representation OR untranslatable_character THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
    END;
    IF jsonb_typeof(envelope) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(envelope) AS key WHERE key <> ALL (fields))
       OR NOT (envelope ?& fields) THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
    END IF;
    IF envelope -> 'v' IS DISTINCT FROM to_jsonb(CASE WHEN hybrid THEN 3 ELSE 1 END) THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_sealed_payload');
    END IF;
    IF hybrid THEN
        PERFORM public.openmates_jobs_b64url(envelope -> 'ct', 1120, 1120, 1496);
    ELSE
        PERFORM public.openmates_jobs_b64url(envelope -> 'epk', 32, 32, 45);
    END IF;
    PERFORM public.openmates_jobs_b64url(envelope -> 'nonce', 12, 12, 18);
    PERFORM public.openmates_jobs_b64url(envelope -> 'ciphertext', 16, 16 * 1024 * 1024 + 16, 22369645);
    RETURN serialized;
END;
$f$;

-- createSealedJob.
CREATE FUNCTION public.openmates_jobs_create_sealed(body jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    v_owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    v_chat uuid := public.openmates_rj_uuid(body, 'chat_id', 'invalid_chat_id');
    v_turn uuid := public.openmates_rj_uuid(body, 'turn_id', 'invalid_turn_id');
    v_preflight uuid := public.openmates_rj_uuid(body, 'preflight_id', 'invalid_preflight_id');
    v_task uuid := public.openmates_rj_uuid(body, 'inference_task_id', 'invalid_task_id');
    v_message text := public.openmates_rj_text(body, 'assistant_message_id', 'invalid_message_id', 255);
    v_version integer := public.openmates_rj_int(body, 'chat_key_version', 'invalid_key_version');
    v_job_id uuid := public.openmates_rj_uuid(body, 'job_id', 'invalid_job_id');
    v_payload text := public.openmates_jobs_envelope(body);
    v_digest text := public.openmates_turn_sha256(v_payload);
    v_now timestamptz := date_trunc('milliseconds', clock_timestamp());
    v_expires timestamptz := v_now + interval '7 days';
    v_existing public.chat_completion_recovery_jobs%ROWTYPE;
    v_preflight_row public.chat_turn_preflights%ROWTYPE;
    v_chat_row public.chats%ROWTYPE;
BEGIN
    PERFORM public.openmates_rj_unfenced_account(v_owner);
    PERFORM public.openmates_rj_lock('chat-recovery-delete:' || v_chat::text);
    SELECT * INTO v_existing FROM public.chat_completion_recovery_jobs WHERE id = v_job_id FOR UPDATE;
    IF FOUND THEN
        IF v_existing.hashed_user_id IS DISTINCT FROM v_owner OR v_existing.chat_id IS DISTINCT FROM v_chat
           OR v_existing.turn_id IS DISTINCT FROM v_turn OR v_existing.preflight_id IS DISTINCT FROM v_preflight
           OR v_existing.inference_task_id IS DISTINCT FROM v_task
           OR v_existing.assistant_message_id IS DISTINCT FROM v_message
           OR v_existing.chat_key_version IS DISTINCT FROM v_version
           OR (v_existing.state IS DISTINCT FROM 'TERMINAL' AND v_existing.sealed_payload_digest IS DISTINCT FROM v_digest) THEN
            PERFORM public.openmates_turn_fail(409, 'sealed_job_mismatch');
        END IF;
        v_chat_row := public.openmates_rj_output_chat(v_existing.chat_id, v_owner, true);
        RETURN jsonb_build_object('job_id', v_existing.id, 'state', v_existing.state,
            'expires_at', public.openmates_rj_ms(v_existing.expires_at));
    END IF;
    SELECT * INTO v_preflight_row FROM public.chat_turn_preflights WHERE id = v_preflight FOR UPDATE;
    IF NOT FOUND OR v_preflight_row.state IS DISTINCT FROM 'RUNNING' OR v_preflight_row.deletion_invalidated_at IS NOT NULL
       OR v_preflight_row.hashed_user_id IS DISTINCT FROM v_owner OR v_preflight_row.chat_id IS DISTINCT FROM v_chat
       OR v_preflight_row.turn_id IS DISTINCT FROM v_turn OR v_preflight_row.inference_task_id IS DISTINCT FROM v_task
       OR v_preflight_row.chat_key_version IS DISTINCT FROM v_version THEN
        PERFORM public.openmates_turn_fail(409, 'inference_not_running');
    END IF;
    v_chat_row := public.openmates_rj_output_chat(v_chat, v_owner, true);
    INSERT INTO public.chat_completion_recovery_jobs (id, hashed_user_id, chat_id, turn_id, preflight_id,
        inference_task_id, assistant_message_id, chat_key_version, sealed_payload, sealed_payload_digest,
        state, lease_generation, created_at, expires_at)
    VALUES (v_job_id, v_owner, v_chat, v_turn, v_preflight, v_task, v_message, v_version, v_payload, v_digest,
        'AVAILABLE', 0, v_now, v_expires);
    RETURN jsonb_build_object('job_id', v_job_id, 'state', 'AVAILABLE', 'expires_at', public.openmates_rj_ms(v_expires));
END;
$f$;

-- invalidateRecoveryState: every update/delete of the extension, in the same order and scope.
CREATE FUNCTION public.openmates_jobs_invalidate_state(owner_hash text, chat_key uuid, team_hash text, now_ts timestamptz)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    batches integer := 0;
    producers integer := 0;
    producers_part integer;
    rerenders integer := 0;
    direct_skills integer := 0;
    legacy_producers integer := 0;
    legacy_part integer;
    deleted_metadata integer := 0;
    deleted_jobs integer := 0;
    deleted_outbox integer := 0;
    deleted_preflights integer := 0;
    outputs integer := 0;
    outputs_part integer;
BEGIN
    UPDATE public.chat_recovery_legacy_batch_claims SET state = 'INVALIDATED', invalidated_at = now_ts
     WHERE CASE WHEN team_hash IS NOT NULL THEN hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
       AND state IN ('PREPARED', 'CLAIMED')
       AND CASE WHEN chat_key IS NOT NULL THEN chat_id = chat_key ELSE hashed_team_id IS NULL END;
    GET DIAGNOSTICS batches = ROW_COUNT;

    IF chat_key IS NOT NULL THEN
        UPDATE public.chat_recovery_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
         WHERE CASE WHEN team_hash IS NOT NULL THEN hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
           AND root_chat_id = chat_key AND state = 'PENDING';
        GET DIAGNOSTICS producers_part = ROW_COUNT;
        producers := producers_part;
        UPDATE public.chat_recovery_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
         WHERE CASE WHEN team_hash IS NOT NULL THEN hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
           AND target_chat_id = chat_key AND state = 'PENDING';
        GET DIAGNOSTICS producers_part = ROW_COUNT;
        producers := producers + producers_part;
    ELSE
        UPDATE public.chat_recovery_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
         WHERE hashed_user_id = owner_hash AND state = 'PENDING';
        GET DIAGNOSTICS producers = ROW_COUNT;
    END IF;

    UPDATE public.chat_recovery_authorized_rerenders SET state = 'INVALIDATED', invalidated_at = now_ts
     WHERE CASE WHEN team_hash IS NOT NULL THEN hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
       AND state IN ('PENDING', 'RUNNING')
       AND (chat_key IS NULL OR target_chat_id = chat_key);
    GET DIAGNOSTICS rerenders = ROW_COUNT;

    UPDATE public.chat_recovery_authorized_direct_skills SET state = 'INVALIDATED', invalidated_at = now_ts
     WHERE CASE WHEN team_hash IS NOT NULL THEN hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
       AND state IN ('PENDING', 'RUNNING')
       AND CASE WHEN chat_key IS NOT NULL THEN target_chat_id = chat_key ELSE hashed_team_id IS NULL END;
    GET DIAGNOSTICS direct_skills = ROW_COUNT;

    IF chat_key IS NOT NULL THEN
        UPDATE public.chat_recovery_legacy_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
         WHERE CASE WHEN team_hash IS NOT NULL THEN hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
           AND state IN ('PENDING', 'RUNNING') AND root_chat_id = chat_key;
        GET DIAGNOSTICS legacy_part = ROW_COUNT;
        legacy_producers := legacy_part;
        UPDATE public.chat_recovery_legacy_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
         WHERE CASE WHEN team_hash IS NOT NULL THEN hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
           AND state IN ('PENDING', 'RUNNING') AND target_chat_id = chat_key;
        GET DIAGNOSTICS legacy_part = ROW_COUNT;
        legacy_producers := legacy_producers + legacy_part;
    ELSE
        UPDATE public.chat_recovery_legacy_output_producers SET state = 'INVALIDATED', invalidated_at = now_ts
         WHERE hashed_user_id = owner_hash AND state IN ('PENDING', 'RUNNING') AND hashed_team_id IS NULL;
        GET DIAGNOSTICS legacy_producers = ROW_COUNT;
    END IF;

    -- A Team deletion invalidates every member's work for this globally unique chat id; a
    -- personal or account invalidation stays owner scoped.
    DELETE FROM public.chat_metadata_recovery_jobs
     WHERE CASE WHEN team_hash IS NOT NULL THEN chat_id = chat_key ELSE hashed_user_id = owner_hash END
       AND (team_hash IS NOT NULL OR chat_key IS NULL OR chat_id = chat_key);
    GET DIAGNOSTICS deleted_metadata = ROW_COUNT;
    DELETE FROM public.chat_completion_recovery_jobs
     WHERE CASE WHEN team_hash IS NOT NULL THEN chat_id = chat_key ELSE hashed_user_id = owner_hash END
       AND (team_hash IS NOT NULL OR chat_key IS NULL OR chat_id = chat_key);
    GET DIAGNOSTICS deleted_jobs = ROW_COUNT;
    IF deleted_jobs > 0 THEN
        INSERT INTO public.operational_monitoring_events (id, event_type, count, occurred_at)
        VALUES (gen_random_uuid(), 'recovery_jobs_invalidated', deleted_jobs, now_ts);
    END IF;
    DELETE FROM public.chat_inference_outbox
     WHERE CASE WHEN team_hash IS NOT NULL THEN chat_id = chat_key ELSE hashed_user_id = owner_hash END
       AND (team_hash IS NOT NULL OR chat_key IS NULL OR chat_id = chat_key);
    GET DIAGNOSTICS deleted_outbox = ROW_COUNT;
    DELETE FROM public.chat_turn_preflights
     WHERE CASE WHEN team_hash IS NOT NULL THEN chat_id = chat_key ELSE hashed_user_id = owner_hash END
       AND (team_hash IS NOT NULL OR chat_key IS NULL OR chat_id = chat_key);
    GET DIAGNOSTICS deleted_preflights = ROW_COUNT;

    IF chat_key IS NOT NULL THEN
        UPDATE public.chat_recovery_outputs SET state = 'DELETED', deleted_at = now_ts
         WHERE CASE WHEN team_hash IS NOT NULL THEN root_hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
           AND root_chat_id = chat_key AND deleted_at IS NULL;
        GET DIAGNOSTICS outputs_part = ROW_COUNT;
        outputs := outputs_part;
        UPDATE public.chat_recovery_outputs SET state = 'DELETED', deleted_at = now_ts
         WHERE CASE WHEN team_hash IS NOT NULL THEN root_hashed_team_id = team_hash ELSE hashed_user_id = owner_hash END
           AND target_chat_id = chat_key AND deleted_at IS NULL;
        GET DIAGNOSTICS outputs_part = ROW_COUNT;
        outputs := outputs + outputs_part;
    ELSE
        UPDATE public.chat_recovery_outputs SET state = 'DELETED', deleted_at = now_ts
         WHERE hashed_user_id = owner_hash AND root_hashed_team_id IS NULL AND deleted_at IS NULL;
        GET DIAGNOSTICS outputs = ROW_COUNT;
    END IF;

    RETURN jsonb_build_object('deleted_preflights', deleted_preflights, 'deleted_jobs', deleted_jobs,
        'deleted_metadata_jobs', deleted_metadata, 'deleted_outbox', deleted_outbox,
        'invalidated_outputs', outputs, 'invalidated_producers', producers,
        'invalidated_rerenders', rerenders, 'invalidated_direct_skills', direct_skills,
        'invalidated_legacy_producers', legacy_producers, 'invalidated_legacy_batches', batches);
END;
$f$;

-- assertNoPendingTeamAccountRecovery.
CREATE FUNCTION public.openmates_jobs_assert_no_team_recovery(owner_hash text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
BEGIN
    IF EXISTS (SELECT 1 FROM public.chat_recovery_legacy_batch_claims WHERE hashed_user_id = owner_hash
                  AND state IN ('PREPARED', 'CLAIMED') AND hashed_team_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_output_producers WHERE hashed_user_id = owner_hash
                  AND state = 'PENDING' AND hashed_team_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_authorized_direct_skills WHERE hashed_user_id = owner_hash
                  AND state IN ('PENDING', 'RUNNING') AND hashed_team_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_authorized_rerenders WHERE hashed_user_id = owner_hash
                  AND state IN ('PENDING', 'RUNNING') AND hashed_team_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_legacy_output_producers WHERE hashed_user_id = owner_hash
                  AND state IN ('PENDING', 'RUNNING') AND hashed_team_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_outputs WHERE hashed_user_id = owner_hash
                  AND state IN ('PREPARING', 'PENDING') AND deleted_at IS NULL AND root_hashed_team_id IS NOT NULL)
       OR EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs j WHERE j.hashed_user_id = owner_hash
                  AND j.state IN ('AVAILABLE', 'LEASED') AND j.invalidated_at IS NULL
                  AND EXISTS (SELECT 1 FROM public.chats c WHERE c.id = j.chat_id AND c.hashed_team_id IS NOT NULL))
       -- Typed turns may leave the legacy preflight RUNNING after their output is acknowledged.
       OR EXISTS (SELECT 1 FROM public.chat_turn_preflights p WHERE p.hashed_user_id = owner_hash
                  AND p.state IN ('PREPARED', 'ENQUEUED', 'RUNNING') AND p.deletion_invalidated_at IS NULL
                  AND EXISTS (SELECT 1 FROM public.chats c WHERE c.id = p.chat_id AND c.hashed_team_id IS NOT NULL)
                  AND NOT EXISTS (SELECT 1 FROM public.chat_recovery_outputs o
                                  WHERE o.preflight_id = p.id AND o.deleted_at IS NULL)) THEN
        PERFORM public.openmates_turn_fail(409, 'pending_team_recovery');
    END IF;
END;
$f$;

-- authorizedTeamDeleter.
CREATE FUNCTION public.openmates_jobs_team_deleter(team_hash text, actor_hash text, creator_hash text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    member_role text;
    member_found boolean;
    team_found boolean;
BEGIN
    SELECT m.role INTO member_role FROM public.team_memberships m
     WHERE m.hashed_team_id = team_hash AND m.hashed_user_id = actor_hash AND m.status = 'active'
     LIMIT 1 FOR SHARE;
    member_found := FOUND;
    SELECT true INTO team_found FROM public.teams t
     WHERE t.hashed_team_id = team_hash AND t.status = 'active' LIMIT 1 FOR SHARE;
    -- A creator-owned Team chat may be deleted by its creator even as a plain member.
    IF NOT coalesce(team_found, false) OR NOT member_found OR NOT (
        member_role IN ('owner', 'admin') OR (creator_hash IS NOT DISTINCT FROM actor_hash AND creator_hash IS NOT NULL
                                              AND member_role = 'member')) THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
END;
$f$;

-- assertEmptyCallCleanup: the guard object the caller must repeat, or 409 empty_call_cleanup_not_eligible.
CREATE FUNCTION public.openmates_jobs_empty_call_guard(
    attempt uuid, candidate public.chat_call_cleanup_candidates, expected integer)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$
    SELECT jsonb_build_object('cleanup_attempt_id', attempt, 'call_id', candidate.call_id,
        'expected_messages_v', expected,
        'lifecycle_message_ids', CASE WHEN candidate.call_id IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(
            '00000000-voice-call-' || candidate.call_id || '-started',
            'ffffffff-voice-call-' || candidate.call_id || '-ended') END)
$f$;

CREATE FUNCTION public.openmates_jobs_empty_call_cleanup(
    chat public.chats, prior public.chat_recovery_chat_deletion_fences, owner_hash text, chat_key uuid, raw jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    v_attempt uuid;
    v_version integer;
    v_candidate public.chat_call_cleanup_candidates%ROWTYPE;
    v_chat_hash text := public.openmates_turn_sha256(chat_key::text);
    v_call text;
    v_allowed jsonb;
    v_ids jsonb;
    v_field record;
    v_count integer;
    v_bad integer;
    v_found boolean;
    v_table text;
    v_column text;
BEGIN
    IF jsonb_typeof(raw) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(raw) AS key
                  WHERE key NOT IN ('cleanup_attempt_id', 'call_id', 'lifecycle_message_ids', 'expected_messages_v')) THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    v_attempt := public.openmates_rj_uuid(raw, 'cleanup_attempt_id', 'invalid_cleanup_attempt');
    v_version := public.openmates_rj_int(raw, 'expected_messages_v', 'invalid_messages_version');
    SELECT * INTO v_candidate FROM public.chat_call_cleanup_candidates WHERE id = v_chat_hash;
    IF NOT FOUND OR v_candidate.hashed_user_id IS DISTINCT FROM owner_hash
       OR v_candidate.attempt_id IS DISTINCT FROM v_attempt THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    IF prior.id IS NOT NULL AND v_candidate.state = 'FENCED' AND prior.hashed_user_id IS NOT DISTINCT FROM owner_hash THEN
        IF v_candidate.expected_messages_v IS NULL THEN
            PERFORM public.openmates_turn_fail(400, 'invalid_messages_version');
        END IF;
        RETURN public.openmates_jobs_empty_call_guard(v_attempt, v_candidate, v_candidate.expected_messages_v);
    END IF;
    IF chat.id IS NULL OR chat.hashed_user_id IS DISTINCT FROM owner_hash
       OR nullif(chat.hashed_team_id, '') IS NOT NULL OR public.openmates_turn_direct_marked(chat)
       OR chat.participant_user_hashes IS NOT NULL OR chat.participant_key_envelopes IS NOT NULL
       OR chat.storage_state IS NOT DISTINCT FROM 'deleting' OR chat.messages_v IS DISTINCT FROM v_version
       OR v_candidate.state IS NULL OR v_candidate.state NOT IN ('CANDIDATE', 'FINISHED', 'FINISHED_UNREADY') THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    IF v_candidate.state = 'FINISHED_UNREADY' AND (v_candidate.call_id IS NOT NULL OR v_version <> 0) THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    -- call_id ?? null: absent or JSON null is null; any non-string never equals the stored value.
    IF jsonb_typeof(raw -> 'call_id') IS NOT NULL AND jsonb_typeof(raw -> 'call_id') NOT IN ('null', 'string') THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    v_call := raw ->> 'call_id';
    IF v_candidate.call_id IS DISTINCT FROM v_call OR (v_call IS NOT NULL AND v_call !~ '^[a-f0-9]{32}$') THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    v_allowed := CASE WHEN v_call IS NULL THEN '[]'::jsonb ELSE jsonb_build_array(
        '00000000-voice-call-' || v_call || '-started', 'ffffffff-voice-call-' || v_call || '-ended') END;
    v_ids := raw -> 'lifecycle_message_ids';
    IF jsonb_typeof(v_ids) IS DISTINCT FROM 'array' OR jsonb_array_length(v_ids) <> jsonb_array_length(v_allowed)
       OR (SELECT count(DISTINCT item) FROM jsonb_array_elements(v_ids) AS item) <> jsonb_array_length(v_ids)
       OR EXISTS (SELECT 1 FROM jsonb_array_elements(v_ids) AS item WHERE NOT (v_allowed @> jsonb_build_array(item))) THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    -- No encrypted user-authored metadata, memberships or durable artifacts may be erased as a
    -- side effect; unknown or nonzero generations fail closed.
    IF coalesce(chat.title_v, 0) <> 0 OR coalesce(chat.metadata_v, 0) <> 0 OR coalesce(chat.archived_message_count, 0) <> 0
       OR coalesce(chat.archive_mutation_v, 0) <> 0 OR coalesce(chat.budget_spent, 0) <> 0
       OR coalesce(chat.title_is_manual, false) OR coalesce(chat.pinned, false) OR coalesce(chat.is_shared, false)
       OR coalesce(chat.shared_public, false) OR coalesce(chat.share_with_community, false)
       OR coalesce(chat.is_sub_chat, false) OR chat.parent_id IS NOT NULL OR chat.budget_limit IS NOT NULL
       OR (json_typeof(chat.shared_with_user_hashes) = 'array' AND json_array_length(chat.shared_with_user_hashes) > 0) THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    FOR v_field IN SELECT key, value FROM jsonb_each(to_jsonb(chat))
                    WHERE key LIKE 'encrypted\_%' AND key <> 'encrypted_chat_key' LOOP
        IF v_field.value <> 'null'::jsonb AND v_field.value <> '""'::jsonb THEN
            PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
        END IF;
    END LOOP;
    SELECT count(*), count(*) FILTER (WHERE m.role IS DISTINCT FROM 'system' OR m.hashed_user_id IS DISTINCT FROM owner_hash
               OR NOT (v_ids @> jsonb_build_array(m.client_message_id))
               OR m.user_message_id IS NOT NULL OR m.queue_dispatch_status IS NOT NULL)
      INTO v_count, v_bad
      FROM (SELECT * FROM public.messages WHERE chat_id = chat_key::text LIMIT 3) AS m;
    IF v_count <> jsonb_array_length(v_ids) OR v_bad > 0 THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    IF EXISTS (SELECT 1 FROM public.project_items WHERE item_type = 'chat' AND target_id_hash = v_chat_hash)
       OR EXISTS (SELECT 1 FROM public.drafts WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.chat_turn_preflights WHERE chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs WHERE chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_inference_outbox WHERE chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_routing_proofs WHERE chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_metadata_recovery_jobs WHERE chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_compression_checkpoints WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_output_producers WHERE root_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_output_producers WHERE target_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_authorized_direct_skills WHERE target_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_authorized_rerenders WHERE target_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_legacy_output_producers WHERE root_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_legacy_output_producers WHERE target_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_legacy_batch_claims WHERE chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_outputs WHERE root_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_outputs WHERE target_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.sub_chat_orchestrations WHERE root_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.sub_chat_orchestration_children WHERE parent_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.sub_chat_orchestration_children WHERE child_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.sub_chat_orchestration_batches WHERE parent_chat_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chats WHERE parent_id = chat_key)
       OR EXISTS (SELECT 1 FROM public.chat_message_archive_segments WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.chat_message_archive_pages WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.assistant_speech_manifests WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.assistant_speech_segments WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.message_highlights WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.user_chat_preferences WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.code_run_outputs WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.notebook_run_outputs WHERE chat_id = chat_key::text)
       OR EXISTS (SELECT 1 FROM public.embeds WHERE hashed_chat_id = v_chat_hash)
       OR EXISTS (SELECT 1 FROM public.embed_keys WHERE hashed_chat_id = v_chat_hash)
       OR EXISTS (SELECT 1 FROM public.project_key_wrappers WHERE hashed_chat_id = v_chat_hash) THEN
        PERFORM public.openmates_turn_fail(409, 'empty_call_cleanup_not_eligible');
    END IF;
    UPDATE public.chat_call_cleanup_candidates SET state = 'FENCED', expected_messages_v = v_version
     WHERE id = v_chat_hash;
    -- Other atomic content writers lock the chat row and honor this storage state.
    UPDATE public.chats SET storage_state = 'deleting' WHERE id = chat_key;
    RETURN public.openmates_jobs_empty_call_guard(v_attempt, v_candidate, v_version);
END;
$f$;

-- invalidateDeletion.
CREATE FUNCTION public.openmates_jobs_invalidate_deletion(body jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    v_owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    v_scope text := public.openmates_rj_text(body, 'scope', 'invalid_invalidation_scope', 16);
    v_chat uuid;
    v_message text;
    v_device text;
    v_now timestamptz := date_trunc('milliseconds', clock_timestamp());
    v_count integer;
    v_hash text;
    v_fence_id uuid;
    v_bytes bytea;
    v_prior public.chat_recovery_chat_deletion_fences%ROWTYPE;
    v_chat_row public.chats%ROWTYPE;
    v_chat_found boolean;
    v_team text;
    v_cleanup jsonb;
BEGIN
    IF v_scope NOT IN ('chat', 'account', 'device', 'message') THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_invalidation_scope');
    END IF;
    IF v_scope IN ('chat', 'message') THEN v_chat := public.openmates_rj_uuid(body, 'chat_id', 'invalid_chat_id'); END IF;
    IF v_scope = 'message' THEN v_message := public.openmates_rj_text(body, 'message_id', 'invalid_message_id', 255); END IF;
    IF v_scope = 'device' THEN v_device := public.openmates_rj_text(body, 'device_hash', 'invalid_device', 128); END IF;

    IF v_scope = 'device' THEN
        UPDATE public.chat_completion_recovery_jobs
           SET state = 'AVAILABLE', lease_generation = lease_generation + 1, lease_token_digest = NULL,
               lease_holder_hash = NULL, lease_expires_at = NULL, tenure_started_at = NULL
         WHERE hashed_user_id = v_owner AND lease_holder_hash = v_device AND state = 'LEASED';
        GET DIAGNOSTICS v_count = ROW_COUNT;
        RETURN jsonb_build_object('invalidated_leases', v_count);
    END IF;

    PERFORM public.openmates_rj_lock('account-recovery:' || v_owner);
    IF v_scope = 'message' THEN
        PERFORM public.openmates_rj_lock('chat-recovery-delete:' || v_chat::text);
        v_hash := public.openmates_turn_sha256(v_message);
        -- messageDeletionFenceId: v5-style uuid under the nil namespace.
        v_bytes := substring(public.digest(decode(repeat('00', 16), 'hex') || convert_to(
            'message-delete:' || v_owner || ':' || public.openmates_turn_sha256(v_chat::text) || ':' || v_hash,
            'UTF8'), 'sha1') FROM 1 FOR 16);
        v_bytes := set_byte(v_bytes, 6, (get_byte(v_bytes, 6) & 15) | 80);
        v_bytes := set_byte(v_bytes, 8, (get_byte(v_bytes, 8) & 63) | 128);
        v_fence_id := encode(v_bytes, 'hex')::uuid;
        SELECT * INTO v_prior FROM public.chat_recovery_chat_deletion_fences WHERE id = v_fence_id;
        SELECT * INTO v_chat_row FROM public.chats WHERE id = v_chat;
        v_chat_found := FOUND;
        IF v_prior.id IS NOT NULL AND (v_prior.scope IS DISTINCT FROM 'message' OR v_prior.chat_id IS DISTINCT FROM v_chat
           OR v_prior.hashed_user_id IS DISTINCT FROM v_owner OR v_prior.hashed_message_id IS DISTINCT FROM v_hash
           OR nullif(v_prior.hashed_team_id, '') IS NOT NULL) THEN
            PERFORM public.openmates_turn_fail(409, 'message_deletion_fence_mismatch');
        END IF;
        -- This exact personal-owner fence grants no Team or whole-chat deletion.
        IF (v_chat_found AND (nullif(v_chat_row.hashed_team_id, '') IS NOT NULL
                              OR v_chat_row.hashed_user_id IS DISTINCT FROM v_owner))
           OR (NOT v_chat_found AND v_prior.id IS NULL) THEN
            PERFORM public.openmates_turn_fail(404, 'chat_not_found');
        END IF;
        IF v_prior.id IS NULL THEN
            INSERT INTO public.chat_recovery_chat_deletion_fences (id, scope, hashed_user_id, hashed_team_id, chat_id,
                hashed_message_id, fenced_at)
            VALUES (v_fence_id, 'message', v_owner, NULL, v_chat, v_hash, v_now);
        END IF;
        UPDATE public.chat_recovery_outputs SET state = 'DELETED', deleted_at = v_now
         WHERE hashed_user_id = v_owner AND target_chat_id = v_chat AND hashed_message_id = v_hash
           AND state NOT IN ('PREPARING') AND deleted_at IS NULL;
        RETURN jsonb_build_object('message_deletion_fenced', true, 'chat_id', v_chat, 'hashed_message_id', v_hash);
    END IF;

    IF v_scope = 'account' THEN
        PERFORM public.openmates_jobs_assert_no_team_recovery(v_owner);
        DELETE FROM public.chat_call_cleanup_candidates WHERE hashed_user_id = v_owner;
        IF NOT EXISTS (SELECT 1 FROM public.chat_recovery_account_fences WHERE id = v_owner) THEN
            INSERT INTO public.chat_recovery_account_fences (id, fenced_at) VALUES (v_owner, v_now);
        END IF;
        RETURN public.openmates_jobs_invalidate_state(v_owner, NULL, NULL, v_now);
    END IF;

    PERFORM public.openmates_rj_lock('chat-recovery-delete:' || v_chat::text);
    SELECT * INTO v_chat_row FROM public.chats WHERE id = v_chat FOR UPDATE;
    v_chat_found := FOUND;
    SELECT * INTO v_prior FROM public.chat_recovery_chat_deletion_fences
     WHERE id = v_chat AND coalesce(scope, 'chat') = 'chat';
    IF body ? 'empty_call_cleanup' THEN
        v_cleanup := public.openmates_jobs_empty_call_cleanup(v_chat_row, v_prior, v_owner, v_chat,
            body -> 'empty_call_cleanup');
    END IF;
    IF NOT v_chat_found AND v_prior.id IS NULL THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    -- Direct chats have no generic Team delete authority.
    IF v_chat_found AND public.openmates_turn_direct_marked(v_chat_row) THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    IF v_chat_found AND v_prior.id IS NOT NULL
       AND coalesce(nullif(v_chat_row.hashed_team_id, ''), '') <> coalesce(nullif(v_prior.hashed_team_id, ''), '') THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    v_team := coalesce(nullif(v_chat_row.hashed_team_id, ''), nullif(v_prior.hashed_team_id, ''));
    IF v_team IS NOT NULL THEN
        -- The actor who created the durable fence may finish an interrupted cleanup after losing membership.
        IF v_prior.id IS NULL OR v_prior.hashed_user_id IS DISTINCT FROM v_owner THEN
            PERFORM public.openmates_jobs_team_deleter(v_team, v_owner, CASE WHEN v_chat_found THEN v_chat_row.hashed_user_id END);
        END IF;
    ELSIF (v_chat_found AND v_chat_row.hashed_user_id IS DISTINCT FROM v_owner)
       OR (v_prior.id IS NOT NULL AND v_prior.hashed_user_id IS DISTINCT FROM v_owner) THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    IF v_prior.id IS NULL THEN
        INSERT INTO public.chat_recovery_chat_deletion_fences (id, hashed_user_id, hashed_team_id, chat_id, scope,
            hashed_message_id, fenced_at)
        VALUES (v_chat, v_owner, v_team, v_chat, 'chat', NULL, v_now);
    END IF;
    RETURN public.openmates_jobs_invalidate_state(v_owner, v_chat, v_team, v_now)
        || jsonb_build_object('chat_deletion_fenced', true, 'chat_id', v_chat)
        || CASE WHEN v_cleanup IS NOT NULL THEN jsonb_build_object('empty_call_cleanup', v_cleanup) ELSE '{}'::jsonb END;
END;
$f$;

-- invalidateRewind.
CREATE FUNCTION public.openmates_jobs_invalidate_rewind(body jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    v_owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    v_chat uuid := public.openmates_rj_uuid(body, 'chat_id', 'invalid_chat_id');
    v_row public.chats%ROWTYPE;
BEGIN
    PERFORM public.openmates_rj_unfenced_account(v_owner);
    PERFORM public.openmates_rj_lock('chat-recovery-delete:' || v_chat::text);
    SELECT * INTO v_row FROM public.chats WHERE id = v_chat;
    IF NOT FOUND OR v_row.hashed_user_id IS DISTINCT FROM v_owner OR nullif(v_row.hashed_team_id, '') IS NOT NULL THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences WHERE id = v_chat) THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    RETURN public.openmates_jobs_invalidate_state(v_owner, v_chat, NULL, date_trunc('milliseconds', clock_timestamp()));
END;
$f$;

CREATE FUNCTION public.openmates_write_chat_turn_jobs(operation text, input jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET TimeZone = 'UTC'
AS $write$
BEGIN
    CASE operation
        WHEN 'create_sealed_job' THEN RETURN public.openmates_jobs_create_sealed(input);
        WHEN 'invalidate_deletion' THEN RETURN public.openmates_jobs_invalidate_deletion(input);
        WHEN 'invalidate_rewind' THEN RETURN public.openmates_jobs_invalidate_rewind(input);
        ELSE RAISE EXCEPTION 'unsupported_operation' USING ERRCODE = 'OM400';
    END CASE;
END;
$write$;

REVOKE ALL ON FUNCTION public.openmates_write_chat_turn_jobs(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_turn_jobs(text,jsonb) TO om_data_chat_turn_admission;

REVOKE ALL ON FUNCTION public.openmates_jobs_b64url(jsonb,integer,integer,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_envelope(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_create_sealed(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_invalidate_state(text,uuid,text,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_assert_no_team_recovery(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_team_deleter(text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_empty_call_guard(uuid,public.chat_call_cleanup_candidates,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_empty_call_cleanup(public.chats,public.chat_recovery_chat_deletion_fences,text,uuid,jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_invalidate_deletion(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_jobs_invalidate_rewind(jsonb) FROM PUBLIC;
