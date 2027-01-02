SET LOCAL search_path TO pg_catalog;

-- writeLegacyEmbed of the embed-version-transaction extension (operations.js) with
-- Directus gone: the last client embed head write, ported check for check. The Rust route
-- validates the request shape exactly like the extension (embed_legacy_write_request.rs)
-- and passes the normalized body; every lock, ownership, chat/Team scope, deleted-message
-- fence, registered-child, canonical precondition, ACK, bundle-wrapper and authored-asset
-- check runs here in the extension's order. Ciphertext columns are copied byte for byte
-- and never parsed (only the OMRV1 epoch prefix, which the extension also reads). Failures
-- raise SQLSTATE OM400/OM403/OM404/OM409 with the extension's error code as the message.
-- Add-only: reuses the helpers of migration 0067; nothing existing is altered.

-- logicalEmbedVersion(value, status): null is v1, anything below 1 is refused.
CREATE FUNCTION public.openmates_embed_logical_version(value integer, refusal text) RETURNS integer
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $logical$
BEGIN
    IF value IS NULL THEN
        RETURN 1;
    END IF;
    IF value < 1 THEN
        RAISE EXCEPTION 'invalid_canonical_embed_version'
            USING ERRCODE = CASE WHEN refusal = '400' THEN 'OM400' ELSE 'OM409' END;
    END IF;
    RETURN value;
END;
$logical$;

-- stableJson(existing ?? null) === stableJson(proposed ?? null) for the json columns. A
-- stored JSON string is parsed once like the extension does; unparsable text never matches.
CREATE FUNCTION public.openmates_embed_json_same(existing json, proposed jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $same$
DECLARE
    stored jsonb;
BEGIN
    stored := coalesce(existing::jsonb, 'null'::jsonb);
    IF jsonb_typeof(stored) = 'string' THEN
        BEGIN
            stored := (stored #>> '{}')::jsonb;
        EXCEPTION WHEN invalid_text_representation THEN
            RETURN false;
        END;
    END IF;
    RETURN stored = coalesce(proposed, 'null'::jsonb);
END;
$same$;

-- unionFileKeys: first-seen order of the stored and incoming (bucket, key) references.
CREATE FUNCTION public.openmates_embed_union_file_keys(existing json, incoming jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $union$
DECLARE
    lists jsonb[];
    list jsonb;
    ref jsonb;
    merged jsonb := '[]'::jsonb;
    seen text[] := ARRAY[]::text[];
    identity text;
    idx integer;
BEGIN
    -- The stored list may itself be JSON text; the incoming list is already parsed.
    list := coalesce(existing::jsonb, 'null'::jsonb);
    IF jsonb_typeof(list) = 'string' THEN
        BEGIN
            list := (list #>> '{}')::jsonb;
        EXCEPTION WHEN invalid_text_representation THEN
            RAISE EXCEPTION 'invalid_s3_file_keys' USING ERRCODE = 'OM400';
        END;
    END IF;
    lists := ARRAY[list, coalesce(incoming, 'null'::jsonb)];
    FOR idx IN 1..2 LOOP
        list := lists[idx];
        IF jsonb_typeof(list) = 'null' THEN
            CONTINUE;
        END IF;
        IF jsonb_typeof(list) <> 'array' THEN
            RAISE EXCEPTION 'invalid_s3_file_keys' USING ERRCODE = 'OM400';
        END IF;
        FOR ref IN SELECT value FROM jsonb_array_elements(list) LOOP
            IF jsonb_typeof(ref) <> 'object' OR jsonb_typeof(ref -> 'bucket') IS DISTINCT FROM 'string'
               OR jsonb_typeof(ref -> 'key') IS DISTINCT FROM 'string' OR (ref ->> 'key') = '' THEN
                RAISE EXCEPTION 'invalid_s3_file_keys' USING ERRCODE = 'OM400';
            END IF;
            identity := (ref ->> 'bucket') || E'\u0001' || (ref ->> 'key');
            IF NOT identity = ANY (seen) THEN
                seen := seen || identity;
                merged := merged || jsonb_build_array(
                    jsonb_build_object('bucket', ref -> 'bucket', 'key', ref -> 'key'));
            END IF;
        END LOOP;
    END LOOP;
    RETURN merged;
END;
$union$;

-- The writable embed columns of one payload as a typed row; JSON null members are dropped
-- first so a null JSON column stays SQL NULL.
CREATE FUNCTION public.openmates_embed_row_values(vals jsonb) RETURNS public.embeds
LANGUAGE sql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $values$
    SELECT r.* FROM jsonb_populate_record(NULL::public.embeds, coalesce(
        (SELECT jsonb_object_agg(key, value) FROM jsonb_each(vals) WHERE value <> 'null'::jsonb),
        '{}'::jsonb)) AS r
$values$;

CREATE FUNCTION public.openmates_embed_check_columns(vals jsonb) RETURNS void
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $columns$
BEGIN
    IF EXISTS (
        SELECT 1 FROM jsonb_object_keys(vals) AS k
        WHERE k NOT IN ('embed_id', 'hashed_chat_id', 'hashed_message_id', 'hashed_task_id',
            'encrypted_type', 'status', 'hashed_user_id', 'app_id', 'skill_id', 'hashed_team_id',
            'workspace_origin', 'root_embed_id', 'is_private', 'is_shared', 'shared_with_users',
            'embed_ids', 'encrypted_content', 'encrypted_text_preview', 'parent_embed_id',
            'version_number', 'encrypted_diff', 'file_path', 'content_hash', 'created_at',
            'updated_at', 'encryption_mode', 'vault_key_id', 's3_file_keys', 'hashed_embed_id')
    ) THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
END;
$columns$;

CREATE FUNCTION public.openmates_embed_insert_head(vals jsonb) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $insert$
DECLARE
    columns text;
BEGIN
    PERFORM public.openmates_embed_check_columns(vals);
    SELECT string_agg(format('%I', key), ', ') INTO columns FROM jsonb_each(vals);
    EXECUTE format('INSERT INTO public.embeds (id, %s) SELECT gen_random_uuid(), %s '
        'FROM public.openmates_embed_row_values($1)', columns, columns) USING vals;
END;
$insert$;

CREATE FUNCTION public.openmates_embed_update_head(head_pk uuid, vals jsonb) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $update$
DECLARE
    assignments text;
BEGIN
    PERFORM public.openmates_embed_check_columns(vals);
    SELECT string_agg(format('%1$I = r.%1$I', key), ', ') INTO assignments FROM jsonb_each(vals);
    EXECUTE format('UPDATE public.embeds AS t SET %s FROM public.openmates_embed_row_values($1) AS r '
        'WHERE t.id = $2', assignments) USING vals, head_pk;
END;
$update$;

-- assertMessageNotDeleted: the message fence is the v5-style id of owner/chat/message hashes.
CREATE FUNCTION public.openmates_embed_assert_not_deleted(actor text, scope jsonb) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $deleted$
DECLARE
    chat_hash text := scope ->> 'hashed_chat_id';
    message_hash text := scope ->> 'hashed_message_id';
    bytes bytea;
    fence public.chat_recovery_chat_deletion_fences%ROWTYPE;
BEGIN
    IF coalesce(chat_hash, '') !~ '^[0-9a-f]{64}$' OR coalesce(message_hash, '') !~ '^[0-9a-f]{64}$' THEN
        RETURN;
    END IF;
    bytes := substring(public.digest(
        decode(repeat('00', 16), 'hex') || convert_to('message-delete:' || actor || ':' || chat_hash
            || ':' || message_hash, 'UTF8'), 'sha1') from 1 for 16);
    bytes := set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 80);
    bytes := set_byte(bytes, 8, (get_byte(bytes, 8) & 63) | 128);
    SELECT f.* INTO fence FROM public.chat_recovery_chat_deletion_fences AS f
    WHERE f.id = encode(bytes, 'hex')::uuid AND f.scope = 'message'
      AND f.hashed_user_id = actor AND f.hashed_message_id = message_hash
    LIMIT 1 FOR SHARE OF f;
    IF FOUND AND fence.chat_id IS NOT NULL
       AND public.openmates_embed_sha256(fence.chat_id::text) = chat_hash THEN
        RAISE EXCEPTION 'message_output_deleted' USING ERRCODE = 'OM409';
    END IF;
END;
$deleted$;

-- requireRegisteredChildWrite (and requireChildRevisionHead): a UUIDv5 head is allowed only
-- when a sealed AI child owns this exact identity. Returns the verified chat's Team hash.
CREATE FUNCTION public.openmates_embed_registered_child_write(
    embed_in text, actor text, payload jsonb, version integer
) RETURNS text
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $child$
DECLARE
    candidate public.chat_recovery_outputs%ROWTYPE;
    output public.chat_recovery_outputs%ROWTYPE;
    producer public.chat_recovery_output_producers%ROWTYPE;
    child public.chat_recovery_output_producer_children%ROWTYPE;
    head public.embeds%ROWTYPE;
    chat public.chats%ROWTYPE;
    root public.chats%ROWTYPE;
    team_row public.teams%ROWTYPE;
    member_role text;
    revision boolean;
    chat_found boolean;
    root_found boolean;
    producer_found boolean;
    child_found boolean;
BEGIN
    IF payload ->> 'hashed_user_id' IS DISTINCT FROM actor
       OR coalesce(payload ->> 'parent_embed_id', '') = ''
       OR jsonb_typeof(payload -> 'hashed_chat_id') IS DISTINCT FROM 'string'
       OR jsonb_typeof(payload -> 'hashed_message_id') IS DISTINCT FROM 'string' THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO candidate FROM public.chat_recovery_outputs
    WHERE subject_id = embed_in AND hashed_user_id = actor AND output_kind = 'embed'
      AND output_version = version AND state IN ('PENDING', 'ACKNOWLEDGED') LIMIT 1;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    -- Chats are locked in sorted id order, then the output is re-read under its own lock.
    PERFORM 1 FROM public.chats
    WHERE id IN (candidate.root_chat_id, candidate.target_chat_id) ORDER BY id::text FOR SHARE;
    SELECT * INTO output FROM public.chat_recovery_outputs
    WHERE subject_id = embed_in AND hashed_user_id = actor AND output_kind = 'embed'
      AND output_version = version AND state IN ('PENDING', 'ACKNOWLEDGED') LIMIT 1 FOR SHARE;
    IF NOT FOUND OR output.deleted_at IS NOT NULL OR output.producer_intent_id IS NULL
       OR output.id IS DISTINCT FROM candidate.id
       OR output.root_chat_id IS DISTINCT FROM candidate.root_chat_id
       OR output.target_chat_id IS DISTINCT FROM candidate.target_chat_id
       OR output.producer_ordinal IS NULL OR output.producer_ordinal < 1 THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO producer FROM public.chat_recovery_output_producers
    WHERE id = output.producer_intent_id LIMIT 1 FOR SHARE;
    producer_found := FOUND;
    SELECT * INTO child FROM public.chat_recovery_output_producer_children
    WHERE producer_intent_id = output.producer_intent_id AND ordinal = output.producer_ordinal
      AND subject_id::text = embed_in AND output_kind = 'embed' AND output_version = version
    LIMIT 1 FOR SHARE;
    child_found := FOUND;
    -- A revision output belongs to a later message's producer, not to the child's parent.
    revision := producer_found AND producer.primary_embed_id::text IS DISTINCT FROM (payload ->> 'parent_embed_id');
    IF revision THEN
        SELECT * INTO head FROM public.embeds WHERE embed_id = embed_in LIMIT 1;
        IF NOT FOUND
           OR NOT coalesce(public.openmates_embed_is_media_child(embed_in, head.parent_embed_id,
                head.app_id, head.skill_id), false)
           OR head.hashed_user_id IS DISTINCT FROM actor OR version < 2
           OR (payload ->> 'app_id' IS NOT NULL AND payload ->> 'app_id' IS DISTINCT FROM head.app_id)
           OR (payload ->> 'skill_id' IS NOT NULL AND payload ->> 'skill_id' IS DISTINCT FROM head.skill_id)
           OR head.parent_embed_id IS NULL
           OR head.parent_embed_id IS DISTINCT FROM (payload ->> 'parent_embed_id')
           OR head.hashed_chat_id IS DISTINCT FROM (payload ->> 'hashed_chat_id')
           OR head.hashed_message_id IS DISTINCT FROM (payload ->> 'hashed_message_id')
           OR (head.root_embed_id IS NOT NULL AND head.root_embed_id IS DISTINCT FROM head.parent_embed_id)
           OR public.openmates_embed_logical_version(head.version_number, '409')
              NOT IN (version - 1, version) THEN
            RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
        END IF;
    END IF;
    IF NOT producer_found OR NOT child_found OR producer.state NOT IN ('PENDING', 'COMPLETED')
       OR producer.invalidated_at IS NOT NULL OR producer.hashed_user_id IS DISTINCT FROM actor
       OR producer.target_chat_id IS DISTINCT FROM output.target_chat_id
       OR producer.root_chat_id IS DISTINCT FROM output.root_chat_id
       OR output.hashed_user_id IS DISTINCT FROM actor
       OR (payload ->> 'hashed_chat_id') IS DISTINCT FROM public.openmates_embed_sha256(output.target_chat_id::text)
       OR (NOT revision AND (payload ->> 'hashed_message_id')
           IS DISTINCT FROM public.openmates_embed_sha256(producer.primary_message_id))
       OR (payload ->> 'root_embed_id' IS NOT NULL
           AND (payload ->> 'root_embed_id') IS DISTINCT FROM (payload ->> 'parent_embed_id')) THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO chat FROM public.chats WHERE id = output.target_chat_id LIMIT 1;
    chat_found := FOUND;
    SELECT * INTO root FROM public.chats WHERE id = output.root_chat_id LIMIT 1;
    root_found := FOUND;
    IF NOT chat_found OR NOT root_found OR chat.storage_state = 'deleting' OR root.storage_state = 'deleting'
       OR chat.hashed_team_id IS DISTINCT FROM producer.hashed_team_id
       OR root.hashed_team_id IS DISTINCT FROM chat.hashed_team_id
       OR (payload ->> 'hashed_team_id' IS NOT NULL
           AND (payload ->> 'hashed_team_id') IS DISTINCT FROM chat.hashed_team_id) THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    IF chat.hashed_team_id IS NOT NULL AND chat.hashed_team_id <> '' THEN
        SELECT * INTO team_row FROM public.teams
        WHERE hashed_team_id = chat.hashed_team_id AND status = 'active' LIMIT 1 FOR SHARE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
        END IF;
        SELECT m.role INTO member_role FROM public.team_memberships AS m
        WHERE m.hashed_team_id = chat.hashed_team_id AND m.hashed_user_id = actor AND m.status = 'active'
        LIMIT 1 FOR SHARE;
        IF member_role IS NULL OR member_role NOT IN ('owner', 'admin', 'member') THEN
            RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
        END IF;
    ELSIF chat.hashed_user_id IS DISTINCT FROM actor OR root.hashed_user_id IS DISTINCT FROM actor THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    RETURN chat.hashed_team_id;
END;
$child$;

-- persistBundleWrappers: both wrappers exist byte for byte or are created (not when verify only).
CREATE FUNCTION public.openmates_embed_persist_wrappers(
    embed_in text, actor text, wrappers jsonb, verify_only boolean
) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $wrappers$
DECLARE
    wrapper jsonb;
    key_row public.embed_keys%ROWTYPE;
    rows_seen integer;
    embed_hash text := public.openmates_embed_sha256(embed_in);
BEGIN
    FOR wrapper IN SELECT value FROM jsonb_array_elements(wrappers) LOOP
        -- JS order: lock up to two rows, refuse ambiguity first, then compare the single row.
        rows_seen := 0;
        FOR key_row IN SELECT * FROM public.embed_keys
            WHERE hashed_embed_id = embed_hash AND key_type = wrapper ->> 'key_type'
              AND hashed_chat_id IS NOT DISTINCT FROM (wrapper ->> 'hashed_chat_id') LIMIT 2 FOR UPDATE LOOP
            rows_seen := rows_seen + 1;
        END LOOP;
        IF rows_seen > 1 THEN
            RAISE EXCEPTION 'bundle_wrapper_ambiguous' USING ERRCODE = 'OM409';
        END IF;
        IF rows_seen = 1 AND (key_row.hashed_user_id IS DISTINCT FROM actor
           OR key_row.hashed_project_id IS NOT NULL OR key_row.hashed_team_id IS NOT NULL
           OR key_row.hashed_plan_id IS NOT NULL
           OR key_row.encrypted_embed_key IS DISTINCT FROM (wrapper ->> 'encrypted_embed_key')) THEN
            RAISE EXCEPTION 'bundle_wrapper_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF rows_seen = 0 THEN
            IF verify_only THEN
                RAISE EXCEPTION 'canonical_precondition_mismatch' USING ERRCODE = 'OM409';
            END IF;
            INSERT INTO public.embed_keys (id, hashed_embed_id, hashed_user_id, hashed_chat_id, key_type,
                encrypted_embed_key, created_at)
            VALUES (gen_random_uuid(), wrapper ->> 'hashed_embed_id', wrapper ->> 'hashed_user_id',
                wrapper ->> 'hashed_chat_id', wrapper ->> 'key_type', wrapper ->> 'encrypted_embed_key',
                (wrapper ->> 'created_at')::integer);
        END IF;
    END LOOP;
END;
$wrappers$;

-- promoteAuthoredAssetReferences: only server-registered dependencies, after the write gates.
CREATE FUNCTION public.openmates_embed_promote_assets(binding jsonb, embed_in text, actor text) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $promote$
DECLARE
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    entries jsonb;
    candidates jsonb;
    entry jsonb;
    embed_row public.embeds%ROWTYPE;
    chat_row public.chats%ROWTYPE;
    chat_found boolean;
    scope record;
    ref jsonb;
    seen text[] := ARRAY[]::text[];
BEGIN
    IF binding IS NULL THEN
        RETURN;
    END IF;
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims
    WHERE task_identity = binding ->> 'task_identity' LIMIT 1 FOR SHARE;
    IF NOT FOUND OR claim.state NOT IN ('CLAIMED', 'COMPLETED')
       OR claim.hashed_user_id IS DISTINCT FROM actor OR claim.actor_user_id IS NULL
       OR public.openmates_embed_sha256(claim.actor_user_id::text) <> actor THEN
        RAISE EXCEPTION 'authored_asset_claim_mismatch' USING ERRCODE = 'OM409';
    END IF;
    entries := coalesce(claim.output_asset_references::jsonb, 'null'::jsonb);
    IF jsonb_typeof(entries) = 'string' THEN
        BEGIN
            entries := (entries #>> '{}')::jsonb;
        EXCEPTION WHEN invalid_text_representation THEN
            RAISE EXCEPTION 'authored_asset_ledger_invalid' USING ERRCODE = 'OM409';
        END;
    END IF;
    -- jsonb text adds one space per separator; the 512 KiB bound is checked on that form.
    IF jsonb_typeof(entries) <> 'array' OR jsonb_array_length(entries) > 128
       OR octet_length(entries::text) > 512 * 1024 THEN
        RAISE EXCEPTION 'authored_asset_ledger_invalid' USING ERRCODE = 'OM409';
    END IF;
    SELECT jsonb_agg(e) INTO candidates FROM jsonb_array_elements(entries) AS e
    WHERE jsonb_typeof(e) = 'object' AND e -> 'embed_id' = to_jsonb(embed_in)
      AND e -> 'output_version' = binding -> 'output_version';
    IF candidates IS NULL OR jsonb_array_length(candidates) <> 1 THEN
        RAISE EXCEPTION 'authored_asset_binding_mismatch' USING ERRCODE = 'OM409';
    END IF;
    entry := candidates -> 0;
    IF (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(entry) AS k) IS DISTINCT FROM ARRAY[
        'content_commitment', 'embed_id', 'hashed_chat_id', 'hashed_message_id', 'output_version',
        'parent_embed_id', 's3_file_keys', 'target_chat_id'] THEN
        RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
    END IF;
    SELECT * INTO embed_row FROM public.embeds WHERE embed_id = embed_in LIMIT 1 FOR UPDATE;
    IF NOT FOUND OR embed_row.hashed_user_id IS DISTINCT FROM actor
       OR public.openmates_embed_logical_version(embed_row.version_number, '409')
          <> (binding ->> 'output_version')::integer
       OR entry -> 'content_commitment' IS DISTINCT FROM binding -> 'content_commitment'
       OR jsonb_typeof(entry -> 'target_chat_id') IS DISTINCT FROM 'string'
       OR (entry ->> 'target_chat_id') = ''
       OR to_jsonb(public.openmates_embed_sha256(entry ->> 'target_chat_id')) IS DISTINCT FROM entry -> 'hashed_chat_id'
       OR coalesce(to_jsonb(embed_row.hashed_chat_id), 'null'::jsonb) IS DISTINCT FROM entry -> 'hashed_chat_id'
       OR coalesce(to_jsonb(embed_row.hashed_message_id), 'null'::jsonb) IS DISTINCT FROM entry -> 'hashed_message_id'
       OR coalesce(to_jsonb(embed_row.parent_embed_id), 'null'::jsonb) IS DISTINCT FROM entry -> 'parent_embed_id'
       OR coalesce(entry ->> 'hashed_message_id', '') !~ '^[0-9a-f]{64}$'
       OR embed_row.encrypted_content IS NULL OR embed_row.encrypted_content = ''
       OR embed_row.encrypted_type IS NULL OR embed_row.encrypted_type = ''
       OR embed_row.hashed_team_id IS DISTINCT FROM claim.hashed_team_id THEN
        RAISE EXCEPTION 'authored_asset_binding_mismatch' USING ERRCODE = 'OM409';
    END IF;
    SELECT * INTO chat_row FROM public.chats WHERE id = (entry ->> 'target_chat_id')::uuid LIMIT 1 FOR SHARE;
    chat_found := FOUND;
    IF (CASE WHEN chat_found THEN chat_row.hashed_team_id END) IS DISTINCT FROM claim.hashed_team_id THEN
        RAISE EXCEPTION 'authored_asset_binding_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF NOT chat_found THEN
        RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO scope FROM public.openmates_embed_legacy_chat_write(chat_row, actor);
    -- null is legacy/no metadata; [] explicitly clears the current version's refs.
    IF jsonb_typeof(entry -> 's3_file_keys') = 'null' THEN
        RETURN;
    END IF;
    IF jsonb_typeof(entry -> 's3_file_keys') <> 'array' OR jsonb_array_length(entry -> 's3_file_keys') > 64 THEN
        RAISE EXCEPTION 'authored_asset_ledger_invalid' USING ERRCODE = 'OM409';
    END IF;
    FOR ref IN SELECT value FROM jsonb_array_elements(entry -> 's3_file_keys') LOOP
        IF jsonb_typeof(ref) <> 'object'
           OR (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(ref) AS k)
              IS DISTINCT FROM ARRAY['bucket', 'key'] THEN
            RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
        END IF;
        IF ref -> 'bucket' IS DISTINCT FROM '"chatfiles"'::jsonb
           OR jsonb_typeof(ref -> 'key') IS DISTINCT FROM 'string'
           OR (ref ->> 'key') ~ '^[\s ﻿  -     　]*$'
           OR char_length(ref ->> 'key') > 4096 OR (ref ->> 'key') = ANY (seen) THEN
            RAISE EXCEPTION 'authored_asset_ledger_invalid' USING ERRCODE = 'OM409';
        END IF;
        seen := seen || (ref ->> 'key');
    END LOOP;
    UPDATE public.embeds SET s3_file_keys = (entry -> 's3_file_keys')::json WHERE id = embed_row.id;
END;
$promote$;

-- Whether every payload field equals the stored head (the exactReplay and bundle replay
-- checks). The json columns compare semantically; the others as typed columns. A
-- version_number matches when its logical value is the current version.
CREATE FUNCTION public.openmates_embed_payload_matches(
    head public.embeds, stored jsonb, current_version integer
) RETURNS boolean
LANGUAGE plpgsql STABLE
SET search_path = pg_catalog, public, pg_temp
AS $matches$
DECLARE
    field text;
    wanted jsonb;
    typed jsonb := to_jsonb(public.openmates_embed_row_values(stored));
    existing jsonb := to_jsonb(head);
BEGIN
    FOR field, wanted IN SELECT key, value FROM jsonb_each(stored) LOOP
        IF field = 'version_number' THEN
            IF public.openmates_embed_logical_version((wanted #>> '{}')::integer, '400') <> current_version THEN
                RETURN false;
            END IF;
        ELSIF field IN ('embed_ids', 'shared_with_users', 's3_file_keys') THEN
            IF NOT public.openmates_embed_json_same(
                CASE field WHEN 'embed_ids' THEN head.embed_ids
                    WHEN 'shared_with_users' THEN head.shared_with_users
                    ELSE head.s3_file_keys END, wanted) THEN
                RETURN false;
            END IF;
        ELSIF (existing -> field) IS DISTINCT FROM (typed -> field) THEN
            RETURN false;
        END IF;
    END LOOP;
    RETURN true;
END;
$matches$;

-- writeLegacyEmbed. NULL optional inputs mean "not supplied". Returns {status, embed_id}.
CREATE FUNCTION public.openmates_write_legacy_embed(
    embed_in text, actor_in text, payload_in jsonb, bundle_in jsonb, enrichment_in jsonb,
    precondition_in jsonb, binding_in jsonb, refresh_in jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $write$
DECLARE
    uuid5 constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
    stored jsonb := payload_in;
    embed_hash text := public.openmates_embed_sha256(embed_in);
    embed_row public.embeds%ROWTYPE;
    chat_row public.chats%ROWTYPE;
    root_row public.chats%ROWTYPE;
    output_row public.chat_recovery_outputs%ROWTYPE;
    preflight public.chat_turn_preflights%ROWTYPE;
    team_row public.teams%ROWTYPE;
    history public.embed_diffs%ROWTYPE;
    scope record;
    member_role text;
    bundle_chat text := bundle_in ->> 'chat_id';
    bundle_team text := bundle_in ->> 'hashed_team_id';
    bundle_state text;
    chat_found boolean;
    embed_found boolean;
    link_count integer;
    links_match boolean;
    refresh_linked boolean := false;
    team_hash text;
    cur integer;
    incoming integer;
    has_cipher boolean;
    has_type boolean;
    mismatch boolean := false;
    current_cipher text;
    changes boolean;
    child_head boolean;
    key_owner text;
    application_parent boolean;
    full_snapshot boolean;
    ack_matching boolean;
    ack_digest_bad boolean;
    ack_bad boolean;
    candidate_count integer;
    candidate public.chat_recovery_outputs%ROWTYPE;
    additions jsonb;
    field text;
    wanted jsonb;
    existing jsonb;
    typed jsonb;
    updated jsonb;
    wrappers public.embed_keys[];
    wrapper public.embed_keys;
    has_master boolean;
    has_chat boolean;
BEGIN
    -- All canonical writes share the account fence with message deletion.
    PERFORM pg_advisory_xact_lock(hashtextextended('account-recovery:' || actor_in, 0));
    PERFORM 1 FROM public.chat_recovery_account_fences WHERE id = actor_in LIMIT 1 FOR SHARE;
    IF FOUND THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    PERFORM public.openmates_embed_assert_not_deleted(actor_in, payload_in);
    IF binding_in IS NOT NULL THEN
        PERFORM 1 FROM public.chat_recovery_legacy_batch_claims
        WHERE task_identity = binding_in ->> 'task_identity' LIMIT 1 FOR SHARE;
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('embed:' || embed_in, 0));

    IF bundle_in IS NOT NULL THEN
        SELECT * INTO chat_row FROM public.chats WHERE id = bundle_chat::uuid LIMIT 1 FOR UPDATE;
        IF FOUND THEN
            IF chat_row.storage_state = 'deleting' OR chat_row.hashed_team_id IS DISTINCT FROM bundle_team
               OR (bundle_team IS NULL AND chat_row.hashed_user_id IS DISTINCT FROM actor_in) THEN
                RAISE EXCEPTION 'bundle_chat_scope_mismatch' USING ERRCODE = 'OM403';
            END IF;
            IF bundle_team IS NULL THEN
                SELECT * INTO scope FROM public.openmates_embed_legacy_chat_write(chat_row, actor_in);
            ELSE
                BEGIN
                    SELECT * INTO scope FROM public.openmates_embed_legacy_chat_write(chat_row, actor_in);
                EXCEPTION WHEN SQLSTATE 'OM400' OR SQLSTATE 'OM403' OR SQLSTATE 'OM404' OR SQLSTATE 'OM409' THEN
                    RAISE EXCEPTION 'bundle_team_write_denied' USING ERRCODE = 'OM403';
                END;
            END IF;
        ELSIF bundle_team IS NOT NULL OR bundle_in -> 'preflight_id' IS NOT NULL
              AND jsonb_typeof(bundle_in -> 'preflight_id') <> 'null'
              OR NOT (bundle_in -> 'allow_new_personal_chat')::boolean THEN
            RAISE EXCEPTION 'bundle_chat_scope_mismatch' USING ERRCODE = 'OM403';
        END IF;
        IF jsonb_typeof(bundle_in -> 'recovery_record_id') IS NOT NULL
           AND jsonb_typeof(bundle_in -> 'recovery_record_id') <> 'null' THEN
            IF jsonb_typeof(bundle_in -> 'recovery_record_id') <> 'string'
               OR (bundle_in ->> 'recovery_record_id') = ''
               OR octet_length(bundle_in ->> 'recovery_record_id') > 128 THEN
                RAISE EXCEPTION 'invalid_recovery_record' USING ERRCODE = 'OM400';
            END IF;
            SELECT * INTO output_row FROM public.chat_recovery_outputs
            WHERE id = (bundle_in ->> 'recovery_record_id')::uuid AND hashed_user_id = actor_in
              AND subject_id = embed_in AND target_chat_id = bundle_chat::uuid AND output_kind = 'embed'
              AND output_version = 1 AND state = 'PENDING' AND deleted_at IS NULL LIMIT 1 FOR SHARE;
            IF NOT FOUND OR payload_in ->> 'parent_embed_id' IS NOT NULL
               OR public.openmates_embed_logical_version((payload_in ->> 'version_number')::integer, '400') <> 1
               OR output_row.root_hashed_team_id IS DISTINCT FROM bundle_team THEN
                RAISE EXCEPTION 'recovery_bundle_scope_mismatch' USING ERRCODE = 'OM403';
            END IF;
            SELECT * INTO root_row FROM public.chats WHERE id = output_row.root_chat_id LIMIT 1 FOR SHARE;
            IF NOT FOUND OR root_row.hashed_team_id IS DISTINCT FROM output_row.root_hashed_team_id THEN
                RAISE EXCEPTION 'recovery_bundle_scope_mismatch' USING ERRCODE = 'OM403';
            END IF;
            SELECT * INTO scope FROM public.openmates_embed_legacy_chat_write(root_row, actor_in);
        END IF;
        IF jsonb_typeof(bundle_in -> 'preflight_id') IS NOT NULL
           AND jsonb_typeof(bundle_in -> 'preflight_id') <> 'null' THEN
            SELECT * INTO preflight FROM public.chat_turn_preflights
            WHERE id = (bundle_in ->> 'preflight_id')::uuid LIMIT 1 FOR SHARE;
            IF NOT FOUND OR preflight.hashed_user_id IS DISTINCT FROM actor_in
               OR preflight.chat_id::text IS DISTINCT FROM bundle_chat
               OR preflight.user_message_id IS DISTINCT FROM (bundle_in ->> 'message_id')
               OR preflight.deletion_invalidated_at IS NOT NULL
               OR preflight.state NOT IN ('PREPARED', 'ENQUEUED', 'RUNNING', 'TERMINAL') THEN
                RAISE EXCEPTION 'bundle_preflight_mismatch' USING ERRCODE = 'OM403';
            END IF;
            bundle_state := preflight.state;
        END IF;
    END IF;

    SELECT count(*), bool_and(coalesce(link_kind, 'file') = (refresh_in ->> 'link_kind'))
    INTO link_count, links_match FROM public.project_items
    WHERE target_id_hash = embed_hash AND item_type IN ('embed', 'upload');
    refresh_linked := refresh_in IS NOT NULL AND link_count > 0 AND coalesce(links_match, false);
    IF link_count > 0 AND NOT refresh_linked THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    IF embed_in ~ uuid5 THEN
        -- Scope this row from the verified current chat, never from a client Team claim.
        team_hash := public.openmates_embed_registered_child_write(embed_in, actor_in, payload_in,
            CASE WHEN enrichment_in IS NOT NULL THEN (enrichment_in ->> 'expected_version')::integer
                 ELSE public.openmates_embed_logical_version((payload_in ->> 'version_number')::integer, '400') END);
        IF enrichment_in IS NULL THEN
            stored := stored || jsonb_build_object('hashed_team_id', team_hash);
        END IF;
    END IF;

    SELECT * INTO embed_row FROM public.embeds WHERE embed_id = embed_in LIMIT 1 FOR UPDATE;
    embed_found := FOUND;
    IF embed_found THEN
        cur := public.openmates_embed_logical_version(embed_row.version_number, '409');
    END IF;
    IF refresh_linked THEN
        IF NOT embed_found OR bundle_in IS NOT NULL OR enrichment_in IS NOT NULL
           OR embed_row.skill_id IS DISTINCT FROM (refresh_in ->> 'link_kind')
           OR payload_in -> 'version_number' IS DISTINCT FROM refresh_in -> 'version_number'
           OR (refresh_in ->> 'version_number')::integer <> cur + 1
           OR (payload_in ->> 'encrypted_type' IS NOT NULL
               AND payload_in ->> 'encrypted_type' IS DISTINCT FROM embed_row.encrypted_type)
           OR (payload_in ->> 'hashed_chat_id' IS NOT NULL
               AND payload_in ->> 'hashed_chat_id' IS DISTINCT FROM embed_row.hashed_chat_id)
           OR payload_in ->> 'parent_embed_id' IS DISTINCT FROM embed_row.parent_embed_id THEN
            RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
        END IF;
    END IF;

    IF NOT embed_found THEN
        IF enrichment_in IS NOT NULL THEN
            RAISE EXCEPTION 'canonical_metadata_head_missing' USING ERRCODE = 'OM409';
        END IF;
        IF payload_in ->> 'hashed_user_id' IS DISTINCT FROM actor_in THEN
            RAISE EXCEPTION 'embed_access_denied' USING ERRCODE = 'OM403';
        END IF;
        IF precondition_in IS NOT NULL AND jsonb_typeof(precondition_in -> 'version') <> 'null' THEN
            RAISE EXCEPTION 'canonical_precondition_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF bundle_in IS NOT NULL AND bundle_state = 'TERMINAL' THEN
            RAISE EXCEPTION 'bundle_preflight_finished' USING ERRCODE = 'OM409';
        END IF;
        PERFORM public.openmates_embed_insert_head(stored || jsonb_build_object(
            'version_number', public.openmates_embed_logical_version((stored ->> 'version_number')::integer, '400'),
            'hashed_embed_id', embed_hash));
        IF bundle_in IS NOT NULL THEN
            PERFORM public.openmates_embed_persist_wrappers(embed_in, actor_in, bundle_in -> 'key_wrappers', false);
        END IF;
        PERFORM public.openmates_embed_promote_assets(binding_in, embed_in, actor_in);
        RETURN jsonb_build_object('status', 'created', 'embed_id', embed_in);
    END IF;

    IF embed_row.hashed_user_id IS DISTINCT FROM actor_in THEN
        RAISE EXCEPTION 'embed_access_denied' USING ERRCODE = 'OM403';
    END IF;
    PERFORM public.openmates_embed_assert_not_deleted(actor_in, to_jsonb(embed_row));
    IF precondition_in IS NOT NULL THEN
        current_cipher := CASE WHEN embed_row.encrypted_content IS NULL AND embed_row.status = 'processing'
            AND cur = 1 THEN '' ELSE embed_row.encrypted_content END;
        mismatch := precondition_in -> 'version' IS DISTINCT FROM to_jsonb(cur)
            OR current_cipher IS NULL
            OR (precondition_in ->> 'ciphertext_sha256') IS DISTINCT FROM public.openmates_embed_sha256(current_cipher);
        IF mismatch THEN
            -- Only a byte-for-byte replay may survive a stale observation.
            IF enrichment_in IS NOT NULL OR NOT public.openmates_embed_payload_matches(embed_row, stored, cur) THEN
                RAISE EXCEPTION 'canonical_precondition_mismatch' USING ERRCODE = 'OM409';
            END IF;
        END IF;
    END IF;

    IF enrichment_in IS NOT NULL THEN
        IF cur <> (enrichment_in ->> 'expected_version')::integer THEN
            RAISE EXCEPTION 'canonical_metadata_version_conflict' USING ERRCODE = 'OM409';
        END IF;
        IF embed_row.encrypted_content IS NULL
           OR public.openmates_embed_sha256(embed_row.encrypted_content)
              <> (enrichment_in ->> 'expected_ciphertext_sha256') THEN
            RAISE EXCEPTION 'canonical_metadata_ciphertext_conflict' USING ERRCODE = 'OM409';
        END IF;
        IF embed_row.hashed_chat_id IS NOT NULL THEN
            SELECT * INTO chat_row FROM public.chats
            WHERE public.openmates_embed_sha256(id::text) = embed_row.hashed_chat_id LIMIT 1 FOR SHARE;
            IF NOT FOUND OR chat_row.storage_state = 'deleting'
               OR chat_row.hashed_team_id IS DISTINCT FROM embed_row.hashed_team_id THEN
                RAISE EXCEPTION 'canonical_metadata_scope_denied' USING ERRCODE = 'OM403';
            END IF;
            IF chat_row.hashed_team_id IS NOT NULL AND chat_row.hashed_team_id <> '' THEN
                SELECT * INTO team_row FROM public.teams
                WHERE hashed_team_id = chat_row.hashed_team_id AND status = 'active' LIMIT 1 FOR SHARE;
                chat_found := FOUND;
                SELECT m.role INTO member_role FROM public.team_memberships AS m
                WHERE m.hashed_team_id = chat_row.hashed_team_id AND m.hashed_user_id = actor_in
                  AND m.status = 'active' LIMIT 1 FOR SHARE;
                IF NOT chat_found OR member_role IS NULL OR member_role NOT IN ('owner', 'admin', 'member') THEN
                    RAISE EXCEPTION 'canonical_metadata_scope_denied' USING ERRCODE = 'OM403';
                END IF;
            ELSIF chat_row.hashed_user_id IS DISTINCT FROM actor_in THEN
                RAISE EXCEPTION 'canonical_metadata_scope_denied' USING ERRCODE = 'OM403';
            END IF;
        ELSIF embed_row.hashed_team_id IS NOT NULL THEN
            RAISE EXCEPTION 'canonical_metadata_scope_denied' USING ERRCODE = 'OM403';
        END IF;
        additions := '{}'::jsonb;
        existing := to_jsonb(embed_row);
        typed := to_jsonb(public.openmates_embed_row_values(stored));
        FOR field, wanted IN SELECT key, value FROM jsonb_each(stored) LOOP
            IF field = 'embed_id' THEN
                CONTINUE;
            END IF;
            IF field = 'version_number'
               AND public.openmates_embed_logical_version((wanted #>> '{}')::integer, '400') = cur THEN
                CONTINUE;
            END IF;
            IF field IN ('hashed_task_id', 'file_path', 'content_hash') AND existing -> field = 'null'::jsonb THEN
                additions := additions || jsonb_build_object(field, wanted);
                CONTINUE;
            END IF;
            IF field IN ('embed_ids', 'shared_with_users', 's3_file_keys') THEN
                IF public.openmates_embed_json_same(
                    CASE field WHEN 'embed_ids' THEN embed_row.embed_ids
                        WHEN 'shared_with_users' THEN embed_row.shared_with_users
                        ELSE embed_row.s3_file_keys END, wanted) THEN
                    CONTINUE;
                END IF;
            END IF;
            IF (existing -> field) IS DISTINCT FROM (typed -> field) THEN
                RAISE EXCEPTION 'canonical_metadata_mismatch' USING ERRCODE = 'OM409';
            END IF;
        END LOOP;
        IF additions <> '{}'::jsonb THEN
            PERFORM public.openmates_embed_update_head(embed_row.id, additions);
        END IF;
        PERFORM public.openmates_embed_promote_assets(binding_in, embed_in, actor_in);
        RETURN jsonb_build_object('status', CASE WHEN additions <> '{}'::jsonb THEN 'enriched' ELSE 'idempotent' END,
            'embed_id', embed_in);
    END IF;

    -- Omitting version_number writes no revision; explicit null still means v1.
    incoming := CASE WHEN stored ? 'version_number'
        THEN public.openmates_embed_logical_version((stored ->> 'version_number')::integer, '400') ELSE cur END;
    has_cipher := stored ? 'encrypted_content';
    has_type := stored ? 'encrypted_type';
    changes := incoming <> cur
        OR (stored ? 'encrypted_content' AND (stored ->> 'encrypted_content') IS DISTINCT FROM embed_row.encrypted_content)
        OR (stored ? 'encrypted_text_preview' AND (stored ->> 'encrypted_text_preview') IS DISTINCT FROM embed_row.encrypted_text_preview)
        OR (stored ? 'encrypted_diff' AND (stored ->> 'encrypted_diff') IS DISTINCT FROM embed_row.encrypted_diff);
    IF changes THEN
        team_row := NULL;
        chat_found := false;
        IF coalesce(embed_row.hashed_team_id, '') <> ''
           AND (embed_row.app_id || '/' || embed_row.skill_id) IN ('docs/document', 'sheets/sheet', 'slides/deck', 'code/code') THEN
            SELECT * INTO team_row FROM public.teams
            WHERE hashed_team_id = embed_row.hashed_team_id AND status = 'active' LIMIT 1 FOR SHARE;
            chat_found := FOUND;
        END IF;
        PERFORM public.openmates_embed_legacy_revision_allowed(chat_found, team_row.team_key_epoch,
            team_row.rotation_pending, embed_row.encrypted_content, embed_row.app_id, embed_row.skill_id);
    END IF;

    -- A typed recovery ACK binds owner/chat/subject/version to the ciphertext that was
    -- durably verified; a later store may replay it or update metadata, not re-encrypt it.
    IF has_cipher OR has_type OR incoming <> cur THEN
        ack_matching := false;
        ack_digest_bad := false;
        ack_bad := false;
        FOR output_row IN SELECT * FROM public.chat_recovery_outputs
            WHERE subject_id = embed_in AND hashed_user_id = actor_in AND output_kind = 'embed'
              AND output_version = cur AND state = 'ACKNOWLEDGED' AND deleted_at IS NULL LOOP
            IF public.openmates_embed_sha256(output_row.target_chat_id::text) IS NOT DISTINCT FROM embed_row.hashed_chat_id THEN
                ack_matching := true;
                IF output_row.canonical_digest IS DISTINCT FROM public.openmates_embed_sha256(coalesce(embed_row.encrypted_content, '')) THEN
                    ack_digest_bad := true;
                END IF;
                IF incoming = cur AND ((has_cipher AND (jsonb_typeof(stored -> 'encrypted_content') <> 'string'
                        OR output_row.canonical_digest IS DISTINCT FROM public.openmates_embed_sha256(stored ->> 'encrypted_content')))
                    OR (has_type AND (stored ->> 'encrypted_type') IS DISTINCT FROM embed_row.encrypted_type)) THEN
                    ack_bad := true;
                END IF;
            END IF;
        END LOOP;
        IF ack_matching AND incoming <> cur THEN
            -- A finished root (or generated media child) may receive an exact next sealed revision.
            child_head := coalesce(public.openmates_embed_is_media_child(embed_in, embed_row.parent_embed_id,
                embed_row.app_id, embed_row.skill_id), false);
            key_owner := CASE WHEN child_head THEN embed_row.parent_embed_id ELSE embed_in END;
            IF ack_digest_bad OR bundle_in IS NOT NULL
               OR (NOT child_head AND embed_row.parent_embed_id IS NOT NULL)
               OR (stored ->> 'parent_embed_id') IS DISTINCT FROM embed_row.parent_embed_id
               OR (child_head AND (stored ->> 'hashed_message_id') IS DISTINCT FROM embed_row.hashed_message_id)
               OR (embed_row.root_embed_id IS NOT NULL AND embed_row.root_embed_id IS DISTINCT FROM key_owner)
               OR ((stored ->> 'root_embed_id') IS NOT NULL AND (stored ->> 'root_embed_id') IS DISTINCT FROM key_owner)
               OR (NOT child_head AND embed_in ~ uuid5)
               OR jsonb_typeof(stored -> 'version_number') IS DISTINCT FROM 'number'
               OR incoming <> cur + 1
               OR jsonb_typeof(stored -> 'encrypted_content') IS DISTINCT FROM 'string'
               OR (stored ->> 'encrypted_content') = ''
               OR (stored ->> 'hashed_chat_id') IS DISTINCT FROM embed_row.hashed_chat_id
               OR (stored ->> 'hashed_team_id') IS DISTINCT FROM embed_row.hashed_team_id
               OR (has_type AND (stored ->> 'encrypted_type') IS DISTINCT FROM embed_row.encrypted_type) THEN
                RAISE EXCEPTION 'acknowledged_embed_revision_immutable' USING ERRCODE = 'OM409';
            END IF;
            SELECT count(*) INTO candidate_count FROM (
                SELECT 1 FROM public.chat_recovery_outputs
                WHERE subject_id = embed_in AND hashed_user_id = actor_in AND output_kind = 'embed'
                  AND output_version = incoming AND state = 'PENDING' AND deleted_at IS NULL LIMIT 2 FOR SHARE) AS c;
            IF candidate_count <> 1 THEN
                RAISE EXCEPTION 'acknowledged_embed_revision_immutable' USING ERRCODE = 'OM409';
            END IF;
            SELECT * INTO candidate FROM public.chat_recovery_outputs
            WHERE subject_id = embed_in AND hashed_user_id = actor_in AND output_kind = 'embed'
              AND output_version = incoming AND state = 'PENDING' AND deleted_at IS NULL LIMIT 1;
            IF coalesce(candidate.sealed_payload_digest, '') !~ '^[0-9a-f]{64}$'
               OR public.openmates_embed_sha256(candidate.target_chat_id::text) IS DISTINCT FROM embed_row.hashed_chat_id
               OR candidate.root_hashed_team_id IS DISTINCT FROM embed_row.hashed_team_id THEN
                RAISE EXCEPTION 'acknowledged_embed_revision_immutable' USING ERRCODE = 'OM409';
            END IF;
            SELECT * INTO chat_row FROM public.chats WHERE id = candidate.target_chat_id LIMIT 1 FOR SHARE;
            chat_found := FOUND;
            IF candidate.root_chat_id = candidate.target_chat_id THEN
                root_row := chat_row;
                ack_bad := NOT chat_found;
            ELSE
                SELECT * INTO root_row FROM public.chats WHERE id = candidate.root_chat_id LIMIT 1 FOR SHARE;
                ack_bad := NOT (chat_found AND FOUND);
            END IF;
            IF ack_bad OR chat_row.storage_state = 'deleting' OR root_row.storage_state = 'deleting'
               OR chat_row.hashed_team_id IS DISTINCT FROM embed_row.hashed_team_id
               OR root_row.hashed_team_id IS DISTINCT FROM embed_row.hashed_team_id THEN
                RAISE EXCEPTION 'acknowledged_embed_revision_immutable' USING ERRCODE = 'OM409';
            END IF;
            IF embed_row.hashed_team_id IS NOT NULL AND embed_row.hashed_team_id <> '' THEN
                SELECT * INTO team_row FROM public.teams
                WHERE hashed_team_id = embed_row.hashed_team_id AND status = 'active' LIMIT 1 FOR SHARE;
                chat_found := FOUND;
                SELECT m.role INTO member_role FROM public.team_memberships AS m
                WHERE m.hashed_team_id = embed_row.hashed_team_id AND m.hashed_user_id = actor_in
                  AND m.status = 'active' LIMIT 1 FOR SHARE;
                IF NOT chat_found OR member_role IS NULL OR member_role NOT IN ('owner', 'admin', 'member') THEN
                    RAISE EXCEPTION 'acknowledged_embed_revision_immutable' USING ERRCODE = 'OM409';
                END IF;
            ELSIF chat_row.hashed_user_id IS DISTINCT FROM actor_in OR root_row.hashed_user_id IS DISTINCT FROM actor_in THEN
                RAISE EXCEPTION 'acknowledged_embed_revision_immutable' USING ERRCODE = 'OM409';
            END IF;
            SELECT * INTO history FROM public.embed_diffs
            WHERE embed_id = embed_in AND hashed_user_id = actor_in AND version_number = cur LIMIT 1 FOR SHARE;
            chat_found := FOUND;
            SELECT coalesce(bool_or(key_type = 'master' AND coalesce(encrypted_embed_key, '') <> ''), false),
                   coalesce(bool_or(key_type = 'chat' AND hashed_chat_id IS NOT DISTINCT FROM embed_row.hashed_chat_id
                       AND coalesce(encrypted_embed_key, '') <> ''), false)
            INTO has_master, has_chat FROM (
                SELECT key_type, hashed_chat_id, encrypted_embed_key FROM public.embed_keys
                WHERE hashed_embed_id = public.openmates_embed_sha256(key_owner) AND hashed_user_id = actor_in
                FOR SHARE) AS w;
            full_snapshot := chat_found AND coalesce(history.encrypted_snapshot, '') <> '';
            -- A root generated-application parent is a manifest of child files; no history row exists.
            application_parent := NOT child_head AND embed_row.parent_embed_id IS NULL
                AND embed_row.app_id = 'code' AND embed_row.skill_id = 'application';
            IF (NOT application_parent AND NOT chat_found)
               OR (NOT application_parent AND (CASE WHEN child_head
                    THEN NOT full_snapshot OR (cur = 1 AND history.encrypted_patch IS NOT NULL)
                    WHEN cur = 1 THEN NOT full_snapshot OR history.encrypted_patch IS NOT NULL
                    ELSE coalesce(history.encrypted_patch, '') = '' END))
               OR NOT has_master OR NOT has_chat THEN
                RAISE EXCEPTION 'acknowledged_embed_revision_immutable' USING ERRCODE = 'OM409';
            END IF;
        END IF;
        IF ack_bad THEN
            RAISE EXCEPTION 'acknowledged_embed_revision_immutable' USING ERRCODE = 'OM409';
        END IF;
    END IF;

    IF bundle_in IS NOT NULL THEN
        IF cur <> 1 THEN
            RAISE EXCEPTION 'bundle_head_advanced' USING ERRCODE = 'OM409';
        END IF;
        IF NOT public.openmates_embed_payload_matches(embed_row, stored - 'embed_id', cur) THEN
            RAISE EXCEPTION 'bundle_head_mismatch' USING ERRCODE = 'OM409';
        END IF;
        PERFORM public.openmates_embed_persist_wrappers(embed_in, actor_in, bundle_in -> 'key_wrappers', mismatch);
        PERFORM public.openmates_embed_promote_assets(binding_in, embed_in, actor_in);
        RETURN jsonb_build_object('status', 'idempotent', 'embed_id', embed_in);
    END IF;
    IF embed_row.app_id = 'diagrams' AND embed_row.skill_id = 'html'
       AND (embed_row.status IS DISTINCT FROM 'processing' OR cur <> 1
            OR public.openmates_embed_logical_version((payload_in ->> 'version_number')::integer, '400') <> 1) THEN
        RAISE EXCEPTION 'chat_diagram_revision_required' USING ERRCODE = 'OM409';
    END IF;
    IF incoming < cur THEN
        RAISE EXCEPTION 'legacy_embed_revision_conflict' USING ERRCODE = 'OM409';
    END IF;
    IF embed_row.workspace_origin = 'web_apps'
       OR (embed_row.hashed_team_id IS NOT NULL AND embed_row.hashed_team_id IS DISTINCT FROM (stored ->> 'hashed_team_id'))
       OR (payload_in ->> 'app_id' IS NOT NULL AND embed_row.app_id IS NOT NULL
           AND embed_row.app_id <> (payload_in ->> 'app_id'))
       OR (payload_in ->> 'skill_id' IS NOT NULL AND embed_row.skill_id IS NOT NULL
           AND embed_row.skill_id <> (payload_in ->> 'skill_id'))
       OR (embed_row.workspace_origin = 'chat' AND payload_in ->> 'app_id' IS NULL)
       OR (embed_row.root_embed_id IS NOT NULL AND payload_in ->> 'root_embed_id' IS NOT NULL
           AND embed_row.root_embed_id <> (payload_in ->> 'root_embed_id')) THEN
        RAISE EXCEPTION 'embed_catalog_context_mismatch' USING ERRCODE = 'OM403';
    END IF;
    updated := (stored - 'embed_id') || jsonb_build_object('hashed_user_id', actor_in, 'hashed_embed_id', embed_hash);
    IF coalesce(public.openmates_embed_is_media_child(embed_in, embed_row.parent_embed_id,
            embed_row.app_id, embed_row.skill_id), false)
       AND (embed_row.app_id || ':' || embed_row.skill_id) IN ('images:generated_image', 'videos:generated_video')
       AND updated ? 's3_file_keys' THEN
        -- Every version of generated media keeps its files: a write only ever grows the list.
        updated := jsonb_set(updated, '{s3_file_keys}',
            public.openmates_embed_union_file_keys(embed_row.s3_file_keys, updated -> 's3_file_keys'));
    END IF;
    IF mismatch THEN
        PERFORM public.openmates_embed_promote_assets(binding_in, embed_in, actor_in);
        RETURN jsonb_build_object('status', 'idempotent', 'embed_id', embed_in);
    END IF;
    PERFORM public.openmates_embed_update_head(embed_row.id, updated);
    PERFORM public.openmates_embed_promote_assets(binding_in, embed_in, actor_in);
    RETURN jsonb_build_object('status', 'updated', 'embed_id', embed_in);
END;
$write$;

DO $grants$
DECLARE
    routine regprocedure;
BEGIN
    FOR routine IN
        SELECT p.oid::regprocedure FROM pg_proc AS p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('openmates_embed_logical_version', 'openmates_embed_json_same',
                            'openmates_embed_union_file_keys', 'openmates_embed_row_values',
                            'openmates_embed_check_columns', 'openmates_embed_insert_head',
                            'openmates_embed_update_head', 'openmates_embed_assert_not_deleted',
                            'openmates_embed_registered_child_write', 'openmates_embed_persist_wrappers',
                            'openmates_embed_promote_assets', 'openmates_embed_payload_matches',
                            'openmates_write_legacy_embed')
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', routine);
    END LOOP;
    GRANT EXECUTE ON FUNCTION public.openmates_write_legacy_embed(
        text, text, jsonb, jsonb, jsonb, jsonb, jsonb, jsonb) TO om_data_embed_version;
END;
$grants$;
