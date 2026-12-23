SET LOCAL search_path TO pg_catalog;

-- Chat turn admission, second half: admit_first_personal, admit_saved_personal,
-- enqueue_inference and verify_routing_admission of chat-recovery-transaction
-- (operations.js admitFirstPersonal / enqueueInference / verifyRoutingAdmission,
-- saved_admission.js). Own entry function openmates_write_chat_turn_admit, granted to the
-- role created in 0090. Reuses the openmates_turn_* helpers of 0090 and the openmates_rj_*
-- helpers of 0078. Refusals raise OMxxx errors whose message is the extension error code.
-- AtomicProjectionUnavailable / SavedAdmissionUnavailable roll the transaction back in the
-- extension; here the work runs in a block whose SQLSTATE OM298 handler rolls back the
-- block's writes and answers {"atomic_fallback": true}.

-- Contract: stablePreflightUuid. UUIDv5-style: sha1(namespace bytes || name), first 16 bytes,
-- version nibble 5, variant bits 10.
CREATE FUNCTION public.openmates_turn_stable_uuid(preflight uuid, name text)
RETURNS uuid LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    bytes bytea;
    hex text;
BEGIN
    bytes := substring(public.digest(decode(replace(preflight::text, '-', ''), 'hex') || convert_to(name, 'UTF8'), 'sha1') from 1 for 16);
    bytes := set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 80);
    bytes := set_byte(bytes, 8, (get_byte(bytes, 8) & 63) | 128);
    hex := encode(bytes, 'hex');
    RETURN (substr(hex, 1, 8) || '-' || substr(hex, 9, 4) || '-' || substr(hex, 13, 4) || '-'
            || substr(hex, 17, 4) || '-' || substr(hex, 21))::uuid;
END;
$f$;

-- Contract: firstPersonalChatProjection. NULL when the chat is not a clean first Personal chat.
CREATE FUNCTION public.openmates_turn_first_projection(chat public.chats, pf public.chat_turn_preflights, owner_hash text)
RETURNS jsonb LANGUAGE sql STABLE SET search_path = pg_catalog, public
AS $f$
    SELECT CASE WHEN pf.state IN ('PREPARED', 'ENQUEUED')
        AND pf.expected_messages_v = 0 AND pf.committed_messages_v = 1
        AND chat.messages_v = 1 AND chat.hashed_user_id = owner_hash
        AND chat.hashed_team_id IS NULL AND (chat.chat_visibility IS NULL OR chat.chat_visibility = 'private')
        AND chat.participant_user_hashes IS NULL AND chat.participant_key_envelopes IS NULL
        AND chat.is_shared IS NOT DISTINCT FROM false AND chat.parent_id IS NULL
        AND chat.is_sub_chat IS NOT DISTINCT FROM false
        AND chat.title_v IS NOT NULL AND chat.title_v >= 0
        AND chat.encrypted_title IS NOT NULL
        AND coalesce(chat.encrypted_chat_key, '') <> '' AND chat.encrypted_chat_key = pf.wrapped_chat_key
        AND (chat.budget_limit IS NULL OR (chat.budget_limit::numeric = trunc(chat.budget_limit::numeric)
                                           AND chat.budget_limit::numeric >= 0
                                           AND chat.budget_limit::numeric <= 9007199254740991))
        AND chat.budget_spent IS NOT NULL AND chat.budget_spent::numeric = trunc(chat.budget_spent::numeric)
        AND chat.budget_spent::numeric >= 0 AND chat.budget_spent::numeric <= 9007199254740991
    THEN jsonb_build_object(
        'id', chat.id, 'hashed_user_id', chat.hashed_user_id, 'hashed_team_id', chat.hashed_team_id,
        'chat_visibility', chat.chat_visibility, 'participant_user_hashes', chat.participant_user_hashes,
        'participant_key_envelopes', chat.participant_key_envelopes, 'messages_v', chat.messages_v,
        'title_v', chat.title_v, 'encrypted_title', chat.encrypted_title,
        'encrypted_chat_key', chat.encrypted_chat_key, 'is_shared', chat.is_shared,
        'parent_id', chat.parent_id, 'is_sub_chat', chat.is_sub_chat,
        'budget_limit', chat.budget_limit::bigint, 'budget_spent', chat.budget_spent::bigint)
    END
$f$;

-- Contract: currentRoutingProof. All-NULL row when there is no valid current proof. Locks the
-- proof row for update, like the extension. preserve_held also accepts HELD outboxes.
CREATE FUNCTION public.openmates_turn_current_proof(chat_key uuid, owner_hash text, preserve_held boolean)
RETURNS public.chat_routing_proofs
LANGUAGE plpgsql SET search_path = pg_catalog, public SET TimeZone = 'UTC'
AS $f$
DECLARE
    proof public.chat_routing_proofs%ROWTYPE;
    pf public.chat_turn_preflights%ROWTYPE;
    outbox public.chat_inference_outbox%ROWTYPE;
    message public.messages%ROWTYPE;
    protocol public.chat_recovery_protocol_state%ROWTYPE;
    none public.chat_routing_proofs%ROWTYPE;
BEGIN
    none := NULL;
    IF EXISTS (SELECT 1 FROM public.chat_recovery_account_fences AS fence WHERE fence.id = owner_hash)
       OR EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences AS fence WHERE fence.id = chat_key) THEN
        RETURN none;
    END IF;
    SELECT * INTO protocol FROM public.chat_recovery_protocol_state AS state WHERE state.id = 'chat-recovery';
    IF NOT FOUND OR protocol.protocol_epoch IS DISTINCT FROM 1 OR protocol.sends_paused THEN RETURN none; END IF;
    SELECT * INTO proof FROM public.chat_routing_proofs AS p WHERE p.chat_id = chat_key FOR UPDATE;
    IF NOT FOUND OR proof.hashed_user_id IS DISTINCT FROM owner_hash THEN RETURN none; END IF;
    SELECT * INTO pf FROM public.chat_turn_preflights AS row WHERE row.id = proof.preflight_id;
    IF NOT FOUND THEN RETURN none; END IF;
    SELECT * INTO outbox FROM public.chat_inference_outbox AS row WHERE row.id = pf.outbox_id;
    IF NOT FOUND THEN RETURN none; END IF;
    SELECT * INTO message FROM public.messages AS row
    WHERE row.chat_id = chat_key::text AND row.client_message_id = pf.user_message_id;
    IF NOT FOUND OR pf.state IS DISTINCT FROM 'ENQUEUED'
       OR pf.hashed_user_id IS DISTINCT FROM owner_hash OR pf.chat_id IS DISTINCT FROM chat_key
       OR pf.deletion_invalidated_at IS NOT NULL OR pf.expires_at <= clock_timestamp()
       OR pf.inference_task_id IS DISTINCT FROM proof.inference_task_id
       OR pf.routing_message_digest IS DISTINCT FROM proof.message_digest
       OR outbox.preflight_id IS DISTINCT FROM pf.id OR outbox.inference_task_id IS DISTINCT FROM proof.inference_task_id
       OR outbox.hashed_user_id IS DISTINCT FROM owner_hash OR outbox.chat_id IS DISTINCT FROM chat_key
       OR outbox.turn_id IS DISTINCT FROM pf.turn_id
       OR coalesce(outbox.state, '') <> ALL (CASE WHEN preserve_held THEN ARRAY['HELD', 'PENDING', 'DISPATCHED']
                                                  ELSE ARRAY['PENDING', 'DISPATCHED'] END)
       OR message.hashed_user_id IS DISTINCT FROM owner_hash OR message.role IS DISTINCT FROM 'user'
       OR public.openmates_routing_message_digest(message) IS DISTINCT FROM proof.message_digest THEN
        RETURN none;
    END IF;
    RETURN proof;
END;
$f$;

-- Contract: holdInferenceOutbox. Inserts the HELD outbox row and moves the preflight from
-- PREPARED to ENQUEUED (409 invalid_preflight_state otherwise). Returns the preflight reply
-- plus newly_enqueued = true.
CREATE FUNCTION public.openmates_turn_hold_outbox(
    pf public.chat_turn_preflights, owner_hash text, task uuid, billing uuid, outbox uuid, at_time timestamp
) RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public SET TimeZone = 'UTC'
AS $f$
DECLARE
    changed integer;
    v_after public.chat_turn_preflights%ROWTYPE := pf;
BEGIN
    INSERT INTO public.chat_inference_outbox (
        id, event_key, preflight_id, hashed_user_id, chat_id, turn_id, inference_task_id,
        billing_identity, state, attempts, created_at
    ) VALUES (outbox, 'chat-turn:' || pf.turn_id::text, pf.id, owner_hash, pf.chat_id, pf.turn_id, task,
              billing, 'HELD', 0, at_time);
    UPDATE public.chat_turn_preflights AS p SET state = 'ENQUEUED', inference_task_id = task,
        billing_identity = billing, outbox_id = outbox, enqueued_at = at_time
    WHERE p.id = pf.id AND p.state = 'PREPARED';
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 1 THEN PERFORM public.openmates_turn_fail(409, 'invalid_preflight_state'); END IF;
    v_after.state := 'ENQUEUED';
    v_after.inference_task_id := task;
    v_after.billing_identity := billing;
    v_after.outbox_id := outbox;
    RETURN public.openmates_turn_preflight_reply(v_after) || jsonb_build_object('newly_enqueued', true);
END;
$f$;

-- Contract: initializeRoutingProof. Silent no-op unless every precondition holds; pf carries
-- the ENQUEUED state, task and outbox ids. protocol_checked: the caller already holds the
-- shared protocol lock and checked epoch and sends_paused.
CREATE FUNCTION public.openmates_turn_init_proof(
    pf public.chat_turn_preflights, chat public.chats, owner_hash text, protocol_checked boolean
) RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog, public SET TimeZone = 'UTC'
AS $f$
DECLARE
    protocol public.chat_recovery_protocol_state%ROWTYPE;
    message public.messages%ROWTYPE;
    existing public.chat_routing_proofs%ROWTYPE;
    current_proof public.chat_routing_proofs%ROWTYPE;
BEGIN
    IF coalesce(pf.routing_message_digest, '') = '' OR chat.messages_v IS DISTINCT FROM pf.committed_messages_v THEN RETURN; END IF;
    IF NOT protocol_checked THEN
        SELECT * INTO protocol FROM public.chat_recovery_protocol_state AS state WHERE state.id = 'chat-recovery';
        IF NOT FOUND OR protocol.protocol_epoch IS DISTINCT FROM 1 OR protocol.sends_paused THEN RETURN; END IF;
    END IF;
    SELECT * INTO message FROM public.messages AS m
    WHERE m.chat_id = pf.chat_id::text AND m.client_message_id = pf.user_message_id;
    IF NOT FOUND OR public.openmates_routing_message_digest(message) IS DISTINCT FROM pf.routing_message_digest THEN RETURN; END IF;
    SELECT * INTO existing FROM public.chat_routing_proofs AS p WHERE p.chat_id = pf.chat_id FOR UPDATE;
    IF FOUND AND existing.hashed_user_id IS NOT DISTINCT FROM owner_hash THEN
        current_proof := public.openmates_turn_current_proof(pf.chat_id, owner_hash, true);
        IF current_proof.chat_id IS NOT NULL THEN RETURN; END IF;
    END IF;
    IF existing.chat_id IS NOT NULL THEN
        UPDATE public.chat_routing_proofs AS p SET hashed_user_id = owner_hash, preflight_id = pf.id,
            inference_task_id = pf.inference_task_id, messages_v = pf.committed_messages_v,
            message_digest = pf.routing_message_digest
        WHERE p.chat_id = pf.chat_id;
    ELSE
        INSERT INTO public.chat_routing_proofs (chat_id, hashed_user_id, preflight_id, inference_task_id, messages_v, message_digest)
        VALUES (pf.chat_id, owner_hash, pf.id, pf.inference_task_id, pf.committed_messages_v, pf.routing_message_digest);
    END IF;
END;
$f$;

-- Contract: admitFirstPersonal (first_only) and admitSavedPersonal (saved): atomic
-- prepare + enqueue for a Personal chat. Returns {atomic_fallback: true} when the shared
-- protocol state is not epoch 1 or the chat cannot be admitted atomically.
CREATE FUNCTION public.openmates_turn_admit_personal(input jsonb, first_turn boolean)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public SET TimeZone = 'UTC'
AS $f$
DECLARE
    v_data jsonb := public.openmates_turn_parse_preflight(input);
    v_owner text := v_data ->> 'owner';
    v_chat_id uuid := (v_data ->> 'chat_id')::uuid;
    v_wrapped text := v_data ->> 'wrapped_key';
    v_expected integer := (v_data ->> 'expected_version')::integer;
    v_now timestamp := date_trunc('milliseconds', clock_timestamp())::timestamp;
    v_state public.chat_recovery_protocol_state%ROWTYPE;
    v_prepared jsonb;
    v_row public.chat_turn_preflights%ROWTYPE;
    v_chat public.chats%ROWTYPE;
    v_row_found boolean;
    v_chat_found boolean;
    v_projection jsonb;
    v_task uuid;
    v_billing uuid;
    v_outbox uuid;
    v_new boolean;
    v_reply jsonb;
BEGIN
    IF first_turn THEN
        IF v_data ->> 'team' IS NOT NULL OR v_expected <> 0 OR nullif(v_data -> 'metadata', 'null'::jsonb) IS NULL THEN
            PERFORM public.openmates_turn_fail(400, 'invalid_first_personal_admission');
        END IF;
    ELSIF v_data ->> 'team' IS NOT NULL OR NOT (v_expected >= 1) OR nullif(v_data -> 'metadata', 'null'::jsonb) IS NOT NULL
          OR v_data ->> 'queued_after' IS NOT NULL THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_saved_personal_admission');
    END IF;
    BEGIN
        PERFORM public.openmates_rj_unfenced_account(v_owner);
        v_state := public.openmates_turn_shared_protocol_state();
        -- A missing state is epoch zero; the established preflight owns legacy behavior.
        IF v_state.id IS NULL OR v_state.protocol_epoch IS DISTINCT FROM 1 THEN
            RETURN jsonb_build_object('atomic_fallback', true);
        END IF;
        IF v_state.sends_paused THEN
            IF first_turn THEN PERFORM public.openmates_turn_fail(503, 'inference_temporarily_paused'); END IF;
            RETURN jsonb_build_object('atomic_fallback', true);
        END IF;
        v_prepared := public.openmates_turn_prepare_preflight(v_data, false, true);
        SELECT * INTO v_row FROM public.chat_turn_preflights AS p WHERE p.id = (v_prepared ->> 'preflight_id')::uuid FOR UPDATE;
        v_row_found := FOUND;
        IF first_turn THEN
            SELECT * INTO v_chat FROM public.chats AS c WHERE c.id = v_chat_id FOR UPDATE;
            v_chat_found := FOUND;
            IF NOT v_row_found OR NOT v_chat_found OR v_row.hashed_user_id IS DISTINCT FROM v_owner
               OR v_row.device_hash IS DISTINCT FROM v_data ->> 'device_hash'
               OR v_row.inference_commitment IS DISTINCT FROM v_data ->> 'commitment'
               OR v_row.wrapped_chat_key IS DISTINCT FROM v_wrapped OR v_chat.encrypted_chat_key IS DISTINCT FROM v_wrapped THEN
                PERFORM public.openmates_turn_fail(409, 'preflight_mismatch');
            END IF;
            IF v_chat.hashed_team_id IS NOT NULL OR v_chat.chat_visibility IS NOT DISTINCT FROM 'direct'
               OR v_chat.participant_user_hashes IS NOT NULL OR v_chat.participant_key_envelopes IS NOT NULL THEN
                PERFORM public.openmates_turn_fail(404, 'chat_not_found');
            END IF;
            v_projection := public.openmates_turn_first_projection(v_chat, v_row, v_owner);
            IF v_projection IS NULL THEN RAISE EXCEPTION 'atomic_fallback' USING ERRCODE = 'OM298'; END IF;
        ELSE
            IF NOT v_row_found OR v_row.hashed_user_id IS DISTINCT FROM v_owner
               OR v_row.device_hash IS DISTINCT FROM v_data ->> 'device_hash' OR v_row.chat_id IS DISTINCT FROM v_chat_id THEN
                PERFORM public.openmates_turn_fail(404, 'preflight_not_found');
            END IF;
            IF v_row.deletion_invalidated_at IS NOT NULL THEN PERFORM public.openmates_turn_fail(409, 'preflight_invalidated'); END IF;
            IF v_row.inference_commitment IS DISTINCT FROM v_data ->> 'commitment' THEN
                PERFORM public.openmates_turn_fail(409, 'preflight_mismatch');
            END IF;
            v_chat := public.openmates_rj_output_chat(v_row.chat_id, v_owner, true);
            IF v_chat.hashed_team_id IS NOT NULL OR public.openmates_turn_direct_marked(v_chat)
               OR v_chat.chat_visibility IS NOT DISTINCT FROM 'direct'
               OR v_chat.participant_user_hashes IS NOT NULL OR v_chat.participant_key_envelopes IS NOT NULL THEN
                RAISE EXCEPTION 'atomic_fallback' USING ERRCODE = 'OM298';
            END IF;
        END IF;
        v_task := public.openmates_turn_stable_uuid(v_row.id, 'inference-task');
        v_billing := public.openmates_turn_stable_uuid(v_row.id, 'billing-identity');
        v_outbox := public.openmates_turn_stable_uuid(v_row.id, 'inference-outbox');
        v_new := v_row.state = 'PREPARED';
        IF v_new THEN
            IF v_row.expires_at <= v_now THEN PERFORM public.openmates_turn_fail(410, 'preflight_expired'); END IF;
            v_reply := public.openmates_turn_hold_outbox(v_row, v_owner, v_task, v_billing, v_outbox, v_now);
        ELSIF v_row.state IN ('ENQUEUED', 'RUNNING', 'FAILED', 'TERMINAL', 'CONSUMED') THEN
            IF v_row.inference_task_id IS DISTINCT FROM v_task OR v_row.billing_identity IS DISTINCT FROM v_billing
               OR v_row.outbox_id IS DISTINCT FROM v_outbox THEN
                PERFORM public.openmates_turn_fail(409, 'enqueue_identity_mismatch');
            END IF;
            v_reply := public.openmates_turn_preflight_reply(v_row);
        ELSE
            PERFORM public.openmates_turn_fail(409, 'invalid_preflight_state');
        END IF;
        IF v_new THEN
            v_row.state := 'ENQUEUED';
            v_row.inference_task_id := v_task;
            v_row.outbox_id := v_outbox;
            PERFORM public.openmates_turn_init_proof(v_row, v_chat, v_owner, true);
        END IF;
        IF first_turn THEN
            RETURN v_reply || jsonb_build_object('admission_protocol_epoch', 1, 'admission_sends_paused', false,
                                                 'admission_chat_projection', v_projection);
        END IF;
        RETURN v_reply;
    EXCEPTION WHEN SQLSTATE 'OM298' THEN
        RETURN jsonb_build_object('atomic_fallback', true);
    END;
END;
$f$;

-- Contract: enqueueInference.
CREATE FUNCTION public.openmates_turn_enqueue_inference(input jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public SET TimeZone = 'UTC'
AS $f$
DECLARE
    v_preflight uuid := public.openmates_rj_uuid(input, 'preflight_id', 'invalid_preflight_id');
    v_owner text := public.openmates_rj_text(input, 'hashed_user_id', 'invalid_owner', 64);
    v_device text := public.openmates_rj_text(input, 'device_hash', 'invalid_device', 128);
    v_commitment text := public.openmates_rj_hex(input, 'inference_commitment', 'invalid_inference_commitment');
    v_task uuid := public.openmates_rj_uuid(input, 'inference_task_id', 'invalid_task_id');
    v_billing uuid := public.openmates_rj_uuid(input, 'billing_identity', 'invalid_billing_identity');
    v_outbox uuid := public.openmates_rj_uuid(input, 'outbox_id', 'invalid_outbox_id');
    v_include boolean := coalesce(input -> 'include_first_personal_projection' = 'true'::jsonb, false);
    v_expected_key text;
    v_now timestamp := date_trunc('milliseconds', clock_timestamp())::timestamp;
    v_protocol public.chat_recovery_protocol_state%ROWTYPE;
    v_snapshot public.chat_turn_preflights%ROWTYPE;
    v_snapshot_found boolean;
    v_row public.chat_turn_preflights%ROWTYPE;
    v_chat public.chats%ROWTYPE;
    v_have_chat boolean := false;
    v_projection jsonb;
    v_reply jsonb;
    v_extra jsonb := '{}'::jsonb;
BEGIN
    IF input ? 'include_first_personal_projection' AND jsonb_typeof(input -> 'include_first_personal_projection') <> 'boolean' THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_projection_request');
    END IF;
    IF v_include THEN
        v_expected_key := public.openmates_rj_text(input, 'expected_wrapped_chat_key', 'invalid_wrapped_chat_key', 16384);
    ELSIF input ? 'expected_wrapped_chat_key' THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_projection_request');
    END IF;
    PERFORM public.openmates_rj_unfenced_account(v_owner);
    IF v_include THEN
        v_protocol := public.openmates_rc_state(true);
        IF v_protocol.protocol_epoch IS DISTINCT FROM 1 THEN PERFORM public.openmates_turn_fail(426, 'client_update_required'); END IF;
        IF v_protocol.sends_paused THEN PERFORM public.openmates_turn_fail(503, 'inference_temporarily_paused'); END IF;
        SELECT * INTO v_snapshot FROM public.chat_turn_preflights AS p WHERE p.id = v_preflight;
        v_snapshot_found := FOUND;
        IF NOT v_snapshot_found OR v_snapshot.hashed_user_id IS DISTINCT FROM v_owner
           OR v_snapshot.device_hash IS DISTINCT FROM v_device THEN
            PERFORM public.openmates_turn_fail(404, 'preflight_not_found');
        END IF;
        PERFORM public.openmates_rj_lock('chat-recovery-delete:' || v_snapshot.chat_id::text);
        IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences AS fence WHERE fence.id = v_snapshot.chat_id) THEN
            PERFORM public.openmates_turn_fail(404, 'chat_not_found');
        END IF;
        v_chat := public.openmates_rj_output_chat(v_snapshot.chat_id, v_owner, true);
        v_have_chat := true;
    END IF;
    SELECT * INTO v_row FROM public.chat_turn_preflights AS p WHERE p.id = v_preflight FOR UPDATE;
    IF NOT FOUND OR v_row.hashed_user_id IS DISTINCT FROM v_owner OR v_row.device_hash IS DISTINCT FROM v_device
       OR (v_snapshot_found IS TRUE AND v_row.chat_id IS DISTINCT FROM v_snapshot.chat_id) THEN
        PERFORM public.openmates_turn_fail(404, 'preflight_not_found');
    END IF;
    IF v_row.deletion_invalidated_at IS NOT NULL THEN PERFORM public.openmates_turn_fail(409, 'preflight_invalidated'); END IF;
    IF NOT v_have_chat THEN v_chat := public.openmates_rj_output_chat(v_row.chat_id, v_owner, true); END IF;
    IF public.openmates_turn_direct_marked(v_chat) THEN
        -- Inference spends Team credits, so even a DM viewer needs a regular writer role.
        PERFORM public.openmates_rj_team_writer(v_chat.hashed_team_id, v_owner, false, true);
    END IF;
    IF v_row.inference_commitment IS DISTINCT FROM v_commitment THEN PERFORM public.openmates_turn_fail(409, 'preflight_mismatch'); END IF;
    IF v_include AND (v_chat.hashed_team_id IS NOT NULL OR v_chat.chat_visibility IS NOT DISTINCT FROM 'direct'
                      OR v_chat.participant_user_hashes IS NOT NULL OR v_chat.participant_key_envelopes IS NOT NULL) THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    IF v_include AND (v_row.wrapped_chat_key IS DISTINCT FROM v_expected_key OR v_chat.encrypted_chat_key IS DISTINCT FROM v_expected_key) THEN
        PERFORM public.openmates_turn_fail(409, 'immutable_chat_key_mismatch');
    END IF;
    IF v_include THEN
        v_projection := public.openmates_turn_first_projection(v_chat, v_row, v_owner);
        IF v_projection IS NOT NULL THEN
            v_extra := jsonb_build_object('admission_protocol_epoch', 1, 'admission_sends_paused', false,
                                          'admission_chat_projection', v_projection);
        END IF;
    END IF;
    IF v_row.state IN ('ENQUEUED', 'RUNNING', 'FAILED', 'TERMINAL', 'CONSUMED') THEN
        IF v_row.inference_task_id IS DISTINCT FROM v_task OR v_row.billing_identity IS DISTINCT FROM v_billing
           OR v_row.outbox_id IS DISTINCT FROM v_outbox THEN
            PERFORM public.openmates_turn_fail(409, 'enqueue_identity_mismatch');
        END IF;
        RETURN public.openmates_turn_preflight_reply(v_row) || v_extra;
    END IF;
    IF v_row.state IS DISTINCT FROM 'PREPARED' THEN PERFORM public.openmates_turn_fail(409, 'invalid_preflight_state'); END IF;
    IF v_row.expires_at <= v_now THEN PERFORM public.openmates_turn_fail(410, 'preflight_expired'); END IF;
    IF v_include AND v_projection IS NULL THEN
        RETURN public.openmates_turn_preflight_reply(v_row) || jsonb_build_object('admission_projection_unavailable', true);
    END IF;
    v_reply := public.openmates_turn_hold_outbox(v_row, v_owner, v_task, v_billing, v_outbox, v_now);
    v_row.state := 'ENQUEUED';
    v_row.inference_task_id := v_task;
    v_row.outbox_id := v_outbox;
    PERFORM public.openmates_turn_init_proof(v_row, v_chat, v_owner, false);
    RETURN v_reply || v_extra;
END;
$f$;

-- Contract: verifyRoutingAdmission. Read-only apart from row locks; {authorized: false}
-- for every failed check after the chat is resolved.
CREATE FUNCTION public.openmates_turn_verify_routing(input jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public SET TimeZone = 'UTC'
AS $f$
DECLARE
    v_owner text := public.openmates_rj_hex(input, 'hashed_user_id', 'invalid_owner_hash');
    v_team text;
    v_chat_id uuid;
    v_task uuid;
    v_preflight uuid;
    v_turn uuid;
    v_message_id text;
    v_now timestamp := date_trunc('milliseconds', clock_timestamp())::timestamp;
    v_protocol public.chat_recovery_protocol_state%ROWTYPE;
    v_chat public.chats%ROWTYPE;
    v_row public.chat_turn_preflights%ROWTYPE;
    v_message public.messages%ROWTYPE;
    v_proof public.chat_routing_proofs%ROWTYPE;
    v_outbox public.chat_inference_outbox%ROWTYPE;
    v_no jsonb := jsonb_build_object('authorized', false);
BEGIN
    IF jsonb_typeof(input -> 'hashed_team_id') IS NOT NULL AND jsonb_typeof(input -> 'hashed_team_id') <> 'null' THEN
        v_team := public.openmates_rj_hex(input, 'hashed_team_id', 'invalid_team_hash');
    END IF;
    v_chat_id := public.openmates_rj_uuid(input, 'chat_id', 'invalid_chat_id');
    v_task := public.openmates_rj_uuid(input, 'inference_task_id', 'invalid_task_id');
    v_preflight := public.openmates_rj_uuid(input, 'preflight_id', 'invalid_preflight_id');
    v_turn := public.openmates_rj_uuid(input, 'turn_id', 'invalid_turn_id');
    v_message_id := public.openmates_rj_text(input, 'message_id', 'invalid_message_id', 255);
    PERFORM public.openmates_rj_unfenced_account(v_owner);
    PERFORM public.openmates_rj_lock('chat-recovery-delete:' || v_chat_id::text);
    IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences AS fence WHERE fence.id = v_chat_id) THEN RETURN v_no; END IF;
    -- Read-only: never initializes the protocol state.
    SELECT * INTO v_protocol FROM public.chat_recovery_protocol_state AS s WHERE s.id = 'chat-recovery' FOR SHARE;
    IF NOT FOUND OR v_protocol.protocol_epoch IS DISTINCT FROM 1 OR v_protocol.sends_paused THEN RETURN v_no; END IF;
    v_chat := public.openmates_rj_output_chat(v_chat_id, v_owner, true);
    IF nullif(v_chat.hashed_team_id, '') IS DISTINCT FROM v_team
       OR (v_chat.chat_visibility IS NOT NULL AND v_chat.chat_visibility <> 'team')
       OR v_chat.participant_user_hashes IS NOT NULL OR v_chat.participant_key_envelopes IS NOT NULL THEN
        RETURN v_no;
    END IF;
    SELECT * INTO v_row FROM public.chat_turn_preflights AS p WHERE p.id = v_preflight FOR SHARE;
    IF NOT FOUND OR v_row.hashed_user_id IS DISTINCT FROM v_owner OR v_row.chat_id IS DISTINCT FROM v_chat_id
       OR v_row.turn_id IS DISTINCT FROM v_turn OR v_row.user_message_id IS DISTINCT FROM v_message_id
       OR v_row.inference_task_id IS DISTINCT FROM v_task OR v_row.state IS DISTINCT FROM 'ENQUEUED'
       OR v_row.deletion_invalidated_at IS NOT NULL OR v_row.expires_at <= v_now THEN
        RETURN v_no;
    END IF;
    SELECT * INTO v_message FROM public.messages AS m
    WHERE m.chat_id = v_chat_id::text AND m.client_message_id = v_message_id FOR SHARE;
    IF NOT FOUND OR v_message.role IS DISTINCT FROM 'user' OR v_message.hashed_user_id IS DISTINCT FROM v_owner
       OR v_message.queue_pending_revision IS NOT NULL
       OR (v_message.queue_dispatch_status IS NOT NULL AND v_message.queue_dispatch_status <> 'queued')
       OR (coalesce(v_row.routing_message_digest, '') <> ''
           AND public.openmates_routing_message_digest(v_message) IS DISTINCT FROM v_row.routing_message_digest) THEN
        RETURN v_no;
    END IF;
    IF v_row.committed_messages_v IS DISTINCT FROM v_chat.messages_v THEN
        v_proof := public.openmates_turn_current_proof(v_chat_id, v_owner, false);
        IF coalesce(v_row.routing_message_digest, '') = '' OR v_proof.chat_id IS NULL
           OR v_proof.preflight_id IS DISTINCT FROM v_preflight OR v_proof.inference_task_id IS DISTINCT FROM v_task
           OR v_proof.message_digest IS DISTINCT FROM v_row.routing_message_digest
           OR v_proof.messages_v IS DISTINCT FROM v_chat.messages_v THEN
            RETURN v_no;
        END IF;
    END IF;
    SELECT * INTO v_outbox FROM public.chat_inference_outbox AS o WHERE o.id = v_row.outbox_id FOR SHARE;
    RETURN jsonb_build_object('authorized', FOUND AND v_outbox.preflight_id IS NOT DISTINCT FROM v_preflight
        AND v_outbox.inference_task_id IS NOT DISTINCT FROM v_task AND v_outbox.hashed_user_id IS NOT DISTINCT FROM v_owner
        AND v_outbox.chat_id IS NOT DISTINCT FROM v_chat_id AND v_outbox.turn_id IS NOT DISTINCT FROM v_turn
        AND coalesce(v_outbox.state, '') IN ('PENDING', 'DISPATCHED'));
END;
$f$;

CREATE FUNCTION public.openmates_write_chat_turn_admit(operation text, input jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET TimeZone = 'UTC'
AS $write$
BEGIN
    CASE operation
        WHEN 'admit_first_personal' THEN RETURN public.openmates_turn_admit_personal(input, true);
        WHEN 'admit_saved_personal' THEN RETURN public.openmates_turn_admit_personal(input, false);
        WHEN 'enqueue_inference' THEN RETURN public.openmates_turn_enqueue_inference(input);
        WHEN 'verify_routing_admission' THEN RETURN public.openmates_turn_verify_routing(input);
        ELSE RAISE EXCEPTION 'unsupported_operation' USING ERRCODE = 'OM400';
    END CASE;
END;
$write$;

REVOKE ALL ON FUNCTION public.openmates_write_chat_turn_admit(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_turn_admit(text,jsonb) TO om_data_chat_turn_admission;

REVOKE ALL ON FUNCTION public.openmates_turn_stable_uuid(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_first_projection(public.chats,public.chat_turn_preflights,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_current_proof(uuid,text,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_hold_outbox(public.chat_turn_preflights,text,uuid,uuid,uuid,timestamp) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_init_proof(public.chat_turn_preflights,public.chats,text,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_admit_personal(jsonb,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_enqueue_inference(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_verify_routing(jsonb) FROM PUBLIC;
