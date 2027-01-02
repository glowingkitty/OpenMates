SET LOCAL search_path TO pg_catalog;

-- Recovery output writes: create/prepare sealed outputs (single and batch), persist output
-- message and summary, acknowledge checkpoint, persist terminal and the child lifecycle marks.
-- Reproduces chat-recovery-transaction createSealedOutput, createSealedOutputs,
-- persistOutputMessage, persistOutputSummary, acknowledgeOutputCheckpoint, markChildLifecycle
-- and persistTerminal. Sealed payloads and ciphertext are copied verbatim. The Rust service
-- validates the field whitelist and protocol version, and injects the digests that need the
-- extension's JSON.stringify/stableJson text (`_ciphertext_digest`, `_canonical_digest`,
-- `_batch_bytes`, `_manifest_bytes`). acknowledge_output_embed is not ported.
DO $recovery_outputs$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_recovery_outputs'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing recovery outputs role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_recovery_outputs') IS NULL THEN
        CREATE ROLE om_data_chat_recovery_outputs NOLOGIN NOINHERIT;
    END IF;
END;
$recovery_outputs$;

CREATE FUNCTION public.openmates_ro_fail(code text, class text) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    RAISE EXCEPTION '%', code USING ERRCODE = class;
END;
$f$;

-- base64url field of an already parsed envelope: canonical, unpadded, exact decoded length.
CREATE FUNCTION public.openmates_ro_b64url(env jsonb, field text, expected integer) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    encoded text := public.openmates_rj_text(env, field, 'invalid_sealed_payload', ceil(expected * 4 / 3.0)::integer + 2);
    decoded bytea;
BEGIN
    IF encoded !~ '^[A-Za-z0-9_-]+$' OR length(encoded) % 4 = 1 THEN
        PERFORM public.openmates_ro_fail('invalid_sealed_payload', 'OM400');
    END IF;
    decoded := decode(translate(encoded, '-_', '+/') || repeat('=', (4 - length(encoded) % 4) % 4), 'base64');
    IF octet_length(decoded) <> expected
       OR rtrim(translate(replace(encode(decoded, 'base64'), E'\n', ''), '+/', '-_'), '=') <> encoded THEN
        PERFORM public.openmates_ro_fail('invalid_sealed_payload', 'OM400');
    END IF;
END;
$f$;

-- validateEnvelope(raw, 2): the sealed output envelope, plain (epk) or hybrid (ct).
CREATE FUNCTION public.openmates_ro_envelope(body jsonb, field text) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    serialized text := public.openmates_rj_text(body, field, 'invalid_sealed_payload', 24 * 1024 * 1024);
    hybrid boolean := serialized ~ '"ct"\s*:';
    want_v integer := CASE WHEN hybrid THEN 4 ELSE 2 END;
    names text[];
    fname text;
    env jsonb;
    bytes bytea;
    cipher text;
    max_bytes constant integer := 16 * 1024 * 1024;
BEGIN
    names := CASE WHEN hybrid THEN ARRAY['v', 'ct', 'nonce', 'ciphertext'] ELSE ARRAY['v', 'epk', 'nonce', 'ciphertext'] END;
    FOREACH fname IN ARRAY names LOOP
        IF (SELECT count(*) FROM regexp_matches(serialized, '"' || fname || '"\s*:', 'g')) <> 1 THEN
            PERFORM public.openmates_ro_fail('invalid_sealed_payload', 'OM400');
        END IF;
    END LOOP;
    BEGIN
        env := serialized::jsonb;
    EXCEPTION WHEN invalid_text_representation OR untranslatable_character THEN
        PERFORM public.openmates_ro_fail('invalid_sealed_payload', 'OM400');
    END;
    IF jsonb_typeof(env) IS DISTINCT FROM 'object' OR NOT (env ?& names)
       OR (SELECT count(*) FROM jsonb_object_keys(env)) <> 4
       OR jsonb_typeof(env -> 'v') IS DISTINCT FROM 'number'
       OR (env ->> 'v')::numeric <> want_v THEN
        PERFORM public.openmates_ro_fail('invalid_sealed_payload', 'OM400');
    END IF;
    IF hybrid THEN PERFORM public.openmates_ro_b64url(env, 'ct', 1120);
    ELSE PERFORM public.openmates_ro_b64url(env, 'epk', 32); END IF;
    PERFORM public.openmates_ro_b64url(env, 'nonce', 12);
    cipher := public.openmates_rj_text(env, 'ciphertext', 'invalid_sealed_payload',
                                       ceil((max_bytes + 16) * 4 / 3.0)::integer + 2);
    IF cipher !~ '^[A-Za-z0-9_-]+$' OR length(cipher) % 4 = 1 THEN
        PERFORM public.openmates_ro_fail('invalid_sealed_payload', 'OM400');
    END IF;
    bytes := decode(translate(cipher, '-_', '+/') || repeat('=', (4 - length(cipher) % 4) % 4), 'base64');
    IF octet_length(bytes) < 16 OR octet_length(bytes) > max_bytes + 16
       OR rtrim(translate(replace(encode(bytes, 'base64'), E'\n', ''), '+/', '-_'), '=') <> cipher THEN
        PERFORM public.openmates_ro_fail('invalid_sealed_payload', 'OM400');
    END IF;
    RETURN serialized;
END;
$f$;

-- outputS3FileKeys: null for absent/null, else a validated array of {bucket, key}.
CREATE FUNCTION public.openmates_ro_s3_keys(raw jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    entry jsonb;
    seen text[] := ARRAY[]::text[];
    result jsonb := '[]'::jsonb;
    key text;
BEGIN
    IF raw IS NULL OR jsonb_typeof(raw) = 'null' THEN RETURN NULL; END IF;
    IF jsonb_typeof(raw) <> 'array' OR jsonb_array_length(raw) > 64 THEN
        PERFORM public.openmates_ro_fail('invalid_output_s3_file_keys', 'OM400');
    END IF;
    FOR entry IN SELECT value FROM jsonb_array_elements(raw) LOOP
        IF jsonb_typeof(entry) IS DISTINCT FROM 'object' OR NOT (entry ?& ARRAY['bucket', 'key'])
           OR (SELECT count(*) FROM jsonb_object_keys(entry)) <> 2
           OR entry -> 'bucket' IS DISTINCT FROM '"chatfiles"'::jsonb
           OR jsonb_typeof(entry -> 'key') IS DISTINCT FROM 'string' THEN
            PERFORM public.openmates_ro_fail('invalid_output_s3_file_keys', 'OM400');
        END IF;
        key := entry ->> 'key';
        IF key !~ '\S' OR char_length(key) > 4096 OR key = ANY (seen) THEN
            PERFORM public.openmates_ro_fail('invalid_output_s3_file_keys', 'OM400');
        END IF;
        seen := seen || key;
        result := result || jsonb_build_array(jsonb_build_object('bucket', 'chatfiles', 'key', key));
    END LOOP;
    RETURN result;
END;
$f$;

CREATE FUNCTION public.openmates_ro_receipt(rec public.chat_recovery_outputs) RETURNS jsonb
LANGUAGE sql SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT jsonb_build_object(
        'record_id', rec.id, 'state', rec.state, 'idempotent', true,
        'sealed_payload', CASE WHEN rec.state = 'PENDING' THEN to_jsonb(rec.sealed_payload) ELSE 'null'::jsonb END,
        'payload_storage', rec.payload_storage,
        'payload_s3_key', CASE WHEN rec.state = 'PENDING' THEN to_jsonb(rec.payload_s3_key) ELSE 'null'::jsonb END,
        'payload_size_bytes', rec.payload_size_bytes,
        'sealed_payload_digest', rec.sealed_payload_digest,
        'payload_verified_regions', rec.payload_verified_regions::jsonb);
$f$;

-- createSealedOutput / prepareSealedOutput: one output inside the caller's transaction.
CREATE FUNCTION public.openmates_ro_create(body jsonb, now_ts timestamptz, preparing boolean) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
#variable_conflict use_variable
DECLARE
    owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    root_id uuid := public.openmates_rj_uuid(body, 'root_chat_id', 'invalid_root_chat_id');
    target_id uuid := public.openmates_rj_uuid(body, 'target_chat_id', 'invalid_target_chat_id');
    turn uuid := public.openmates_rj_uuid(body, 'turn_id', 'invalid_turn_id');
    preflight_key uuid := public.openmates_rj_uuid(body, 'preflight_id', 'invalid_preflight_id');
    task uuid := public.openmates_rj_uuid(body, 'inference_task_id', 'invalid_task_id');
    subject text := public.openmates_rj_text(body, 'subject_id', 'invalid_subject_id', 255);
    kind text := public.openmates_rj_text(body, 'output_kind', 'invalid_output_kind', 24);
    version integer := public.openmates_rj_int(body, 'output_version', 'invalid_output_version');
    key_version integer := public.openmates_rj_int(body, 'chat_key_version', 'invalid_key_version');
    role text;
    message_hash text;
    s3 jsonb;
    producer_id uuid;
    producer_ordinal integer;
    producer_name text;
    producer_binding text;
    commitment text;
    record_id uuid;
    inline boolean := body ? 'sealed_payload';
    external boolean := body ? 'payload_s3_key';
    sealed text;
    payload_key text;
    payload_size integer;
    payload_digest text;
    regions jsonb;
    producer public.chat_recovery_output_producers%ROWTYPE;
    has_producer boolean := false;
    sub_id text;
    sub_kind text;
    sub_version integer;
    prior public.chat_recovery_outputs%ROWTYPE;
    existing public.chat_recovery_outputs%ROWTYPE;
    preflight public.chat_turn_preflights%ROWTYPE;
    root_chat public.chats%ROWTYPE;
    target_chat public.chats%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
    orchestration public.sub_chat_orchestrations%ROWTYPE;
    descendant boolean;
    lease timestamptz;
    storage text := CASE WHEN external THEN 's3' ELSE 'inline' END;
    stored_role text;
BEGIN
    IF kind = 'message' THEN
        role := public.openmates_rj_text(
            CASE WHEN jsonb_typeof(body -> 'message_role') IS NULL OR jsonb_typeof(body -> 'message_role') = 'null'
                 THEN jsonb_build_object('message_role', 'assistant') ELSE body END,
            'message_role', 'invalid_message_role', 16);
    END IF;
    IF jsonb_typeof(body -> 'hashed_message_id') IS NOT NULL AND jsonb_typeof(body -> 'hashed_message_id') <> 'null' THEN
        message_hash := public.openmates_rj_hex(body, 'hashed_message_id', 'invalid_message_id');
    END IF;
    IF kind NOT IN ('message', 'embed', 'diff', 'summary', 'checkpoint') OR version < 1 OR key_version < 1 THEN
        PERFORM public.openmates_ro_fail('invalid_output_identity', 'OM400');
    END IF;
    IF (kind = 'message' AND role NOT IN ('user', 'assistant'))
       OR (kind <> 'message' AND jsonb_typeof(body -> 'message_role') IS NOT NULL
           AND jsonb_typeof(body -> 'message_role') <> 'null') THEN
        PERFORM public.openmates_ro_fail('invalid_message_role', 'OM400');
    END IF;
    s3 := public.openmates_ro_s3_keys(body -> 's3_file_keys');
    IF s3 IS NOT NULL AND kind NOT IN ('embed', 'diff') THEN
        PERFORM public.openmates_ro_fail('invalid_output_s3_file_keys', 'OM400');
    END IF;
    IF s3 IS NOT NULL AND message_hash IS NULL THEN
        PERFORM public.openmates_ro_fail('invalid_message_id', 'OM400');
    END IF;
    IF body ? 'producer_intent_id' THEN
        producer_id := public.openmates_rj_uuid(body, 'producer_intent_id', 'invalid_producer_intent_id');
    ELSIF body ? 'producer_ordinal' OR body ? 'producer_task_name' OR body ? 'producer_kwargs_binding' THEN
        PERFORM public.openmates_ro_fail('invalid_producer_identity', 'OM400');
    END IF;
    IF producer_id IS NOT NULL THEN
        producer_ordinal := public.openmates_rj_int(body, 'producer_ordinal', 'invalid_producer_ordinal');
        producer_name := public.openmates_rj_text(body, 'producer_task_name', 'invalid_producer_task_name', 160);
        IF producer_name !~ '^[a-zA-Z0-9_.-]+$' THEN
            PERFORM public.openmates_ro_fail('invalid_producer_task_name', 'OM400');
        END IF;
        producer_binding := public.openmates_rj_hex(body, 'producer_kwargs_binding', 'invalid_producer_binding');
    END IF;
    IF body ? 'content_commitment' THEN
        commitment := public.openmates_rj_hex(body, 'content_commitment', 'invalid_content_commitment');
    END IF;
    IF producer_id IS NOT NULL AND commitment IS NULL THEN
        PERFORM public.openmates_ro_fail('invalid_content_commitment', 'OM400');
    END IF;
    record_id := public.openmates_rj_uuid(body, 'record_id', 'invalid_record_id');
    IF inline = external OR (preparing AND NOT external) THEN
        PERFORM public.openmates_ro_fail('invalid_output_storage', 'OM400');
    END IF;
    IF inline THEN
        sealed := public.openmates_ro_envelope(body, 'sealed_payload');
        payload_size := octet_length(sealed);
        IF payload_size > 256 * 1024 THEN
            PERFORM public.openmates_ro_fail('output_requires_object_storage', 'OM413');
        END IF;
        payload_digest := encode(sha256(convert_to(sealed, 'UTF8')), 'hex');
    ELSE
        payload_key := public.openmates_rj_text(body, 'payload_s3_key', 'invalid_output_locator', 512);
        IF payload_key !~ '^chat-recovery/v2/[0-9a-f]{2}/[0-9a-f-]{36}/[0-9a-f]{64}\.json$'
           OR position('/' || record_id::text || '/' IN payload_key) = 0 THEN
            PERFORM public.openmates_ro_fail('invalid_output_locator', 'OM400');
        END IF;
        payload_size := public.openmates_rj_int(body, 'payload_size_bytes', 'invalid_output_size');
        IF payload_size <= 256 * 1024 OR payload_size > 24 * 1024 * 1024 THEN
            PERFORM public.openmates_ro_fail('invalid_output_size', 'OM400');
        END IF;
        payload_digest := public.openmates_rj_hex(body, 'sealed_payload_digest', 'invalid_output_digest');
        IF NOT preparing THEN
            IF jsonb_typeof(body -> 'payload_verified_regions') IS DISTINCT FROM 'array'
               OR jsonb_array_length(body -> 'payload_verified_regions') NOT BETWEEN 1 AND 8
               OR EXISTS (SELECT 1 FROM jsonb_array_elements(body -> 'payload_verified_regions') AS r(value)
                          WHERE jsonb_typeof(r.value) <> 'string' OR (r.value #>> '{}') !~ '^[a-z0-9-]{2,32}$') THEN
                PERFORM public.openmates_ro_fail('invalid_output_regions', 'OM400');
            END IF;
            SELECT jsonb_agg(to_jsonb(d.s) ORDER BY d.s COLLATE "C") INTO regions
            FROM (SELECT DISTINCT r.value #>> '{}' AS s
                  FROM jsonb_array_elements(body -> 'payload_verified_regions') AS r(value)) AS d;
        END IF;
    END IF;

    PERFORM public.openmates_prod_unfenced(owner);
    PERFORM public.openmates_prod_lock_chats(root_id, target_id);
    IF public.openmates_prod_message_fenced(owner, target_id, message_hash) THEN
        PERFORM public.openmates_ro_fail('message_output_deleted', 'OM409');
    END IF;
    IF producer_id IS NOT NULL THEN
        producer := public.openmates_prod_registered(producer_id, producer_name, producer_binding, true);
        has_producer := true;
        PERFORM public.openmates_prod_producer_authority(producer, true);
        IF producer_ordinal = 0 THEN
            sub_id := producer.primary_embed_id::text;
            sub_kind := producer.primary_output_kind;
            sub_version := producer.primary_output_version;
        ELSE
            IF producer_ordinal < 1 OR producer_ordinal > producer.max_children THEN
                PERFORM public.openmates_ro_fail('invalid_producer_ordinal', 'OM400');
            END IF;
            SELECT c.subject_id::text, c.output_kind, c.output_version INTO sub_id, sub_kind, sub_version
            FROM public.chat_recovery_output_producer_children AS c
            WHERE c.producer_intent_id = producer.id AND c.ordinal = producer_ordinal;
            IF NOT FOUND THEN
                PERFORM public.openmates_ro_fail('producer_child_not_registered', 'OM409');
            END IF;
        END IF;
        IF producer.hashed_user_id IS DISTINCT FROM owner
           OR producer.root_chat_id IS DISTINCT FROM root_id OR producer.target_chat_id IS DISTINCT FROM target_id
           OR producer.turn_id IS DISTINCT FROM turn OR producer.preflight_id IS DISTINCT FROM preflight_key
           OR producer.inference_task_id IS DISTINCT FROM task OR producer.chat_key_version IS DISTINCT FROM key_version
           OR sub_id IS DISTINCT FROM subject OR sub_kind IS DISTINCT FROM kind
           OR sub_version IS DISTINCT FROM version THEN
            PERFORM public.openmates_ro_fail('producer_output_identity_mismatch', 'OM409');
        END IF;
        SELECT * INTO prior FROM public.chat_recovery_outputs AS o
        WHERE o.producer_intent_id = producer_id AND o.producer_ordinal = producer_ordinal FOR UPDATE;
        IF FOUND AND prior.id <> record_id THEN
            IF prior.content_commitment IS DISTINCT FROM commitment THEN
                PERFORM public.openmates_ro_fail('producer_content_mismatch', 'OM409');
            END IF;
            IF prior.hashed_message_id IS DISTINCT FROM message_hash THEN
                PERFORM public.openmates_ro_fail('sealed_output_mismatch', 'OM409');
            END IF;
            IF prior.s3_file_keys::jsonb IS DISTINCT FROM s3 THEN
                PERFORM public.openmates_ro_fail('sealed_output_mismatch', 'OM409');
            END IF;
            IF prior.deleted_at IS NOT NULL OR prior.state = 'DELETED' THEN
                PERFORM public.openmates_ro_fail('producer_output_invalidated', 'OM409');
            END IF;
            RETURN public.openmates_ro_receipt(prior);
        END IF;
    END IF;

    SELECT * INTO existing FROM public.chat_recovery_outputs WHERE id = record_id FOR UPDATE;
    IF FOUND THEN
        IF existing.s3_file_keys::jsonb IS DISTINCT FROM s3 THEN
            PERFORM public.openmates_ro_fail('sealed_output_mismatch', 'OM409');
        END IF;
        IF NOT has_producer AND commitment IS NOT NULL THEN
            SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = preflight_key FOR UPDATE;
            IF NOT FOUND OR preflight.state IS DISTINCT FROM 'RUNNING' OR preflight.deletion_invalidated_at IS NOT NULL
               OR preflight.hashed_user_id IS DISTINCT FROM owner THEN
                PERFORM public.openmates_ro_fail('inference_not_running', 'OM409');
            END IF;
            IF existing.producer_intent_id IS NOT NULL OR existing.content_commitment IS DISTINCT FROM commitment THEN
                PERFORM public.openmates_ro_fail('replay_output_mismatch', 'OM409');
            END IF;
        END IF;
        stored_role := CASE WHEN kind = 'message' THEN coalesce(nullif(existing.message_role, ''), 'assistant')
                            ELSE existing.message_role END;
        IF existing.hashed_user_id IS DISTINCT FROM owner OR existing.root_chat_id IS DISTINCT FROM root_id
           OR existing.target_chat_id IS DISTINCT FROM target_id OR existing.turn_id IS DISTINCT FROM turn
           OR existing.preflight_id IS DISTINCT FROM preflight_key OR existing.inference_task_id IS DISTINCT FROM task
           OR existing.subject_id IS DISTINCT FROM subject OR existing.output_kind IS DISTINCT FROM kind
           OR existing.output_version IS DISTINCT FROM version OR existing.chat_key_version IS DISTINCT FROM key_version
           OR stored_role IS DISTINCT FROM role
           OR existing.hashed_message_id IS DISTINCT FROM message_hash THEN
            PERFORM public.openmates_ro_fail('sealed_output_mismatch', 'OM409');
        END IF;
        IF has_producer AND (existing.producer_intent_id IS DISTINCT FROM producer_id
           OR existing.producer_ordinal IS DISTINCT FROM producer_ordinal
           OR existing.content_commitment IS DISTINCT FROM commitment) THEN
            PERFORM public.openmates_ro_fail('producer_content_mismatch', 'OM409');
        END IF;
        root_chat := public.openmates_prod_output_chat(root_id, owner);
        target_chat := public.openmates_prod_output_chat(target_id, owner);
        IF coalesce(nullif(root_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(existing.root_hashed_team_id, '')
           OR coalesce(nullif(target_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(nullif(root_chat.hashed_team_id, ''), '')
           OR existing.deleted_at IS NOT NULL OR existing.state = 'DELETED' THEN
            PERFORM public.openmates_ro_fail('sealed_output_invalidated', 'OM409');
        END IF;
        IF (has_producer OR commitment IS NOT NULL) AND existing.sealed_payload_digest IS DISTINCT FROM payload_digest THEN
            IF existing.deleted_at IS NOT NULL OR existing.state = 'DELETED' THEN
                PERFORM public.openmates_ro_fail('producer_output_invalidated', 'OM409');
            END IF;
            RETURN public.openmates_ro_receipt(existing);
        END IF;
        IF existing.sealed_payload_digest IS DISTINCT FROM payload_digest
           OR existing.payload_s3_key IS DISTINCT FROM payload_key
           OR existing.payload_storage IS DISTINCT FROM storage
           OR existing.payload_size_bytes IS DISTINCT FROM payload_size THEN
            PERFORM public.openmates_ro_fail('sealed_output_mismatch', 'OM409');
        END IF;
        IF preparing AND existing.state = 'PREPARING' THEN
            lease := now_ts + interval '90 seconds';
            UPDATE public.chat_recovery_outputs SET writer_lease_until = lease
            WHERE id = record_id AND state = 'PREPARING';
            RETURN jsonb_build_object('record_id', record_id, 'state', 'PREPARING',
                'writer_lease_until', public.openmates_rj_ms(lease), 'idempotent', true);
        END IF;
        IF NOT preparing AND external AND existing.state = 'PREPARING' THEN
            IF existing.writer_lease_until IS NULL OR existing.writer_lease_until <= now_ts THEN
                PERFORM public.openmates_ro_fail('sealed_output_writer_lease_expired', 'OM409');
            END IF;
            UPDATE public.chat_recovery_outputs
            SET state = 'PENDING', payload_verified_regions = regions::json, writer_lease_until = NULL
            WHERE id = record_id AND state = 'PREPARING';
            RETURN jsonb_build_object('record_id', record_id, 'state', 'PENDING', 'idempotent', false);
        END IF;
        IF existing.state <> 'PENDING' AND existing.state <> 'ACKNOWLEDGED' THEN
            PERFORM public.openmates_ro_fail('sealed_output_invalid_state', 'OM409');
        END IF;
        RETURN jsonb_build_object('record_id', record_id, 'state', existing.state, 'idempotent', true);
    END IF;

    IF has_producer AND producer.registration_closed_at IS NOT NULL THEN
        PERFORM public.openmates_ro_fail('producer_registration_closed', 'OM409');
    END IF;
    IF external AND NOT preparing THEN
        PERFORM public.openmates_ro_fail('sealed_output_intent_required', 'OM409');
    END IF;
    SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = preflight_key FOR UPDATE;
    descendant := kind = 'summary' AND target_id <> root_id;
    IF NOT FOUND OR (NOT has_producer AND NOT descendant AND preflight.state IS DISTINCT FROM 'RUNNING')
       OR ((has_producer OR descendant) AND preflight.state NOT IN ('RUNNING', 'TERMINAL'))
       OR preflight.deletion_invalidated_at IS NOT NULL
       OR preflight.hashed_user_id IS DISTINCT FROM owner
       OR preflight.chat_id IS DISTINCT FROM root_id OR preflight.turn_id IS DISTINCT FROM turn
       OR preflight.chat_key_version IS DISTINCT FROM key_version THEN
        PERFORM public.openmates_ro_fail('inference_not_running', 'OM409');
    END IF;
    root_chat := public.openmates_prod_output_chat(root_id, owner);
    target_chat := public.openmates_prod_output_chat(target_id, owner);
    IF coalesce(nullif(root_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(nullif(target_chat.hashed_team_id, ''), '') THEN
        PERFORM public.openmates_ro_fail('recovery_team_scope_mismatch', 'OM409');
    END IF;
    IF descendant AND root_chat.encrypted_chat_key IS DISTINCT FROM preflight.wrapped_chat_key THEN
        PERFORM public.openmates_ro_fail('metadata_key_mismatch', 'OM409');
    END IF;
    IF target_id <> root_id THEN
        SELECT * INTO child FROM public.sub_chat_orchestration_children WHERE child_chat_id = target_id LIMIT 1;
        IF FOUND THEN
            SELECT * INTO orchestration FROM public.sub_chat_orchestrations WHERE id = child.orchestration_id;
        END IF;
        IF NOT FOUND OR orchestration.root_chat_id IS DISTINCT FROM root_id
           OR orchestration.hashed_user_id IS DISTINCT FROM owner
           OR child.inference_task_id IS DISTINCT FROM task
           OR (descendant AND target_chat.parent_id IS DISTINCT FROM child.parent_chat_id) THEN
            PERFORM public.openmates_ro_fail('child_recovery_identity_mismatch', 'OM409');
        END IF;
    ELSIF preflight.inference_task_id IS DISTINCT FROM task THEN
        PERFORM public.openmates_ro_fail('inference_task_mismatch', 'OM409');
    END IF;
    lease := CASE WHEN preparing THEN now_ts + interval '90 seconds' END;
    INSERT INTO public.chat_recovery_outputs (
        id, hashed_user_id, root_chat_id, target_chat_id, turn_id, preflight_id, inference_task_id,
        subject_id, output_kind, output_version, chat_key_version, message_role, hashed_message_id,
        sealed_payload, producer_intent_id, producer_ordinal, content_commitment, root_hashed_team_id,
        sealed_payload_digest, payload_storage, payload_s3_key, payload_size_bytes, s3_file_keys,
        payload_verified_regions, state, created_at, writer_lease_until)
    VALUES (
        record_id, owner, root_id, target_id, turn, preflight_key, task,
        subject, kind, version, key_version, role, message_hash,
        sealed, producer_id, producer_ordinal, commitment, nullif(root_chat.hashed_team_id, ''),
        payload_digest, CASE WHEN inline THEN 'inline' ELSE 's3' END, payload_key, payload_size, s3::json,
        regions::json, CASE WHEN preparing THEN 'PREPARING' ELSE 'PENDING' END, now_ts, lease);
    RETURN jsonb_build_object('record_id', record_id,
        'state', CASE WHEN preparing THEN 'PREPARING' ELSE 'PENDING' END, 'idempotent', false);
END;
$f$;

-- createSealedOutputs: every single-output check inside one transaction.
CREATE FUNCTION public.openmates_ro_create_batch(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    outputs jsonb := body -> 'outputs';
    entry jsonb;
    first_entry jsonb;
    ids uuid[] := ARRAY[]::uuid[];
    id uuid;
    field text;
    receipts jsonb := '[]'::jsonb;
BEGIN
    FOR entry IN SELECT value FROM jsonb_array_elements(outputs) LOOP
        id := public.openmates_rj_uuid(entry, 'record_id', 'invalid_record_id');
        IF id = ANY (ids) THEN PERFORM public.openmates_ro_fail('duplicate_output_record', 'OM400'); END IF;
        ids := ids || id;
        first_entry := coalesce(first_entry, entry);
        FOREACH field IN ARRAY ARRAY['hashed_user_id', 'root_chat_id', 'target_chat_id', 'preflight_id',
            'turn_id', 'inference_task_id', 'chat_key_version', 'producer_intent_id', 'producer_task_name',
            'producer_kwargs_binding'] LOOP
            IF entry -> field IS DISTINCT FROM first_entry -> field THEN
                PERFORM public.openmates_ro_fail('mixed_output_batch_identity', 'OM400');
            END IF;
        END LOOP;
        IF NOT (entry ? 'sealed_payload') OR entry ? 'payload_s3_key' THEN
            PERFORM public.openmates_ro_fail('invalid_output_storage', 'OM400');
        END IF;
    END LOOP;
    FOR entry IN SELECT value FROM jsonb_array_elements(outputs) LOOP
        receipts := receipts || jsonb_build_array(public.openmates_ro_create(entry, now_ts, false));
    END LOOP;
    RETURN jsonb_build_object('outputs', receipts);
END;
$f$;

-- lockedOutputRecord: snapshot, account fence, chat locks, then the locked rec.
CREATE FUNCTION public.openmates_ro_locked_record(record_key uuid, owner text) RETURNS public.chat_recovery_outputs
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    snapshot public.chat_recovery_outputs%ROWTYPE;
    locked public.chat_recovery_outputs%ROWTYPE;
BEGIN
    SELECT * INTO snapshot FROM public.chat_recovery_outputs WHERE id = record_key AND hashed_user_id = owner;
    IF NOT FOUND THEN PERFORM public.openmates_ro_fail('recovery_output_not_found', 'OM404'); END IF;
    PERFORM public.openmates_prod_unfenced(owner);
    PERFORM public.openmates_prod_lock_chats(snapshot.root_chat_id, snapshot.target_chat_id);
    SELECT * INTO locked FROM public.chat_recovery_outputs WHERE id = record_key AND hashed_user_id = owner FOR UPDATE;
    IF NOT FOUND THEN PERFORM public.openmates_ro_fail('recovery_output_not_found', 'OM404'); END IF;
    IF locked.deleted_at IS NOT NULL THEN PERFORM public.openmates_ro_fail('recovery_output_not_found', 'OM404'); END IF;
    RETURN locked;
END;
$f$;

-- authorizedOutputRecordChats: locks root then target; returns the target chat.
CREATE FUNCTION public.openmates_ro_record_chats(rec public.chat_recovery_outputs, owner text) RETURNS public.chats
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    root_chat public.chats%ROWTYPE;
    target_chat public.chats%ROWTYPE;
BEGIN
    root_chat := public.openmates_prod_output_chat(rec.root_chat_id, owner);
    target_chat := public.openmates_prod_output_chat(rec.target_chat_id, owner);
    IF coalesce(nullif(root_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(rec.root_hashed_team_id, '')
       OR coalesce(nullif(target_chat.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(nullif(root_chat.hashed_team_id, ''), '') THEN
        PERFORM public.openmates_ro_fail('recovery_output_not_found', 'OM404');
    END IF;
    RETURN target_chat;
END;
$f$;

-- validateMessage: exact key set, identity and encrypted field limits.
CREATE FUNCTION public.openmates_ro_message(raw jsonb, role text, chat_key uuid, owner text) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    allowed constant text[] := ARRAY['client_message_id', 'chat_id', 'hashed_user_id', 'encrypted_content', 'role',
        'encrypted_sender_name', 'encrypted_category', 'encrypted_model_name', 'encrypted_thinking_content',
        'encrypted_thinking_signature', 'has_thinking', 'thinking_token_count', 'created_at', 'updated_at',
        'encrypted_pii_mappings', 'user_message_id'];
    entry record;
    max_bytes constant integer := 16 * 1024 * 1024;
BEGIN
    IF jsonb_typeof(raw) IS DISTINCT FROM 'object'
       OR EXISTS (SELECT 1 FROM jsonb_object_keys(raw) AS k WHERE k <> ALL (allowed))
       OR NOT (raw ?& ARRAY['client_message_id', 'chat_id', 'hashed_user_id', 'encrypted_content', 'role',
                            'created_at', 'updated_at']) THEN
        PERFORM public.openmates_ro_fail('invalid_encrypted_message', 'OM400');
    END IF;
    PERFORM public.openmates_rj_text(raw, 'client_message_id', 'invalid_message_id', 255);
    PERFORM public.openmates_rj_text(raw, 'encrypted_content', 'invalid_encrypted_message', max_bytes);
    IF raw -> 'chat_id' IS DISTINCT FROM to_jsonb(chat_key::text) OR raw -> 'hashed_user_id' IS DISTINCT FROM to_jsonb(owner)
       OR raw -> 'role' IS DISTINCT FROM to_jsonb(role) THEN
        PERFORM public.openmates_ro_fail('message_identity_mismatch', 'OM409');
    END IF;
    IF jsonb_typeof(raw -> 'created_at') IS DISTINCT FROM 'number' OR jsonb_typeof(raw -> 'updated_at') IS DISTINCT FROM 'number'
       OR (raw ->> 'created_at')::numeric <> trunc((raw ->> 'created_at')::numeric)
       OR (raw ->> 'updated_at')::numeric <> trunc((raw ->> 'updated_at')::numeric)
       OR abs((raw ->> 'created_at')::numeric) > 9007199254740991
       OR abs((raw ->> 'updated_at')::numeric) > 9007199254740991 THEN
        PERFORM public.openmates_ro_fail('invalid_message_timestamp', 'OM400');
    END IF;
    FOR entry IN SELECT e.key, e.value FROM jsonb_each(raw) AS e WHERE e.key LIKE 'encrypted\_%' LOOP
        IF jsonb_typeof(entry.value) <> 'null' THEN
            PERFORM public.openmates_rj_text(raw, entry.key, 'invalid_encrypted_message', max_bytes);
        END IF;
    END LOOP;
    -- Timestamps such as 1700000000.0 are integers to the extension (JavaScript numbers).
    RETURN public.openmates_json_integral_numbers(raw);
END;
$f$;

-- persistOutputMessage.
CREATE FUNCTION public.openmates_ro_persist_message(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
#variable_conflict use_variable
DECLARE
    owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    device text := public.openmates_rj_text(body, 'device_hash', 'invalid_device', 128);
    record_key uuid := public.openmates_rj_uuid(body, 'record_id', 'invalid_record_id');
    expected integer := public.openmates_rj_int(body, 'expected_messages_v', 'invalid_message_version');
    raw jsonb := coalesce(nullif(body -> 'encrypted_user_message', 'null'::jsonb), body -> 'encrypted_assistant_message');
    content_digest text := body ->> '_ciphertext_digest';
    rec public.chat_recovery_outputs%ROWTYPE;
    chat public.chats%ROWTYPE;
    role text;
    message jsonb;
    wrapped text;
    title text;
    existing public.messages%ROWTYPE;
    committed integer;
    idempotent boolean := false;
    revision integer;
    stamp integer := floor(extract(epoch FROM now_ts))::integer;
    changed integer;
    exact boolean;
BEGIN
    IF jsonb_typeof(raw) IS DISTINCT FROM 'object' THEN PERFORM public.openmates_ro_fail('invalid_request', 'OM400'); END IF;
    rec := public.openmates_ro_locked_record(record_key, owner);
    IF rec.output_kind <> 'message' THEN PERFORM public.openmates_ro_fail('output_kind_mismatch', 'OM409'); END IF;
    chat := public.openmates_ro_record_chats(rec, owner);
    IF rec.state = 'ACKNOWLEDGED' THEN
        IF rec.canonical_digest IS DISTINCT FROM content_digest THEN
            PERFORM public.openmates_ro_fail('canonical_output_mismatch', 'OM409');
        END IF;
        RETURN jsonb_build_object('record_id', rec.id, 'state', rec.state, 'target_chat_id', rec.target_chat_id,
            'committed_messages_v', chat.messages_v, 'idempotent', true);
    END IF;
    IF rec.state IS DISTINCT FROM 'PENDING' THEN PERFORM public.openmates_ro_fail('invalid_output_state', 'OM409'); END IF;
    role := coalesce(nullif(rec.message_role, ''), 'assistant');
    IF (role = 'user' AND body ? 'encrypted_assistant_message') OR (role <> 'user' AND body ? 'encrypted_user_message') THEN
        PERFORM public.openmates_ro_fail('message_role_mismatch', 'OM409');
    END IF;
    message := public.openmates_ro_message(raw, role, rec.target_chat_id, owner);
    IF message ->> 'client_message_id' IS DISTINCT FROM rec.subject_id THEN
        PERFORM public.openmates_ro_fail('message_identity_mismatch', 'OM409');
    END IF;
    IF rec.target_chat_id <> rec.root_chat_id AND nullif(chat.encrypted_chat_key, '') IS NULL THEN
        wrapped := public.openmates_rj_text(body, 'encrypted_chat_key', 'missing_child_chat_key', 16 * 1024 * 1024);
        title := public.openmates_rj_text(body, 'encrypted_title', 'missing_child_chat_title', 16 * 1024 * 1024);
        UPDATE public.chats SET encrypted_chat_key = wrapped, encrypted_title = title
        WHERE id = chat.id AND (CASE WHEN nullif(chat.hashed_team_id, '') IS NOT NULL
            THEN hashed_team_id = chat.hashed_team_id ELSE hashed_user_id = owner END);
    ELSIF rec.target_chat_id <> rec.root_chat_id AND nullif(body ->> 'encrypted_chat_key', '') IS NOT NULL
          AND chat.encrypted_chat_key IS DISTINCT FROM body ->> 'encrypted_chat_key' THEN
        PERFORM public.openmates_ro_fail('immutable_chat_key_mismatch', 'OM409');
    END IF;
    SELECT * INTO existing FROM public.messages WHERE client_message_id = rec.subject_id LIMIT 1 FOR UPDATE;
    committed := chat.messages_v;
    IF FOUND THEN
        IF existing.chat_id IS DISTINCT FROM rec.target_chat_id::text OR existing.hashed_user_id IS DISTINCT FROM owner
           OR existing.role IS DISTINCT FROM role THEN
            PERFORM public.openmates_ro_fail('message_identity_conflict', 'OM409');
        END IF;
        IF role = 'user' AND rec.output_version <> 1 THEN
            PERFORM public.openmates_ro_fail('invalid_user_source_revision', 'OM409');
        END IF;
        revision := coalesce(nullif(existing.assistant_source_revision, 0), 1);
        IF revision > rec.output_version THEN
            PERFORM public.openmates_ro_fail('stale_assistant_source_revision', 'OM409');
        END IF;
        exact := revision = rec.output_version
            AND existing.encrypted_content IS NOT DISTINCT FROM message ->> 'encrypted_content'
            AND nullif(existing.encrypted_sender_name, '') IS NOT DISTINCT FROM nullif(message ->> 'encrypted_sender_name', '')
            AND nullif(existing.encrypted_category, '') IS NOT DISTINCT FROM nullif(message ->> 'encrypted_category', '')
            AND nullif(existing.encrypted_model_name, '') IS NOT DISTINCT FROM nullif(message ->> 'encrypted_model_name', '')
            AND existing.created_at::numeric = (message ->> 'created_at')::numeric
            AND existing.updated_at::numeric = (message ->> 'updated_at')::numeric;
        IF exact THEN
            idempotent := true;
        ELSE
            IF revision <> rec.output_version AND revision + 1 <> rec.output_version THEN
                PERFORM public.openmates_ro_fail('missing_assistant_source_revision', 'OM409');
            END IF;
            IF chat.messages_v IS DISTINCT FROM expected THEN PERFORM public.openmates_ro_fail('version_conflict', 'OM409'); END IF;
            UPDATE public.messages SET
                encrypted_content = message ->> 'encrypted_content',
                encrypted_sender_name = message ->> 'encrypted_sender_name',
                encrypted_category = message ->> 'encrypted_category',
                encrypted_model_name = message ->> 'encrypted_model_name',
                created_at = (message ->> 'created_at')::integer, updated_at = (message ->> 'updated_at')::integer,
                assistant_source_revision = CASE WHEN role = 'assistant' THEN rec.output_version END
            WHERE client_message_id = rec.subject_id AND chat_id = rec.target_chat_id::text AND hashed_user_id = owner
              AND (CASE WHEN existing.assistant_source_revision IS NULL THEN assistant_source_revision IS NULL
                        ELSE assistant_source_revision = revision END);
            GET DIAGNOSTICS changed = ROW_COUNT;
            IF changed <> 1 THEN PERFORM public.openmates_ro_fail('assistant_source_revision_conflict', 'OM409'); END IF;
            committed := expected + 1;
            UPDATE public.chats SET messages_v = committed, updated_at = stamp, last_edited_overall_timestamp = stamp
            WHERE id = chat.id AND messages_v = expected AND (CASE WHEN nullif(chat.hashed_team_id, '') IS NOT NULL
                THEN hashed_team_id = chat.hashed_team_id ELSE hashed_user_id = owner END);
            GET DIAGNOSTICS changed = ROW_COUNT;
            IF changed <> 1 THEN PERFORM public.openmates_ro_fail('version_conflict', 'OM409'); END IF;
        END IF;
    ELSE
        IF rec.output_version <> 1 THEN PERFORM public.openmates_ro_fail('missing_assistant_source_revision', 'OM409'); END IF;
        IF chat.messages_v IS DISTINCT FROM expected THEN PERFORM public.openmates_ro_fail('version_conflict', 'OM409'); END IF;
        PERFORM public.openmates_archive_insert_present('public.messages'::regclass,
            message || jsonb_build_object('id', gen_random_uuid(),
                'assistant_source_revision', CASE WHEN role = 'assistant' THEN to_jsonb(1) ELSE 'null'::jsonb END), false);
        committed := expected + 1;
        UPDATE public.chats SET messages_v = committed, updated_at = stamp, last_edited_overall_timestamp = stamp,
            last_message_timestamp = (message ->> 'created_at')::integer
        WHERE id = chat.id AND messages_v = expected AND (CASE WHEN nullif(chat.hashed_team_id, '') IS NOT NULL
            THEN hashed_team_id = chat.hashed_team_id ELSE hashed_user_id = owner END);
        GET DIAGNOSTICS changed = ROW_COUNT;
        IF changed <> 1 THEN PERFORM public.openmates_ro_fail('version_conflict', 'OM409'); END IF;
    END IF;
    UPDATE public.chat_recovery_outputs SET state = 'ACKNOWLEDGED', acknowledged_at = now_ts,
        canonical_digest = content_digest, sealed_payload = NULL
    WHERE id = rec.id AND state = 'PENDING';
    RETURN jsonb_build_object('record_id', rec.id, 'state', 'ACKNOWLEDGED', 'target_chat_id', rec.target_chat_id,
        'committed_messages_v', committed, 'idempotent', idempotent);
END;
$f$;

-- persistOutputSummary.
CREATE FUNCTION public.openmates_ro_persist_summary(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    device text := public.openmates_rj_text(body, 'device_hash', 'invalid_device', 128);
    record_key uuid := public.openmates_rj_uuid(body, 'record_id', 'invalid_record_id');
    expected integer := public.openmates_rj_int(body, 'expected_metadata_v', 'invalid_metadata_version');
    summary text := public.openmates_rj_text(body, 'encrypted_summary', 'invalid_encrypted_summary', 16 * 1024 * 1024);
    metadata jsonb;
    source integer;
    field text;
    content_digest text := body ->> '_canonical_digest';
    rec public.chat_recovery_outputs%ROWTYPE;
    root_chat public.chats%ROWTYPE;
    chat public.chats%ROWTYPE;
    preflight public.chat_turn_preflights%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
    orchestration public.sub_chat_orchestrations%ROWTYPE;
    advanced boolean;
    newer boolean := false;
    updates jsonb := '{}'::jsonb;
    applied jsonb := '[]'::jsonb;
    title_version integer;
    stamp integer := floor(extract(epoch FROM now_ts))::integer;
    changed integer;
BEGIN
    metadata := jsonb_build_object('encrypted_chat_summary', summary);
    FOREACH field IN ARRAY ARRAY['encrypted_title', 'encrypted_category', 'encrypted_icon'] LOOP
        IF body ? field THEN
            metadata := metadata || jsonb_build_object(field, public.openmates_rj_text(body, field, 'invalid_encrypted_metadata', 4096));
        END IF;
    END LOOP;
    IF body ? 'source_metadata_v' THEN
        source := public.openmates_rj_int(body, 'source_metadata_v', 'invalid_metadata_version');
    END IF;
    IF (SELECT count(*) FROM jsonb_object_keys(metadata)) > 1 AND source IS NULL THEN
        PERFORM public.openmates_ro_fail('metadata_source_version_required', 'OM400');
    END IF;
    rec := public.openmates_ro_locked_record(record_key, owner);
    IF rec.output_kind <> 'summary' THEN PERFORM public.openmates_ro_fail('output_kind_mismatch', 'OM409'); END IF;
    IF rec.subject_id LIKE '%:generated-metadata' AND source IS NULL THEN
        PERFORM public.openmates_ro_fail('metadata_source_version_required', 'OM400');
    END IF;
    chat := public.openmates_ro_record_chats(rec, owner);
    SELECT * INTO root_chat FROM public.chats WHERE id = rec.root_chat_id;
    IF rec.state = 'ACKNOWLEDGED' THEN
        IF rec.canonical_digest IS DISTINCT FROM content_digest THEN
            PERFORM public.openmates_ro_fail('canonical_output_mismatch', 'OM409');
        END IF;
        FOREACH field IN ARRAY ARRAY['encrypted_chat_summary', 'encrypted_title', 'encrypted_category', 'encrypted_icon'] LOOP
            IF metadata ? field AND (to_jsonb(chat) -> field) = (metadata -> field) THEN
                applied := applied || to_jsonb(field);
            END IF;
        END LOOP;
        RETURN jsonb_build_object('record_id', record_key, 'state', 'ACKNOWLEDGED', 'target_chat_id', rec.target_chat_id,
            'idempotent', true, 'committed_metadata_v', chat.metadata_v, 'committed_title_v', coalesce(chat.title_v, 0),
            'applied_fields', applied, 'superseded', jsonb_array_length(applied) = 0);
    END IF;
    IF rec.state IS DISTINCT FROM 'PENDING' THEN PERFORM public.openmates_ro_fail('invalid_output_state', 'OM409'); END IF;
    IF chat.metadata_v IS DISTINCT FROM expected THEN PERFORM public.openmates_ro_fail('version_conflict', 'OM409'); END IF;
    advanced := source IS NOT NULL AND greatest(coalesce(chat.metadata_v, 0), coalesce(chat.title_v, 0)) > source;
    IF source IS NOT NULL THEN
        SELECT * INTO preflight FROM public.chat_turn_preflights WHERE id = rec.preflight_id;
        IF NOT FOUND OR preflight.deletion_invalidated_at IS NOT NULL OR preflight.chat_id IS DISTINCT FROM rec.root_chat_id
           OR preflight.hashed_user_id IS DISTINCT FROM owner OR preflight.chat_key_version IS DISTINCT FROM rec.chat_key_version
           OR root_chat.encrypted_chat_key IS DISTINCT FROM preflight.wrapped_chat_key THEN
            PERFORM public.openmates_ro_fail('metadata_key_mismatch', 'OM409');
        END IF;
        IF rec.target_chat_id <> rec.root_chat_id THEN
            SELECT * INTO child FROM public.sub_chat_orchestration_children WHERE child_chat_id = rec.target_chat_id LIMIT 1;
            IF FOUND THEN
                SELECT * INTO orchestration FROM public.sub_chat_orchestrations WHERE id = child.orchestration_id;
            END IF;
            IF NOT FOUND OR orchestration.root_chat_id IS DISTINCT FROM rec.root_chat_id
               OR orchestration.hashed_user_id IS DISTINCT FROM owner
               OR child.inference_task_id IS DISTINCT FROM rec.inference_task_id
               OR child.parent_chat_id IS DISTINCT FROM chat.parent_id THEN
                PERFORM public.openmates_ro_fail('child_recovery_identity_mismatch', 'OM409');
            END IF;
        END IF;
        newer := EXISTS (SELECT 1 FROM public.chat_turn_preflights AS p
            WHERE p.chat_id = rec.target_chat_id AND p.hashed_user_id = owner AND p.deletion_invalidated_at IS NULL
              AND p.prepared_at > preflight.prepared_at);
    END IF;
    IF NOT newer THEN
        FOREACH field IN ARRAY ARRAY['encrypted_chat_summary', 'encrypted_title', 'encrypted_category', 'encrypted_icon'] LOOP
            IF metadata ? field AND (NOT advanced OR coalesce(to_jsonb(chat) ->> field, '') = '') THEN
                updates := updates || jsonb_build_object(field, metadata -> field);
                applied := applied || to_jsonb(field);
            END IF;
        END LOOP;
    END IF;
    IF jsonb_array_length(applied) = 0 THEN
        UPDATE public.chat_recovery_outputs SET state = 'ACKNOWLEDGED', acknowledged_at = now_ts,
            canonical_digest = content_digest, sealed_payload = NULL WHERE id = record_key AND state = 'PENDING';
        RETURN jsonb_build_object('record_id', record_key, 'state', 'ACKNOWLEDGED', 'target_chat_id', rec.target_chat_id,
            'committed_metadata_v', chat.metadata_v, 'applied_fields', '[]'::jsonb, 'superseded', true);
    END IF;
    title_version := coalesce(chat.title_v, 0) + CASE WHEN updates ? 'encrypted_title' THEN 1 ELSE 0 END;
    UPDATE public.chats SET
        encrypted_chat_summary = CASE WHEN updates ? 'encrypted_chat_summary' THEN updates ->> 'encrypted_chat_summary' ELSE encrypted_chat_summary END,
        encrypted_title = CASE WHEN updates ? 'encrypted_title' THEN updates ->> 'encrypted_title' ELSE encrypted_title END,
        encrypted_category = CASE WHEN updates ? 'encrypted_category' THEN updates ->> 'encrypted_category' ELSE encrypted_category END,
        encrypted_icon = CASE WHEN updates ? 'encrypted_icon' THEN updates ->> 'encrypted_icon' ELSE encrypted_icon END,
        metadata_v = expected + 1,
        title_v = CASE WHEN updates ? 'encrypted_title' THEN title_version ELSE title_v END,
        updated_at = stamp
    WHERE id = chat.id AND metadata_v = expected AND (CASE WHEN nullif(chat.hashed_team_id, '') IS NOT NULL
        THEN hashed_team_id = chat.hashed_team_id ELSE hashed_user_id = owner END);
    GET DIAGNOSTICS changed = ROW_COUNT;
    IF changed <> 1 THEN PERFORM public.openmates_ro_fail('version_conflict', 'OM409'); END IF;
    UPDATE public.chat_recovery_outputs SET state = 'ACKNOWLEDGED', acknowledged_at = now_ts,
        canonical_digest = content_digest, sealed_payload = NULL WHERE id = record_key AND state = 'PENDING';
    RETURN jsonb_build_object('record_id', record_key, 'state', 'ACKNOWLEDGED', 'target_chat_id', rec.target_chat_id,
        'committed_metadata_v', expected + 1, 'committed_title_v', title_version, 'applied_fields', applied);
END;
$f$;

-- acknowledgeOutputCheckpoint.
CREATE FUNCTION public.openmates_ro_ack_checkpoint(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    device text := public.openmates_rj_text(body, 'device_hash', 'invalid_device', 128);
    record_key uuid := public.openmates_rj_uuid(body, 'record_id', 'invalid_record_id');
    summary text := public.openmates_rj_text(body, 'encrypted_summary', 'invalid_encrypted_summary', 16 * 1024 * 1024);
    boundary text := public.openmates_rj_text(body, 'compressed_up_to_message_id', 'invalid_checkpoint_boundary', 255);
    manifest jsonb := nullif(body -> 'covered_message_ids', 'null'::jsonb);
    content_digest text := encode(sha256(convert_to(summary, 'UTF8')), 'hex');
    rec public.chat_recovery_outputs%ROWTYPE;
    checkpoint public.chat_compression_checkpoints%ROWTYPE;
    previous text;
    current text;
BEGIN
    IF manifest IS NOT NULL THEN
        IF jsonb_typeof(manifest) <> 'array' OR jsonb_array_length(manifest) NOT BETWEEN 1 AND 20000
           OR EXISTS (SELECT 1 FROM jsonb_array_elements(manifest) AS m(value)
                      WHERE jsonb_typeof(m.value) <> 'string' OR (m.value #>> '{}') = '' OR char_length(m.value #>> '{}') > 255)
           OR coalesce((body ->> '_manifest_bytes')::bigint, 0) > 1048576 THEN
            PERFORM public.openmates_ro_fail('invalid_checkpoint_manifest', 'OM400');
        END IF;
        FOR current IN SELECT m.value #>> '{}' FROM jsonb_array_elements(manifest) WITH ORDINALITY AS m(value, ord) ORDER BY ord LOOP
            IF previous IS NOT NULL AND previous COLLATE "C" >= current COLLATE "C" THEN
                PERFORM public.openmates_ro_fail('invalid_checkpoint_manifest', 'OM400');
            END IF;
            previous := current;
        END LOOP;
    END IF;
    rec := public.openmates_ro_locked_record(record_key, owner);
    IF rec.output_kind <> 'checkpoint' THEN PERFORM public.openmates_ro_fail('output_kind_mismatch', 'OM409'); END IF;
    PERFORM public.openmates_ro_record_chats(rec, owner);
    IF rec.state = 'ACKNOWLEDGED' THEN
        IF rec.canonical_digest IS DISTINCT FROM content_digest THEN
            PERFORM public.openmates_ro_fail('canonical_output_mismatch', 'OM409');
        END IF;
        RETURN jsonb_build_object('record_id', rec.id, 'state', 'ACKNOWLEDGED', 'target_chat_id', rec.target_chat_id, 'idempotent', true);
    END IF;
    IF rec.state IS DISTINCT FROM 'PENDING' THEN PERFORM public.openmates_ro_fail('invalid_output_state', 'OM409'); END IF;
    SELECT * INTO checkpoint FROM public.chat_compression_checkpoints WHERE id::text = rec.subject_id LIMIT 1;
    IF NOT FOUND OR checkpoint.chat_id IS DISTINCT FROM rec.target_chat_id::text
       OR checkpoint.hashed_user_id IS DISTINCT FROM owner OR checkpoint.encrypted_summary IS DISTINCT FROM summary
       OR checkpoint.compressed_up_to_message_id IS DISTINCT FROM boundary
       OR checkpoint.covered_message_ids::jsonb IS DISTINCT FROM manifest THEN
        PERFORM public.openmates_ro_fail('canonical_checkpoint_mismatch', 'OM409');
    END IF;
    UPDATE public.chat_recovery_outputs SET state = 'ACKNOWLEDGED', acknowledged_at = now_ts,
        canonical_digest = content_digest, sealed_payload = NULL WHERE id = rec.id AND state = 'PENDING';
    RETURN jsonb_build_object('record_id', rec.id, 'state', 'ACKNOWLEDGED', 'target_chat_id', rec.target_chat_id);
END;
$f$;

-- markChildLifecycle.
CREATE FUNCTION public.openmates_ro_mark_child(operation text, body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    child_id uuid := public.openmates_rj_uuid(body, 'child_chat_id', 'invalid_child_chat_id');
    root_id uuid;
    chat public.chats%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
    orchestration public.sub_chat_orchestrations%ROWTYPE;
    batch public.sub_chat_orchestration_batches%ROWTYPE;
    continuation uuid;
    field text;
    already boolean;
BEGIN
    IF jsonb_typeof(body -> 'root_chat_id') IS NOT NULL AND jsonb_typeof(body -> 'root_chat_id') <> 'null'
       AND body ->> 'root_chat_id' <> '' THEN
        root_id := public.openmates_rj_uuid(body, 'root_chat_id', 'invalid_root_chat_id');
    END IF;
    PERFORM public.openmates_prod_unfenced(owner);
    PERFORM public.openmates_prod_lock_chats(child_id, root_id);
    chat := public.openmates_prod_output_chat(child_id, owner);
    IF NOT coalesce(chat.is_sub_chat, false) OR chat.parent_id IS NULL THEN
        IF operation = 'mark_child_canonical_acknowledged' THEN
            RETURN jsonb_build_object('child_chat_id', child_id, 'skipped', true);
        END IF;
        PERFORM public.openmates_ro_fail('not_child_chat', 'OM409');
    END IF;
    SELECT * INTO child FROM public.sub_chat_orchestration_children WHERE child_chat_id = child_id LIMIT 1;
    IF FOUND THEN
        SELECT * INTO orchestration FROM public.sub_chat_orchestrations WHERE id = child.orchestration_id;
    END IF;
    IF NOT FOUND OR orchestration.hashed_user_id IS DISTINCT FROM owner
       OR (root_id IS NOT NULL AND orchestration.root_chat_id IS DISTINCT FROM root_id) THEN
        PERFORM public.openmates_ro_fail('child_recovery_identity_mismatch', 'OM409');
    END IF;
    IF operation = 'mark_child_result_delivered' THEN
        IF child.state IS DISTINCT FROM 'completed' THEN PERFORM public.openmates_ro_fail('child_not_completed', 'OM409'); END IF;
        IF NOT EXISTS (SELECT 1 FROM public.chat_recovery_outputs AS o WHERE o.hashed_user_id = owner
                       AND o.target_chat_id = child_id AND o.output_kind = 'message' AND o.deleted_at IS NULL) THEN
            PERFORM public.openmates_ro_fail('sealed_child_result_missing', 'OM409');
        END IF;
        field := 'child_result_delivered_at';
    ELSIF operation = 'mark_child_parent_consumed' THEN
        SELECT * INTO batch FROM public.sub_chat_orchestration_batches WHERE id = child.batch_id;
        continuation := public.openmates_rj_uuid(body, 'continuation_task_id', 'invalid_continuation_task_id');
        IF chat.child_result_delivered_at IS NULL OR NOT FOUND OR batch.continuation_dispatched_at IS NULL
           OR batch.continuation_task_id IS DISTINCT FROM continuation
           OR batch.parent_chat_id IS DISTINCT FROM chat.parent_id THEN
            PERFORM public.openmates_ro_fail('child_parent_not_consumed', 'OM409');
        END IF;
        field := 'child_parent_consumed_at';
    ELSE
        IF nullif(chat.encrypted_chat_key, '') IS NULL THEN PERFORM public.openmates_ro_fail('child_key_not_acknowledged', 'OM409'); END IF;
        IF EXISTS (SELECT 1 FROM public.chat_recovery_outputs AS o WHERE o.hashed_user_id = owner AND o.target_chat_id = child_id
                   AND o.state IN ('PREPARING', 'PENDING') AND o.deleted_at IS NULL)
           OR NOT EXISTS (SELECT 1 FROM public.chat_recovery_outputs AS o WHERE o.hashed_user_id = owner
                          AND o.target_chat_id = child_id AND o.output_kind = 'message' AND o.state = 'ACKNOWLEDGED'
                          AND o.deleted_at IS NULL) THEN
            PERFORM public.openmates_ro_fail('child_canonical_ack_pending', 'OM409');
        END IF;
        field := 'child_canonical_acknowledged_at';
    END IF;
    already := (to_jsonb(chat) ->> field) IS NOT NULL;
    IF NOT already THEN
        EXECUTE format('UPDATE public.chats SET %I = $1 WHERE id = $2 AND (CASE WHEN nullif($3, '''') IS NOT NULL '
            'THEN hashed_team_id = $3 ELSE hashed_user_id = $4 END)', field)
        USING now_ts, chat.id, chat.hashed_team_id, owner;
    END IF;
    RETURN jsonb_build_object('child_chat_id', child_id, 'state', field, 'idempotent', already);
END;
$f$;

-- persistTerminal.
CREATE FUNCTION public.openmates_ro_persist_terminal(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    job_key uuid := public.openmates_rj_uuid(body, 'job_id', 'invalid_job_id');
    owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    expected integer := public.openmates_rj_int(body, 'expected_messages_v', 'invalid_message_version');
    raw jsonb := body -> 'encrypted_assistant_message';
    content_digest text := body ->> '_ciphertext_digest';
    snapshot public.chat_completion_recovery_jobs%ROWTYPE;
    job public.chat_completion_recovery_jobs%ROWTYPE;
    chat public.chats%ROWTYPE;
    message jsonb;
    personal_chat uuid;
    personal_turn uuid;
    committed integer;
    stamp integer := floor(extract(epoch FROM now_ts))::integer;
    changed integer;
BEGIN
    IF jsonb_typeof(raw) IS DISTINCT FROM 'object' THEN PERFORM public.openmates_ro_fail('invalid_request', 'OM400'); END IF;
    SELECT * INTO snapshot FROM public.chat_completion_recovery_jobs WHERE id = job_key;
    IF NOT FOUND OR snapshot.hashed_user_id IS DISTINCT FROM owner THEN
        PERFORM public.openmates_ro_fail('recovery_job_not_found', 'OM404');
    END IF;
    PERFORM public.openmates_prod_unfenced(owner);
    PERFORM public.openmates_prod_lock_chats(snapshot.chat_id);
    job := public.openmates_rj_active_job(job_key, owner);
    chat := public.openmates_prod_output_chat(job.chat_id, owner);
    IF body ? 'personal_chat_id' OR body ? 'personal_turn_id' THEN
        personal_chat := public.openmates_rj_uuid(body, 'personal_chat_id', 'invalid_chat');
        personal_turn := public.openmates_rj_uuid(body, 'personal_turn_id', 'invalid_turn');
        IF job.chat_id IS DISTINCT FROM personal_chat OR job.turn_id IS DISTINCT FROM personal_turn
           OR nullif(chat.hashed_team_id, '') IS NOT NULL OR chat.chat_visibility IN ('direct', 'public')
           OR NOT EXISTS (SELECT 1 FROM public.chat_turn_preflights AS p
                          WHERE p.id = job.preflight_id AND p.hashed_user_id = job.hashed_user_id
                            AND p.chat_id = personal_chat AND p.turn_id = personal_turn
                            AND p.device_hash = body ->> 'device_hash') THEN
            PERFORM public.openmates_ro_fail('recovery_job_not_found', 'OM404');
        END IF;
    END IF;
    IF job.state = 'TERMINAL' THEN
        IF job.terminal_ciphertext_digest IS DISTINCT FROM content_digest
           OR job.assistant_message_id IS DISTINCT FROM raw ->> 'client_message_id' THEN
            PERFORM public.openmates_ro_fail('terminal_identity_mismatch', 'OM409');
        END IF;
        RETURN jsonb_build_object('job_id', job.id, 'state', 'TERMINAL', 'idempotent', true);
    END IF;
    PERFORM public.openmates_rj_verify_lease(job, body, now_ts);
    message := public.openmates_ro_message(raw, 'assistant', job.chat_id, owner);
    IF message ->> 'client_message_id' IS DISTINCT FROM job.assistant_message_id THEN
        PERFORM public.openmates_ro_fail('message_identity_mismatch', 'OM409');
    END IF;
    IF EXISTS (SELECT 1 FROM public.messages AS m WHERE m.client_message_id = job.assistant_message_id) THEN
        IF EXISTS (SELECT 1 FROM public.messages AS m WHERE m.client_message_id = job.assistant_message_id
                   AND (m.chat_id IS DISTINCT FROM job.chat_id::text OR m.hashed_user_id IS DISTINCT FROM owner
                        OR m.role IS DISTINCT FROM 'assistant')) THEN
            PERFORM public.openmates_ro_fail('message_identity_conflict', 'OM409');
        END IF;
        committed := chat.messages_v;
    ELSE
        IF chat.messages_v IS DISTINCT FROM expected THEN PERFORM public.openmates_ro_fail('version_conflict', 'OM409'); END IF;
        PERFORM public.openmates_archive_insert_present('public.messages'::regclass,
            message || jsonb_build_object('id', gen_random_uuid()), false);
        committed := expected + 1;
        UPDATE public.chats SET messages_v = committed, updated_at = stamp, last_edited_overall_timestamp = stamp,
            last_message_timestamp = (message ->> 'created_at')::integer
        WHERE id = chat.id AND messages_v = expected AND (CASE WHEN nullif(chat.hashed_team_id, '') IS NOT NULL
            THEN hashed_team_id = chat.hashed_team_id ELSE hashed_user_id = owner END);
        GET DIAGNOSTICS changed = ROW_COUNT;
        IF changed <> 1 THEN PERFORM public.openmates_ro_fail('version_conflict', 'OM409'); END IF;
    END IF;
    UPDATE public.chat_completion_recovery_jobs SET state = 'TERMINAL', sealed_payload = NULL, sealed_payload_digest = NULL,
        lease_token_digest = NULL, lease_holder_hash = NULL, lease_expires_at = NULL, tenure_started_at = NULL,
        terminal_ciphertext_digest = content_digest, completed_at = now_ts,
        tombstone_expires_at = now_ts + interval '24 hours'
    WHERE id = job.id AND lease_generation = job.lease_generation;
    UPDATE public.chat_turn_preflights SET state = 'TERMINAL', terminal_at = now_ts WHERE id = job.preflight_id;
    IF snapshot.id IS NOT NULL AND committed = chat.messages_v THEN
        RETURN jsonb_build_object('job_id', job.id, 'state', 'TERMINAL', 'idempotent', true, 'committed_messages_v', chat.messages_v);
    END IF;
    RETURN jsonb_build_object('job_id', job.id, 'state', 'TERMINAL', 'idempotent', false, 'committed_messages_v', committed);
END;
$f$;

-- Entry point: one call is one transaction, as one extension database.transaction.
CREATE FUNCTION public.openmates_write_chat_recovery_outputs(operation text, body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $write$
DECLARE
    now_ts timestamptz := date_trunc('milliseconds', clock_timestamp());
BEGIN
    IF operation = 'create_sealed_output' THEN RETURN public.openmates_ro_create(body, now_ts, false);
    ELSIF operation = 'prepare_sealed_output' THEN RETURN public.openmates_ro_create(body, now_ts, true);
    ELSIF operation = 'create_sealed_outputs' THEN RETURN public.openmates_ro_create_batch(body, now_ts);
    ELSIF operation = 'persist_output_message' THEN RETURN public.openmates_ro_persist_message(body, now_ts);
    ELSIF operation = 'persist_output_summary' THEN RETURN public.openmates_ro_persist_summary(body, now_ts);
    ELSIF operation = 'acknowledge_output_checkpoint' THEN RETURN public.openmates_ro_ack_checkpoint(body, now_ts);
    ELSIF operation IN ('mark_child_result_delivered', 'mark_child_parent_consumed', 'mark_child_canonical_acknowledged') THEN
        RETURN public.openmates_ro_mark_child(operation, body, now_ts);
    ELSIF operation = 'persist_terminal' THEN RETURN public.openmates_ro_persist_terminal(body, now_ts);
    END IF;
    RAISE EXCEPTION 'unsupported_operation' USING ERRCODE = 'OM400';
END;
$write$;

REVOKE ALL ON FUNCTION public.openmates_ro_fail(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_b64url(jsonb,text,integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_envelope(jsonb,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_s3_keys(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_receipt(public.chat_recovery_outputs) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_create(jsonb,timestamptz,boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_create_batch(jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_locked_record(uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_record_chats(public.chat_recovery_outputs,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_message(jsonb,text,uuid,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_persist_message(jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_persist_summary(jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_ack_checkpoint(jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_mark_child(text,jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_persist_terminal(jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_write_chat_recovery_outputs(text,jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_recovery_outputs(text,jsonb) TO om_data_chat_recovery_outputs;
GRANT USAGE ON SCHEMA public TO om_data_chat_recovery_outputs;
