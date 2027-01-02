SET LOCAL search_path TO pg_catalog;

-- Chat turn admission: the preflight half of chat-recovery-transaction.
-- Reproduces prepare_preflight and prepare_personal_voice_preflight (parsePreflightData,
-- preparePreflightInTransaction, preparePersonalVoiceAdmission). Later lanes add
-- admit_first_personal, admit_saved_personal, enqueue_inference and verify_routing_admission
-- (0094) and create_sealed_job / invalidate_* (0095) as further branches of the one entry
-- function openmates_write_chat_turn_admission, reusing the openmates_turn_* helpers below.
-- Existing helpers reused from earlier ports: openmates_rj_text/uuid/hex/int (field
-- validators, 0078), openmates_rj_lock and openmates_rj_unfenced_account (advisory locks,
-- 0078), openmates_rj_team_writer (0078), openmates_recovery_direct_participant (0052),
-- openmates_rc_state / openmates_rc_validate_state (0079), openmates_routing_message_digest
-- (0055).
-- Every refusal raises an OMxxx error (OM400/404/409/410/500/503) whose message is the
-- extension's error code; the Rust service maps the class to the HTTP status.
-- Time: one clock reading per call, truncated to milliseconds like the extension's Date.
DO $turn_admission$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_turn_admission'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing turn admission role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_turn_admission') IS NULL THEN
        CREATE ROLE om_data_chat_turn_admission NOLOGIN NOINHERIT;
    END IF;
END;
$turn_admission$;

-- Contract: raise the extension error code with the status class (400, 404, 409, 410, 500, 503).
CREATE FUNCTION public.openmates_turn_fail(status integer, code text)
RETURNS void LANGUAGE plpgsql SET search_path = pg_catalog
AS $f$
BEGIN
    RAISE EXCEPTION '%', code USING ERRCODE = 'OM' || status::text;
END;
$f$;

-- Contract: Number.isSafeInteger for a JSON value (integral number, magnitude below 2^53).
CREATE FUNCTION public.openmates_turn_safe_int(value jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$
    SELECT jsonb_typeof(value) = 'number'
        AND (value #>> '{}')::numeric = trunc((value #>> '{}')::numeric)
        AND abs((value #>> '{}')::numeric) <= 9007199254740991
$f$;

-- Contract: the extension's stableJson (keys sorted bytewise, no whitespace, integral
-- numbers without a fraction). Used for the user message digest and routing digest inputs.
CREATE FUNCTION public.openmates_turn_stable_json(value jsonb)
RETURNS text LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    amount numeric;
BEGIN
    CASE jsonb_typeof(value)
        WHEN 'object' THEN
            RETURN '{' || coalesce((
                SELECT string_agg(to_jsonb(item.key)::text || ':' || public.openmates_turn_stable_json(item.value),
                                  ',' ORDER BY item.key COLLATE "C")
                FROM jsonb_each(value) AS item), '') || '}';
        WHEN 'array' THEN
            RETURN '[' || coalesce((
                SELECT string_agg(public.openmates_turn_stable_json(item.value), ',' ORDER BY item.position)
                FROM jsonb_array_elements(value) WITH ORDINALITY AS item(value, position)), '') || ']';
        WHEN 'number' THEN
            amount := (value #>> '{}')::numeric;
            IF amount = trunc(amount) THEN RETURN trunc(amount)::text; END IF;
            RETURN amount::text;
        ELSE
            RETURN value::text;
    END CASE;
END;
$f$;

-- Contract: lower-case hex sha256 of the UTF-8 text (the extension's digest(string)).
CREATE FUNCTION public.openmates_turn_sha256(value text)
RETURNS text LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$ SELECT encode(sha256(convert_to(value, 'UTF8')), 'hex') $f$;

-- Contract: validateMessage. Returns the message unchanged; errors in the extension's order.
CREATE FUNCTION public.openmates_turn_validate_message(raw jsonb, expected_role text, chat_text text, owner_hash text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    field record;
    required text[] := ARRAY['client_message_id', 'chat_id', 'hashed_user_id', 'encrypted_content',
                             'role', 'created_at', 'updated_at'];
    allowed text[] := ARRAY['client_message_id', 'chat_id', 'hashed_user_id', 'encrypted_content', 'role',
        'encrypted_sender_name', 'encrypted_category', 'encrypted_model_name', 'encrypted_thinking_content',
        'encrypted_thinking_signature', 'has_thinking', 'thinking_token_count', 'created_at', 'updated_at',
        'encrypted_pii_mappings', 'user_message_id'];
    name text;
BEGIN
    IF jsonb_typeof(raw) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(raw) AS keys(key_name) WHERE key_name <> ALL (allowed)) THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_encrypted_message');
    END IF;
    FOREACH name IN ARRAY required LOOP
        IF NOT raw ? name THEN PERFORM public.openmates_turn_fail(400, 'invalid_encrypted_message'); END IF;
    END LOOP;
    PERFORM public.openmates_rj_text(raw, 'client_message_id', 'invalid_message_id', 255);
    PERFORM public.openmates_rj_text(raw, 'encrypted_content', 'invalid_encrypted_message', 16 * 1024 * 1024);
    IF raw -> 'chat_id' IS DISTINCT FROM to_jsonb(chat_text)
       OR raw -> 'hashed_user_id' IS DISTINCT FROM to_jsonb(owner_hash)
       OR raw -> 'role' IS DISTINCT FROM to_jsonb(expected_role) THEN
        PERFORM public.openmates_turn_fail(409, 'message_identity_mismatch');
    END IF;
    IF NOT (public.openmates_turn_safe_int(raw -> 'created_at') AND public.openmates_turn_safe_int(raw -> 'updated_at')) THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_message_timestamp');
    END IF;
    FOR field IN SELECT item.key, item.value FROM jsonb_each(raw) AS item
                 WHERE item.key LIKE 'encrypted\_%' AND jsonb_typeof(item.value) <> 'null' LOOP
        PERFORM public.openmates_rj_text(jsonb_build_object('v', field.value), 'v', 'invalid_encrypted_message', 16 * 1024 * 1024);
    END LOOP;
    -- Integral numbers (1700000000.0) are integers to the extension's JavaScript.
    RETURN public.openmates_json_integral_numbers(raw);
END;
$f$;

-- Contract: validateNewChatMetadata. wrapped_key is the request's wrapped_chat_key.
CREATE FUNCTION public.openmates_turn_validate_chat_metadata(raw jsonb, wrapped_key text)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    field record;
    required text[] := ARRAY['encrypted_title', 'encrypted_chat_key', 'created_at', 'updated_at'];
    allowed text[] := ARRAY['encrypted_title', 'encrypted_chat_key', 'encrypted_active_focus_id',
        'encrypted_wellbeing_scores', 'encrypted_chat_summary', 'encrypted_share_cta_text', 'encrypted_chat_tags',
        'encrypted_follow_up_request_suggestions', 'encrypted_top_recommended_apps_for_chat',
        'encrypted_recommendations', 'encrypted_icon', 'encrypted_category',
        'encrypted_settings_memories_suggestions', 'encrypted_slug', 'slug_lookup_hash', 'created_at', 'updated_at'];
    name text;
BEGIN
    IF jsonb_typeof(raw) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(raw) AS keys(key_name) WHERE key_name <> ALL (allowed)) THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_encrypted_chat_metadata');
    END IF;
    FOREACH name IN ARRAY required LOOP
        IF NOT raw ? name THEN PERFORM public.openmates_turn_fail(400, 'invalid_encrypted_chat_metadata'); END IF;
    END LOOP;
    IF raw -> 'encrypted_chat_key' IS DISTINCT FROM to_jsonb(wrapped_key) THEN
        PERFORM public.openmates_turn_fail(409, 'immutable_chat_key_mismatch');
    END IF;
    FOR field IN SELECT item.key, item.value FROM jsonb_each(raw) AS item
                 WHERE item.key LIKE 'encrypted\_%' AND jsonb_typeof(item.value) <> 'null' LOOP
        PERFORM public.openmates_rj_text(jsonb_build_object('v', field.value), 'v', 'invalid_encrypted_chat_metadata', 16 * 1024 * 1024);
    END LOOP;
    IF NOT (public.openmates_turn_safe_int(raw -> 'created_at') AND public.openmates_turn_safe_int(raw -> 'updated_at'))
       OR (raw ->> 'created_at')::numeric < 0 OR (raw ->> 'updated_at')::numeric < 0 THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_chat_timestamp');
    END IF;
    -- Integral numbers (1700000000.0) are integers to the extension's JavaScript.
    RETURN public.openmates_json_integral_numbers(raw);
END;
$f$;

-- Contract: parsePreflightData. Input is the request body (key allowlist and protocol
-- version are checked by the Rust service). Returns the normalized admission data object
-- (owner, team, chat_id, turn_id, user_message_id, device_hash, key_version, wrapped_key,
-- recovery_key, commitment, commitment_version, expected_version, metadata, message,
-- queued_after, user_digest) consumed by openmates_turn_prepare_preflight.
CREATE FUNCTION public.openmates_turn_parse_preflight(input jsonb)
RETURNS jsonb LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    v_owner text := public.openmates_rj_text(input, 'hashed_user_id', 'invalid_owner', 64);
    v_team text;
    v_chat uuid;
    v_turn uuid;
    v_message_id text;
    v_device text;
    v_key_version integer;
    v_wrapped text;
    v_recovery text;
    v_commitment text;
    v_commitment_version integer;
    v_expected integer;
    v_metadata jsonb;
    v_message jsonb;
    v_queued uuid;
BEGIN
    IF input ? 'hashed_team_id' THEN
        v_team := public.openmates_rj_hex(input, 'hashed_team_id', 'invalid_team');
    END IF;
    v_chat := public.openmates_rj_uuid(input, 'chat_id', 'invalid_chat_id');
    v_turn := public.openmates_rj_uuid(input, 'turn_id', 'invalid_turn_id');
    v_message_id := public.openmates_rj_text(input, 'user_message_id', 'invalid_message_id', 255);
    v_device := public.openmates_rj_text(input, 'device_hash', 'invalid_device', 128);
    v_key_version := public.openmates_rj_int(input, 'chat_key_version', 'invalid_key_version');
    v_wrapped := public.openmates_rj_text(input, 'wrapped_chat_key', 'invalid_wrapped_chat_key', 16384);
    v_recovery := public.openmates_rj_text(input, 'recovery_public_key', 'invalid_recovery_public_key', 43);
    -- base64url of exactly 32 bytes: 43 characters, canonical final character, no padding.
    IF v_recovery !~ '^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$' THEN
        PERFORM public.openmates_turn_fail(400, 'invalid_recovery_public_key');
    END IF;
    v_commitment := public.openmates_rj_hex(input, 'inference_commitment', 'invalid_inference_commitment');
    v_commitment_version := public.openmates_rj_int(input, 'commitment_version', 'invalid_commitment_version');
    v_expected := public.openmates_rj_int(input, 'expected_messages_v', 'invalid_message_version');
    IF input ? 'encrypted_chat_metadata' THEN
        v_metadata := public.openmates_turn_validate_chat_metadata(input -> 'encrypted_chat_metadata', v_wrapped);
    END IF;
    v_message := public.openmates_turn_validate_message(input -> 'encrypted_user_message', 'user', v_chat::text, v_owner);
    IF input ? 'queued_after_task_id' THEN
        v_queued := public.openmates_rj_uuid(input, 'queued_after_task_id', 'invalid_queued_after_task_id');
    END IF;
    IF v_message ->> 'client_message_id' IS DISTINCT FROM v_message_id THEN
        PERFORM public.openmates_turn_fail(409, 'message_identity_mismatch');
    END IF;
    RETURN jsonb_build_object(
        'owner', v_owner, 'team', v_team, 'chat_id', v_chat, 'turn_id', v_turn,
        'user_message_id', v_message_id, 'device_hash', v_device, 'key_version', v_key_version,
        'wrapped_key', v_wrapped, 'recovery_key', v_recovery, 'commitment', v_commitment,
        'commitment_version', v_commitment_version, 'expected_version', v_expected,
        'metadata', v_metadata, 'message', v_message, 'queued_after', v_queued,
        'user_digest', public.openmates_turn_sha256(public.openmates_turn_stable_json(v_message)));
END;
$f$;

-- Contract: directChatMarked.
CREATE FUNCTION public.openmates_turn_direct_marked(chat public.chats)
RETURNS boolean LANGUAGE sql IMMUTABLE SET search_path = pg_catalog
AS $f$
    SELECT (chat.chat_visibility IS NOT NULL AND chat.chat_visibility <> 'team')
        OR chat.participant_user_hashes IS NOT NULL OR chat.participant_key_envelopes IS NOT NULL
$f$;

-- Contract: requireDirectParticipant for an existing chat. False for a non-Direct chat;
-- 404 chat_not_found for a malformed or foreign Direct chat; 409 immutable_chat_key_mismatch
-- when the actor's envelope key differs from wrapped_key (skipped when wrapped_key is null).
CREATE FUNCTION public.openmates_turn_direct_participant(chat public.chats, actor_hash text, wrapped_key text)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    envelopes jsonb;
BEGIN
    IF NOT public.openmates_turn_direct_marked(chat) THEN RETURN false; END IF;
    IF NOT public.openmates_recovery_direct_participant(chat, actor_hash) THEN RETURN false; END IF;
    IF wrapped_key IS NOT NULL THEN
        envelopes := chat.participant_key_envelopes::jsonb;
        IF jsonb_typeof(envelopes) = 'string' THEN envelopes := (envelopes #>> '{}')::jsonb; END IF;
        IF coalesce(envelopes -> actor_hash ->> 'encrypted_chat_key', envelopes -> actor_hash ->> 'encrypted_chat_key_v2')
           IS DISTINCT FROM wrapped_key THEN
            PERFORM public.openmates_turn_fail(409, 'immutable_chat_key_mismatch');
        END IF;
    END IF;
    RETURN true;
END;
$f$;

-- Contract: isCallLifecycleOnlyShell. A chat whose only messages are voice call lifecycle
-- system messages is still a shell that the first turn's metadata may complete.
CREATE FUNCTION public.openmates_turn_call_lifecycle_shell(chat public.chats)
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, public
AS $f$
DECLARE
    version integer := coalesce(chat.messages_v, 0);
    total integer;
    lifecycle_only boolean;
BEGIN
    IF coalesce(chat.title_v, 0) <> 0 OR coalesce(chat.metadata_v, 0) <> 0 THEN RETURN false; END IF;
    IF version = 0 THEN RETURN chat.last_message_timestamp IS NULL; END IF;
    SELECT count(*), coalesce(bool_and(coalesce(m.role = 'system', false) AND coalesce(m.client_message_id ~
        '^(?:00000000-voice-call-[a-f0-9]{32}-started|ffffffff-voice-call-[a-f0-9]{32}-ended)$', false)), true)
    INTO total, lifecycle_only FROM public.messages AS m WHERE m.chat_id = chat.id::text;
    RETURN total = version AND lifecycle_only;
END;
$f$;

-- Contract: sharedAdmissionProtocolState. Shared advisory lock and row share lock, never
-- upgraded. Returns an all-NULL row when the singleton needs repair (callers then take their
-- atomic_fallback path); raises cutover_state_corrupt (OM500) for an invalid state.
CREATE FUNCTION public.openmates_turn_shared_protocol_state()
RETURNS public.chat_recovery_protocol_state LANGUAGE plpgsql SET search_path = pg_catalog, public
AS $f$
DECLARE
    state public.chat_recovery_protocol_state%ROWTYPE;
    active jsonb;
    lifecycle jsonb;
    needs_repair boolean;
BEGIN
    PERFORM pg_advisory_xact_lock_shared(hashtextextended('chat-recovery', 0));
    SELECT * INTO state FROM public.chat_recovery_protocol_state WHERE id = 'chat-recovery' FOR SHARE;
    active := to_jsonb(state.active_legacy_tasks);
    lifecycle := to_jsonb(state.legacy_task_lifecycle);
    needs_repair := NOT FOUND
        OR ((active IS NULL OR jsonb_typeof(active) = 'null' OR active = '{}'::jsonb)
            AND state.protocol_epoch = 0 AND state.legacy_in_flight = 0)
        OR ((lifecycle IS NULL OR jsonb_typeof(lifecycle) = 'null') AND active = '[]'::jsonb
            AND state.legacy_in_flight = 0);
    IF needs_repair THEN
        state := NULL;
        RETURN state;
    END IF;
    PERFORM public.openmates_rc_validate_state(active, lifecycle, state.legacy_in_flight);
    RETURN state;
END;
$f$;

-- Contract: advanceRoutingProof with an expected task id (preflight -> chat lock order is
-- already held by the caller). Silent no-op when the proof does not match exactly.
CREATE FUNCTION public.openmates_turn_advance_routing_proof(
    chat_key uuid, actor_hash text, previous_version integer, next_version integer, expected_task uuid
) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public SET TimeZone = 'UTC'
AS $f$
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
       OR coalesce(outbox.state, '') NOT IN ('PENDING', 'DISPATCHED')
       OR message.hashed_user_id IS DISTINCT FROM actor_hash OR message.role IS DISTINCT FROM 'user'
       OR public.openmates_routing_message_digest(message) IS DISTINCT FROM proof.message_digest
       OR proof.messages_v IS DISTINCT FROM previous_version
       OR (expected_task IS NOT NULL AND proof.inference_task_id IS DISTINCT FROM expected_task) THEN RETURN; END IF;
    UPDATE public.chat_routing_proofs AS current_proof SET messages_v = next_version
    WHERE current_proof.chat_id = chat_key AND current_proof.preflight_id = proof.preflight_id
      AND current_proof.messages_v = previous_version;
END;
$f$;

-- Contract: responseForPreflight.
CREATE FUNCTION public.openmates_turn_preflight_reply(pf public.chat_turn_preflights)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public
AS $f$
    SELECT jsonb_build_object(
        'preflight_id', pf.id, 'state', pf.state, 'committed_messages_v', pf.committed_messages_v,
        'chat_key_version', pf.chat_key_version,
        'recovery_key_fingerprint', public.openmates_turn_sha256(pf.recovery_public_key),
        'commitment_version', pf.commitment_version, 'inference_task_id', pf.inference_task_id,
        'billing_identity', pf.billing_identity, 'outbox_id', pf.outbox_id)
$f$;

-- Contract: preparePreflightInTransaction. data comes from openmates_turn_parse_preflight.
-- The caller has already taken the account recovery lock when account_locked is true.
-- personal_voice_only restricts to an existing Personal chat that already has its key.
CREATE FUNCTION public.openmates_turn_prepare_preflight(data jsonb, personal_voice_only boolean, account_locked boolean)
RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public SET TimeZone = 'UTC'
AS $f$
DECLARE
    v_owner text := data ->> 'owner';
    v_team text := data ->> 'team';
    v_chat_id uuid := (data ->> 'chat_id')::uuid;
    v_key_version integer := (data ->> 'key_version')::integer;
    v_wrapped text := data ->> 'wrapped_key';
    v_recovery text := data ->> 'recovery_key';
    v_expected integer := (data ->> 'expected_version')::integer;
    v_metadata jsonb := nullif(data -> 'metadata', 'null'::jsonb);
    v_message jsonb := data -> 'message';
    v_queued uuid := (data ->> 'queued_after')::uuid;
    v_now timestamp := date_trunc('milliseconds', clock_timestamp())::timestamp;
    v_seconds integer := floor(extract(epoch FROM date_trunc('milliseconds', clock_timestamp())))::integer;
    v_chat public.chats%ROWTYPE;
    v_chat_found boolean;
    v_existing public.chat_turn_preflights%ROWTYPE;
    v_canonical public.chat_turn_preflights%ROWTYPE;
    v_stored public.messages%ROWTYPE;
    v_prepared public.chat_turn_preflights%ROWTYPE;
    v_direct boolean := false;
    v_json jsonb;
    v_changed integer;
    v_completion jsonb;
BEGIN
    IF NOT account_locked THEN PERFORM public.openmates_rj_unfenced_account(v_owner); END IF;
    IF v_team IS NOT NULL AND (public.openmates_rc_state(true)).sends_paused THEN
        PERFORM public.openmates_turn_fail(503, 'inference_temporarily_paused');
    END IF;
    -- Chat deletion takes this same advisory lock before its durable fence is written.
    PERFORM public.openmates_rj_lock('chat-recovery-delete:' || v_chat_id::text);
    IF EXISTS (SELECT 1 FROM public.chat_recovery_chat_deletion_fences AS fence WHERE fence.id = v_chat_id) THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    PERFORM public.openmates_rj_lock(v_owner || ':' || v_chat_id::text || ':' || v_key_version::text);
    SELECT * INTO v_chat FROM public.chats AS c WHERE c.id = v_chat_id FOR UPDATE;
    v_chat_found := FOUND;
    IF v_chat_found AND (CASE WHEN v_team IS NOT NULL THEN v_chat.hashed_team_id IS DISTINCT FROM v_team
        ELSE v_chat.hashed_user_id IS DISTINCT FROM v_owner OR nullif(v_chat.hashed_team_id, '') IS NOT NULL END) THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    IF v_chat_found AND v_chat.storage_state = 'deleting' THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    IF personal_voice_only AND (NOT v_chat_found OR public.openmates_turn_direct_marked(v_chat)
        OR coalesce(v_chat.encrypted_chat_key, '') = '') THEN
        PERFORM public.openmates_turn_fail(404, 'chat_not_found');
    END IF;
    IF v_chat_found THEN
        v_direct := public.openmates_turn_direct_participant(v_chat, v_owner, v_wrapped);
    END IF;
    IF v_team IS NOT NULL THEN
        PERFORM public.openmates_rj_team_writer(v_team, v_owner, v_direct, true);
    END IF;
    SELECT * INTO v_existing FROM public.chat_turn_preflights AS p
    WHERE p.hashed_user_id = v_owner AND p.chat_id = v_chat_id AND p.turn_id = (data ->> 'turn_id')::uuid FOR UPDATE;
    IF FOUND THEN
        IF v_existing.user_message_id IS DISTINCT FROM data ->> 'user_message_id'
           OR v_existing.device_hash IS DISTINCT FROM data ->> 'device_hash'
           OR v_existing.chat_key_version IS DISTINCT FROM v_key_version
           OR v_existing.wrapped_chat_key IS DISTINCT FROM v_wrapped
           OR v_existing.recovery_public_key IS DISTINCT FROM v_recovery
           OR v_existing.encrypted_user_digest IS DISTINCT FROM data ->> 'user_digest'
           OR v_existing.inference_commitment IS DISTINCT FROM data ->> 'commitment'
           OR v_existing.commitment_version IS DISTINCT FROM (data ->> 'commitment_version')::integer
           OR v_existing.deletion_invalidated_at IS NOT NULL
           OR (v_metadata IS NOT NULL AND (NOT v_chat_found OR EXISTS (
                SELECT 1 FROM jsonb_each(v_metadata) AS item
                WHERE item.key <> 'updated_at' AND to_jsonb(v_chat) -> item.key IS DISTINCT FROM item.value))) THEN
            PERFORM public.openmates_turn_fail(409, 'preflight_mismatch');
        END IF;
        RETURN public.openmates_turn_preflight_reply(v_existing);
    END IF;
    IF v_chat_found THEN
        IF v_metadata IS NOT NULL THEN
            IF v_direct THEN PERFORM public.openmates_turn_fail(409, 'existing_chat_metadata_forbidden'); END IF;
            IF NOT (((coalesce(v_chat.messages_v, 0) = 0 AND coalesce(v_chat.title_v, 0) = 0
                      AND coalesce(v_chat.metadata_v, 0) = 0 AND v_chat.last_message_timestamp IS NULL)
                     OR public.openmates_turn_call_lifecycle_shell(v_chat))
                    AND NOT EXISTS (
                        SELECT 1 FROM jsonb_each(v_metadata) AS item
                        WHERE item.key <> 'updated_at' AND jsonb_typeof(to_jsonb(v_chat) -> item.key) <> 'null'
                          AND to_jsonb(v_chat) -> item.key IS DISTINCT FROM item.value)) THEN
                PERFORM public.openmates_turn_fail(409, 'existing_chat_metadata_forbidden');
            END IF;
            -- updated_at is always part of the completion, so this update always runs.
            SELECT jsonb_object_agg(item.key, item.value) INTO v_completion
            FROM jsonb_each(v_metadata) AS item
            WHERE item.key = 'updated_at' OR jsonb_typeof(to_jsonb(v_chat) -> item.key) = 'null';
            EXECUTE format('UPDATE public.chats AS c SET %s FROM (SELECT * FROM jsonb_populate_record(NULL::public.chats, $1)) AS r '
                || 'WHERE c.id = $2 AND c.messages_v = $3 AND %s',
                (SELECT string_agg(format('%I = r.%I', item.key, item.key), ', ') FROM jsonb_each(v_completion) AS item),
                CASE WHEN v_team IS NOT NULL THEN 'c.hashed_team_id = $4' ELSE 'c.hashed_user_id = $4' END)
            USING v_completion, v_chat_id, coalesce(v_chat.messages_v, 0), coalesce(v_team, v_owner);
            GET DIAGNOSTICS v_changed = ROW_COUNT;
            IF v_changed <> 1 THEN PERFORM public.openmates_turn_fail(409, 'version_conflict'); END IF;
            SELECT * INTO v_chat FROM public.chats AS c WHERE c.id = v_chat_id;
        END IF;
    ELSE
        IF v_metadata IS NULL THEN PERFORM public.openmates_turn_fail(404, 'new_chat_metadata_required'); END IF;
        IF v_expected <> 0 THEN PERFORM public.openmates_turn_fail(409, 'version_conflict'); END IF;
        INSERT INTO public.chats (
            id, hashed_user_id, hashed_team_id, encrypted_title, encrypted_chat_key, encrypted_active_focus_id,
            encrypted_wellbeing_scores, encrypted_chat_summary, encrypted_share_cta_text, encrypted_chat_tags,
            encrypted_follow_up_request_suggestions, encrypted_top_recommended_apps_for_chat,
            encrypted_recommendations, encrypted_icon, encrypted_category, encrypted_settings_memories_suggestions,
            encrypted_slug, slug_lookup_hash, created_at, updated_at, messages_v, title_v, metadata_v,
            last_edited_overall_timestamp, last_message_timestamp, unread_count, pinned, is_private, is_shared,
            chat_visibility, participant_user_hashes, participant_key_envelopes, parent_id, is_sub_chat,
            budget_limit, budget_spent, share_with_community, share_pii, share_highlights
        ) VALUES (
            v_chat_id, v_owner, v_team, v_metadata ->> 'encrypted_title', v_metadata ->> 'encrypted_chat_key',
            v_metadata ->> 'encrypted_active_focus_id', v_metadata ->> 'encrypted_wellbeing_scores',
            v_metadata ->> 'encrypted_chat_summary', v_metadata ->> 'encrypted_share_cta_text',
            v_metadata ->> 'encrypted_chat_tags', v_metadata ->> 'encrypted_follow_up_request_suggestions',
            v_metadata ->> 'encrypted_top_recommended_apps_for_chat', v_metadata ->> 'encrypted_recommendations',
            v_metadata ->> 'encrypted_icon', v_metadata ->> 'encrypted_category',
            v_metadata ->> 'encrypted_settings_memories_suggestions', v_metadata ->> 'encrypted_slug',
            v_metadata ->> 'slug_lookup_hash', (v_metadata ->> 'created_at')::integer,
            (v_metadata ->> 'updated_at')::integer, 0, 0, 0, v_seconds, NULL, 0, false, true, false,
            NULL, NULL, NULL, NULL, false, NULL, 0, false, false, true);
        IF v_team IS NOT NULL THEN
            INSERT INTO public.chat_key_wrappers (
                id, hashed_chat_id, hashed_team_id, key_type, team_key_epoch, encrypted_chat_key,
                wrapper_version, created_at
            ) VALUES (gen_random_uuid(), public.openmates_turn_sha256(v_chat_id::text), v_team, 'team', 1,
                      v_wrapped, 1, v_seconds);
        END IF;
        SELECT * INTO v_chat FROM public.chats AS c WHERE c.id = v_chat_id;
    END IF;
    SELECT * INTO v_canonical FROM public.chat_turn_preflights AS p
    WHERE p.hashed_user_id = v_owner AND p.chat_id = v_chat_id AND p.chat_key_version = v_key_version
      AND p.deletion_invalidated_at IS NULL ORDER BY p.prepared_at ASC LIMIT 1;
    IF coalesce(v_chat.encrypted_chat_key, '') <> '' AND v_chat.encrypted_chat_key IS DISTINCT FROM v_wrapped THEN
        PERFORM public.openmates_turn_fail(409, 'immutable_chat_key_mismatch');
    END IF;
    IF v_canonical.id IS NOT NULL AND v_canonical.wrapped_chat_key IS DISTINCT FROM v_wrapped THEN
        PERFORM public.openmates_turn_fail(409, 'immutable_chat_key_mismatch');
    END IF;
    IF v_canonical.id IS NOT NULL AND v_canonical.recovery_public_key IS DISTINCT FROM v_recovery THEN
        PERFORM public.openmates_turn_fail(409, 'recovery_key_mismatch');
    END IF;
    IF v_chat.messages_v IS DISTINCT FROM v_expected THEN PERFORM public.openmates_turn_fail(409, 'version_conflict'); END IF;
    IF EXISTS (SELECT 1 FROM public.messages AS m WHERE m.client_message_id = data ->> 'user_message_id') THEN
        PERFORM public.openmates_turn_fail(409, 'message_identity_conflict');
    END IF;
    INSERT INTO public.messages (
        id, client_message_id, chat_id, hashed_user_id, encrypted_content, role, encrypted_sender_name,
        encrypted_category, encrypted_model_name, encrypted_thinking_content, encrypted_thinking_signature,
        has_thinking, thinking_token_count, created_at, updated_at, encrypted_pii_mappings, user_message_id
    ) VALUES (
        gen_random_uuid(), v_message ->> 'client_message_id', v_message ->> 'chat_id', v_message ->> 'hashed_user_id',
        v_message ->> 'encrypted_content', v_message ->> 'role', v_message ->> 'encrypted_sender_name',
        v_message ->> 'encrypted_category', v_message ->> 'encrypted_model_name',
        v_message ->> 'encrypted_thinking_content', v_message ->> 'encrypted_thinking_signature',
        CASE WHEN v_message ? 'has_thinking' THEN (v_message ->> 'has_thinking')::boolean ELSE false END,
        (v_message ->> 'thinking_token_count')::integer, (v_message ->> 'created_at')::integer,
        (v_message ->> 'updated_at')::integer, v_message ->> 'encrypted_pii_mappings', v_message ->> 'user_message_id')
    RETURNING * INTO v_stored;
    UPDATE public.chats AS c SET messages_v = v_expected + 1, updated_at = v_seconds,
        last_edited_overall_timestamp = v_seconds
    WHERE c.id = v_chat_id AND c.messages_v = v_expected
      AND CASE WHEN v_team IS NOT NULL THEN c.hashed_team_id = v_team ELSE c.hashed_user_id = v_owner END;
    GET DIAGNOSTICS v_changed = ROW_COUNT;
    IF v_changed <> 1 THEN PERFORM public.openmates_turn_fail(409, 'version_conflict'); END IF;
    -- A server-observed active task is only a hint; SQL validates the exact proof.
    IF v_queued IS NOT NULL AND v_team IS NULL THEN
        PERFORM public.openmates_turn_advance_routing_proof(v_chat_id, v_owner, v_expected, v_expected + 1, v_queued);
    END IF;
    INSERT INTO public.chat_turn_preflights (
        id, hashed_user_id, chat_id, turn_id, user_message_id, device_hash, chat_key_version, wrapped_chat_key,
        recovery_public_key, encrypted_user_digest, inference_commitment, commitment_version,
        expected_messages_v, committed_messages_v, state, prepared_at, expires_at, routing_message_digest
    ) VALUES (
        gen_random_uuid(), v_owner, v_chat_id, (data ->> 'turn_id')::uuid, data ->> 'user_message_id',
        data ->> 'device_hash', v_key_version, v_wrapped, v_recovery, data ->> 'user_digest', data ->> 'commitment',
        (data ->> 'commitment_version')::integer, v_expected, v_expected + 1, 'PREPARED', v_now,
        v_now + interval '24 hours', public.openmates_routing_message_digest(v_stored))
    RETURNING * INTO v_prepared;
    -- The extension answers a new preflight from the values it inserted, which carry no
    -- task, billing or outbox id, so JSON leaves those keys out; a replay reads them as null.
    RETURN public.openmates_turn_preflight_reply(v_prepared) - 'inference_task_id' - 'billing_identity' - 'outbox_id';
END;
$f$;

-- Entry point of the chat-turn-admission workload. One call is one extension transaction.
-- New operations are added as further WHEN branches (and to the Rust allowlist).
CREATE FUNCTION public.openmates_write_chat_turn_admission(operation text, input jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET TimeZone = 'UTC'
AS $write$
DECLARE
    v_data jsonb;
    v_state public.chat_recovery_protocol_state%ROWTYPE;
BEGIN
    CASE operation
        WHEN 'prepare_preflight' THEN
            v_data := public.openmates_turn_parse_preflight(input);
            PERFORM public.openmates_rj_unfenced_account(v_data ->> 'owner');
            RETURN public.openmates_turn_prepare_preflight(v_data, false, true);
        WHEN 'prepare_personal_voice_preflight' THEN
            v_data := public.openmates_turn_parse_preflight(input);
            IF v_data ->> 'team' IS NOT NULL THEN PERFORM public.openmates_turn_fail(404, 'chat_not_found'); END IF;
            PERFORM public.openmates_rj_unfenced_account(v_data ->> 'owner');
            v_state := public.openmates_turn_shared_protocol_state();
            -- The existing route owns legacy behavior. This probe makes no writes on fallback.
            IF v_state.id IS NULL OR v_state.protocol_epoch IS DISTINCT FROM 1 THEN
                RETURN jsonb_build_object('atomic_fallback', true);
            END IF;
            IF v_state.sends_paused THEN
                PERFORM public.openmates_turn_fail(503, 'inference_temporarily_paused');
            END IF;
            RETURN public.openmates_turn_prepare_preflight(v_data, true, true);
        ELSE
            RAISE EXCEPTION 'unsupported_operation' USING ERRCODE = 'OM400';
    END CASE;
END;
$write$;

REVOKE ALL ON FUNCTION public.openmates_write_chat_turn_admission(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_turn_admission(text,jsonb) TO om_data_chat_turn_admission;
GRANT USAGE ON SCHEMA public TO om_data_chat_turn_admission;

REVOKE ALL ON FUNCTION public.openmates_turn_fail(integer,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_safe_int(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_stable_json(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_sha256(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_validate_message(jsonb,text,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_validate_chat_metadata(jsonb,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_parse_preflight(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_direct_marked(public.chats) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_direct_participant(public.chats,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_call_lifecycle_shell(public.chats) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_shared_protocol_state() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_advance_routing_proof(uuid,text,integer,integer,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_preflight_reply(public.chat_turn_preflights) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_turn_prepare_preflight(jsonb,boolean,boolean) FROM PUBLIC;
