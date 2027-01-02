SET LOCAL search_path TO pg_catalog;

-- acknowledge_output_embed of the chat-recovery-transaction extension (acknowledgeOutputEmbed and
-- maybeCompleteOutputProducer). Lock order as in the extension: account fence lock, then the
-- `embed:<subject>` advisory lock, then the chat locks and the output row (openmates_ro_locked_record).
-- The function only reads and updates rows: the extension makes no S3 call here; the s3_file_keys
-- promotion is a row update on the verified head embed. Field whitelist and protocol version are
-- validated by the Rust service. Reuses the 0078/0080/0091 helpers.

-- maybeCompleteOutputProducer: completes a PENDING closed producer once every expected ordinal
-- (0 plus the registered children) has exactly one ACKNOWLEDGED output.
CREATE FUNCTION public.openmates_ro_complete_producer(intent_key uuid, now_ts timestamptz) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    intent public.chat_recovery_output_producers%ROWTYPE;
    expected integer[];
    total integer;
BEGIN
    IF intent_key IS NULL THEN RETURN; END IF;
    SELECT * INTO intent FROM public.chat_recovery_output_producers WHERE id = intent_key FOR UPDATE;
    IF NOT FOUND OR intent.state IS DISTINCT FROM 'PENDING' OR intent.registration_closed_at IS NULL THEN RETURN; END IF;
    SELECT array_agg(DISTINCT ordinal) INTO expected FROM (
        SELECT 0 AS ordinal
        UNION ALL
        SELECT child.ordinal FROM public.chat_recovery_output_producer_children AS child
        WHERE child.producer_intent_id = intent_key
    ) AS ordinals;
    SELECT count(*) INTO total FROM public.chat_recovery_outputs WHERE producer_intent_id = intent_key;
    IF total <> cardinality(expected) OR EXISTS (
        SELECT 1 FROM public.chat_recovery_outputs AS output
        WHERE output.producer_intent_id = intent_key
          AND (output.producer_ordinal IS NULL OR NOT (output.producer_ordinal = ANY (expected))
               OR output.state IS DISTINCT FROM 'ACKNOWLEDGED')
    ) THEN RETURN; END IF;
    UPDATE public.chat_recovery_output_producers SET state = 'COMPLETED', completed_at = now_ts
    WHERE id = intent_key AND state = 'PENDING';
END;
$f$;

CREATE FUNCTION public.openmates_ro_ack_embed(body jsonb, now_ts timestamptz) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := public.openmates_rj_text(body, 'hashed_user_id', 'invalid_owner', 64);
    device text := public.openmates_rj_text(body, 'device_hash', 'invalid_device', 128);
    record_key uuid := public.openmates_rj_uuid(body, 'record_id', 'invalid_record_id');
    canonical text := public.openmates_rj_hex(body, 'canonical_digest', 'invalid_canonical_digest');
    supplied text;
    source text;
    candidate public.chat_recovery_outputs%ROWTYPE;
    rec public.chat_recovery_outputs%ROWTYPE;
    embed public.embeds%ROWTYPE;
    diff public.embed_diffs%ROWTYPE;
    key_subject text;
    chat_hash text;
    persisted text;
    s3 jsonb;
    s3_text text;
    promoted integer;
BEGIN
    IF jsonb_typeof(body -> 'canonical_source') IS NOT NULL AND jsonb_typeof(body -> 'canonical_source') <> 'null' THEN
        supplied := public.openmates_rj_text(body, 'canonical_source', 'invalid_canonical_source', 16);
        IF supplied NOT IN ('head', 'version_row') THEN
            PERFORM public.openmates_ro_fail('invalid_canonical_source', 'OM400');
        END IF;
    END IF;
    PERFORM public.openmates_prod_unfenced(owner);
    SELECT * INTO candidate FROM public.chat_recovery_outputs WHERE id = record_key AND hashed_user_id = owner LIMIT 1;
    IF NOT FOUND OR candidate.deleted_at IS NOT NULL THEN PERFORM public.openmates_ro_fail('recovery_output_not_found', 'OM404'); END IF;
    IF candidate.output_kind NOT IN ('embed', 'diff') THEN PERFORM public.openmates_ro_fail('output_kind_mismatch', 'OM409'); END IF;
    PERFORM public.openmates_prod_lock('embed:' || candidate.subject_id);
    rec := public.openmates_ro_locked_record(record_key, owner);
    IF rec.output_kind NOT IN ('embed', 'diff') THEN PERFORM public.openmates_ro_fail('output_kind_mismatch', 'OM409'); END IF;
    IF rec.subject_id IS DISTINCT FROM candidate.subject_id THEN PERFORM public.openmates_ro_fail('output_identity_mismatch', 'OM409'); END IF;
    PERFORM public.openmates_ro_record_chats(rec, owner);
    source := coalesce(supplied, CASE WHEN rec.output_kind = 'diff' THEN 'version_row' ELSE 'head' END);
    IF rec.state = 'ACKNOWLEDGED' THEN
        IF rec.canonical_digest IS DISTINCT FROM canonical THEN PERFORM public.openmates_ro_fail('canonical_output_mismatch', 'OM409'); END IF;
        RETURN jsonb_build_object('record_id', rec.id, 'state', rec.state, 'target_chat_id', rec.target_chat_id, 'idempotent', true);
    END IF;
    IF rec.state IS DISTINCT FROM 'PENDING' THEN PERFORM public.openmates_ro_fail('invalid_output_state', 'OM409'); END IF;
    chat_hash := public.openmates_prod_hash(rec.target_chat_id::text);
    SELECT * INTO embed FROM public.embeds WHERE embed_id = rec.subject_id AND hashed_user_id = owner LIMIT 1;
    IF NOT FOUND OR embed.hashed_chat_id IS DISTINCT FROM chat_hash
       OR coalesce(embed.encrypted_content, '') = ''
       OR coalesce(nullif(embed.version_number, 0), 1) < rec.output_version THEN
        PERFORM public.openmates_ro_fail('canonical_embed_missing', 'OM409');
    END IF;
    key_subject := coalesce(nullif(embed.parent_embed_id, ''), rec.subject_id);
    IF NOT EXISTS (
        SELECT 1 FROM public.embed_keys AS wrapper
        WHERE wrapper.hashed_embed_id = public.openmates_prod_hash(key_subject) AND wrapper.hashed_user_id = owner
          AND wrapper.key_type = 'master' AND coalesce(wrapper.encrypted_embed_key, '') <> ''
    ) OR NOT EXISTS (
        SELECT 1 FROM public.embed_keys AS wrapper
        WHERE wrapper.hashed_embed_id = public.openmates_prod_hash(key_subject) AND wrapper.hashed_user_id = owner
          AND wrapper.key_type = 'chat' AND wrapper.hashed_chat_id = chat_hash
          AND coalesce(wrapper.encrypted_embed_key, '') <> ''
    ) THEN
        PERFORM public.openmates_ro_fail('canonical_embed_key_missing', 'OM409');
    END IF;
    IF rec.output_kind = 'diff' AND source <> 'version_row' THEN PERFORM public.openmates_ro_fail('canonical_source_mismatch', 'OM409'); END IF;
    IF rec.output_kind = 'embed' AND source = 'head' AND coalesce(nullif(embed.version_number, 0), 1) <> rec.output_version THEN
        PERFORM public.openmates_ro_fail('canonical_embed_head_advanced', 'OM409');
    END IF;
    IF source = 'head' AND rec.hashed_message_id IS NOT NULL AND embed.hashed_message_id IS DISTINCT FROM rec.hashed_message_id THEN
        PERFORM public.openmates_ro_fail('canonical_output_mismatch', 'OM409');
    END IF;
    persisted := public.openmates_prod_hash(embed.encrypted_content);
    IF rec.output_kind = 'diff' OR source = 'version_row' THEN
        SELECT * INTO diff FROM public.embed_diffs
        WHERE embed_id = rec.subject_id AND version_number = rec.output_version AND hashed_user_id = owner LIMIT 1;
        IF NOT FOUND OR (coalesce(diff.encrypted_snapshot, '') = '' AND coalesce(diff.encrypted_patch, '') = '') THEN
            PERFORM public.openmates_ro_fail('canonical_diff_missing', 'OM409');
        END IF;
        -- digest([snapshot || null, patch || null]) is sha256 of the stableJson array text.
        persisted := public.openmates_prod_hash('['
            || coalesce(to_jsonb(nullif(diff.encrypted_snapshot, ''))::text, 'null') || ','
            || coalesce(to_jsonb(nullif(diff.encrypted_patch, ''))::text, 'null') || ']');
    END IF;
    IF persisted IS DISTINCT FROM canonical THEN PERFORM public.openmates_ro_fail('canonical_output_mismatch', 'OM409'); END IF;
    s3 := public.openmates_ro_s3_keys(rec.s3_file_keys::jsonb);
    IF s3 IS NOT NULL AND source = 'head' THEN
        -- JSON.stringify text (compact, bucket first) so the json column stays byte-identical.
        SELECT '[' || coalesce(string_agg('{"bucket":"chatfiles","key":' || to_jsonb(item ->> 'key')::text || '}', ',' ORDER BY ord), '') || ']'
        INTO s3_text FROM jsonb_array_elements(s3) WITH ORDINALITY AS entry(item, ord);
        UPDATE public.embeds SET s3_file_keys = s3_text::json
        WHERE embed_id = rec.subject_id AND hashed_user_id = owner AND hashed_chat_id = chat_hash
          AND encrypted_content = embed.encrypted_content
          AND version_number IS NOT DISTINCT FROM embed.version_number;
        GET DIAGNOSTICS promoted = ROW_COUNT;
        IF promoted <> 1 THEN PERFORM public.openmates_ro_fail('canonical_output_mismatch', 'OM409'); END IF;
    END IF;
    UPDATE public.chat_recovery_outputs SET state = 'ACKNOWLEDGED', acknowledged_at = now_ts,
        canonical_digest = canonical, sealed_payload = NULL WHERE id = rec.id AND state = 'PENDING';
    PERFORM public.openmates_ro_complete_producer(rec.producer_intent_id, now_ts);
    RETURN jsonb_build_object('record_id', rec.id, 'state', 'ACKNOWLEDGED', 'target_chat_id', rec.target_chat_id);
END;
$f$;

-- Entry point: one call is one transaction, as one extension database.transaction.
CREATE FUNCTION public.openmates_write_chat_recovery_output_embed_ack(body jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $write$
BEGIN
    RETURN public.openmates_ro_ack_embed(body, date_trunc('milliseconds', clock_timestamp()));
END;
$write$;

REVOKE ALL ON FUNCTION public.openmates_ro_complete_producer(uuid,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_ro_ack_embed(jsonb,timestamptz) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_write_chat_recovery_output_embed_ack(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_write_chat_recovery_output_embed_ack(jsonb) TO om_data_chat_recovery_outputs;
