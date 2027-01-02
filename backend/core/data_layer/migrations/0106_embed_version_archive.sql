SET LOCAL search_path TO pg_catalog;

-- Embed version archive transitions of the former embed-version-transaction extension
-- (archive-prepare, archive-retire, archive-copy, archive-activate, archive-prune). The Rust
-- route validates the request shape; this definer function holds the row locks and the
-- state machine, with the extension's fences (source checksum, writer lease, rollout
-- receipts, recent-version window, recovery gate). Errors use OM4xx SQLSTATEs whose
-- message is the extension's error code. Add-only and re-runnable.

CREATE OR REPLACE FUNCTION public.openmates_embed_archive_canonical(
    patch_in text, snapshot_in text, version_in integer
) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $canonical$
    -- Keys sorted, compact separators: the same bytes as the extension's stableJson.
    SELECT '{"encrypted_patch":' || coalesce(to_json(patch_in)::text, 'null')
        || ',"encrypted_snapshot":' || coalesce(to_json(snapshot_in)::text, 'null')
        || ',"version_number":' || version_in::text || '}';
$canonical$;

CREATE OR REPLACE FUNCTION public.openmates_embed_archive_source_checksum(
    patch_in text, snapshot_in text, version_in integer
) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $checksum$
    SELECT public.openmates_embed_sha256(public.openmates_embed_archive_canonical(patch_in, snapshot_in, version_in));
$checksum$;

CREATE OR REPLACE FUNCTION public.openmates_embed_archive_transition(op text, input jsonb)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $archive$
DECLARE
    v_now bigint := floor(extract(epoch FROM clock_timestamp()))::bigint;
    v_embed public.embeds%ROWTYPE;
    v_row public.embed_diffs%ROWTYPE;
    v_chat public.chats%ROWTYPE;
    v_rollout public.embed_version_archive_rollout%ROWTYPE;
    v_checksum text := input ->> 'source_checksum';
    v_key text := input ->> 'archive_object_key';
    v_regions jsonb := input -> 'archive_regions';
    v_recorded jsonb;
    v_merged jsonb;
    v_expansion boolean;
    v_lease bigint;
    v_encoded text;
    v_owner_kind text;
    v_owner_hash text;
    v_superseded text;
    v_pending boolean;
    v_source_copy_until bigint;
BEGIN
    -- Lock order matches the extension: embed identity, embed head, then the version row.
    PERFORM pg_advisory_xact_lock(hashtextextended('embed:' || (input ->> 'embed_id'), 0));
    IF op IN ('archive-retire', 'archive-copy') THEN
        SELECT * INTO v_row FROM public.embed_diffs
        WHERE id::text = input ->> 'row_id' AND embed_id = input ->> 'embed_id'
          AND version_number = (input ->> 'version_number')::integer FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'version_not_found' USING ERRCODE = 'OM404'; END IF;
    ELSE
        SELECT * INTO v_embed FROM public.embeds WHERE embed_id = input ->> 'embed_id' FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'embed_not_found' USING ERRCODE = 'OM404'; END IF;
        SELECT * INTO v_row FROM public.embed_diffs
        WHERE id::text = input ->> 'row_id' AND embed_id = input ->> 'embed_id'
          AND version_number = (input ->> 'version_number')::integer FOR UPDATE;
        IF NOT FOUND THEN RAISE EXCEPTION 'version_not_found' USING ERRCODE = 'OM404'; END IF;
        IF v_row.hashed_user_id IS DISTINCT FROM v_embed.hashed_user_id THEN
            RAISE EXCEPTION 'history_owner_mismatch' USING ERRCODE = 'OM409';
        END IF;
        IF v_embed.version_number IS NULL OR v_embed.version_number - v_row.version_number < 32 THEN
            RAISE EXCEPTION 'recent_version_protected' USING ERRCODE = 'OM409';
        END IF;
    END IF;

    IF op = 'archive-prepare' THEN
        SELECT * INTO v_chat FROM public.chats
        WHERE public.openmates_embed_sha256(id::text) = v_embed.hashed_chat_id FOR UPDATE;
        IF NOT FOUND OR v_chat.storage_state = 'deleting' THEN
            RAISE EXCEPTION 'archive_chat_deleting' USING ERRCODE = 'OM409';
        END IF;
        v_expansion := v_row.archive_state = 'pruned'
            AND v_row.archive_object_key IS NOT DISTINCT FROM v_key
            AND v_row.archive_checksum IS NOT DISTINCT FROM v_checksum;
        IF NOT v_expansion AND (v_row.archive_state = 'pruned'
            OR public.openmates_embed_archive_source_checksum(
                v_row.encrypted_patch::text, v_row.encrypted_snapshot::text, v_row.version_number) IS DISTINCT FROM v_checksum) THEN
            RAISE EXCEPTION 'archive_prepare_source_changed' USING ERRCODE = 'OM409';
        END IF;
        IF v_row.archive_pending_object_key IS NOT NULL AND (
            v_row.archive_pending_object_key IS DISTINCT FROM v_key
            OR v_row.archive_pending_checksum IS DISTINCT FROM v_checksum) THEN
            RAISE EXCEPTION 'archive_pending_cleanup_required' USING ERRCODE = 'OM409';
        END IF;
        v_lease := v_now + 300;
        UPDATE public.embed_diffs SET
            archive_pending_object_key = v_key, archive_pending_checksum = v_checksum,
            archive_copy_lease_until = v_lease,
            archive_state = CASE WHEN v_expansion THEN archive_state ELSE 'preparing' END,
            archive_reader_activated_at = CASE WHEN v_expansion THEN archive_reader_activated_at ELSE NULL END,
            archive_source_copy_until = CASE WHEN v_expansion THEN archive_source_copy_until ELSE NULL END
        WHERE id = v_row.id;
        RETURN jsonb_build_object('status', 'preparing', 'archive_object_key', v_key,
            'source_checksum', v_checksum, 'lease_until', v_lease);

    ELSIF op = 'archive-retire' THEN
        IF v_row.archive_pending_object_key IS DISTINCT FROM v_key THEN
            RAISE EXCEPTION 'archive_pending_identity_changed' USING ERRCODE = 'OM409';
        END IF;
        IF v_row.archive_copy_lease_until IS NULL OR v_now < v_row.archive_copy_lease_until + 90 THEN
            RAISE EXCEPTION 'archive_writer_may_still_upload' USING ERRCODE = 'OM409';
        END IF;
        UPDATE public.embed_diffs SET
            archive_pending_object_key = NULL, archive_pending_checksum = NULL,
            archive_copy_lease_until = NULL,
            archive_state = CASE WHEN archive_state = 'preparing' THEN 'stale' ELSE archive_state END
        WHERE id = v_row.id;
        RETURN jsonb_build_object('status', 'retired', 'archive_object_key', v_key);

    ELSIF op = 'archive-copy' THEN
        SELECT * INTO v_embed FROM public.embeds WHERE embed_id = input ->> 'embed_id' FOR UPDATE;
        IF NOT FOUND OR v_embed.hashed_user_id IS DISTINCT FROM v_row.hashed_user_id THEN
            RAISE EXCEPTION 'history_owner_mismatch' USING ERRCODE = 'OM409';
        END IF;
        SELECT * INTO v_chat FROM public.chats
        WHERE public.openmates_embed_sha256(id::text) = v_embed.hashed_chat_id FOR UPDATE;
        IF NOT FOUND OR v_chat.storage_state = 'deleting' THEN
            RAISE EXCEPTION 'archive_chat_deleting' USING ERRCODE = 'OM409';
        END IF;
        IF coalesce(v_chat.hashed_team_id, '') <> '' THEN
            v_owner_kind := 'team'; v_owner_hash := v_chat.hashed_team_id;
        ELSE
            v_owner_kind := 'personal'; v_owner_hash := v_chat.hashed_user_id;
        END IF;
        IF coalesce(v_owner_hash, '') = '' THEN
            RAISE EXCEPTION 'archive_owner_missing' USING ERRCODE = 'OM409';
        END IF;
        IF v_row.archive_pending_object_key IS DISTINCT FROM v_key
            OR v_row.archive_pending_checksum IS DISTINCT FROM v_checksum
            OR v_row.archive_copy_lease_until IS NULL OR v_row.archive_copy_lease_until < v_now THEN
            RAISE EXCEPTION 'archive_copy_intent_missing_or_expired' USING ERRCODE = 'OM409';
        END IF;
        v_recorded := CASE WHEN jsonb_typeof(to_jsonb(v_row.archive_regions)) = 'array'
            THEN to_jsonb(v_row.archive_regions) ELSE '[]'::jsonb END;
        v_merged := (SELECT coalesce(jsonb_agg(DISTINCT region), '[]'::jsonb)
            FROM jsonb_array_elements(v_recorded || v_regions) AS region);
        IF v_row.archive_state = 'pruned' THEN
            IF v_row.archive_checksum IS DISTINCT FROM v_checksum OR v_row.archive_object_key IS DISTINCT FROM v_key THEN
                RAISE EXCEPTION 'pruned_archive_immutable' USING ERRCODE = 'OM409';
            END IF;
            UPDATE public.embed_diffs SET
                archive_regions = CASE WHEN v_regions <@ v_recorded THEN archive_regions ELSE v_merged::json END,
                archive_pending_object_key = NULL, archive_pending_checksum = NULL, archive_copy_lease_until = NULL
            WHERE id = v_row.id;
            RETURN jsonb_build_object('status', 'pruned', 'version_number', v_row.version_number,
                'idempotent', true, 'superseded_object_key', v_row.archive_superseded_object_key);
        END IF;
        v_encoded := public.openmates_embed_archive_canonical(
            v_row.encrypted_patch::text, v_row.encrypted_snapshot::text, v_row.version_number);
        IF public.openmates_embed_sha256(v_encoded) <> v_checksum THEN
            RETURN jsonb_build_object('status', 'stale', 'version_number', v_row.version_number);
        END IF;
        IF v_row.archive_state IN ('copied', 'reader_active') AND v_row.archive_checksum IS NOT DISTINCT FROM v_checksum
            AND v_row.archive_object_key IS NOT DISTINCT FROM v_key THEN
            UPDATE public.embed_diffs SET
                archive_regions = CASE WHEN v_regions <@ v_recorded THEN archive_regions ELSE v_merged::json END,
                archive_pending_object_key = NULL, archive_pending_checksum = NULL, archive_copy_lease_until = NULL,
                archive_size_bytes = octet_length(convert_to(v_encoded, 'UTF8')),
                archive_hashed_chat_id = v_embed.hashed_chat_id,
                archive_owner_kind = v_owner_kind, archive_owner_hash = v_owner_hash
            WHERE id = v_row.id;
            RETURN jsonb_build_object('status', v_row.archive_state, 'version_number', v_row.version_number,
                'idempotent', true, 'superseded_object_key', v_row.archive_superseded_object_key);
        END IF;
        IF v_row.archive_superseded_object_key IS NOT NULL AND v_row.archive_superseded_object_key <> v_key THEN
            RAISE EXCEPTION 'superseded_archive_cleanup_required' USING ERRCODE = 'OM409';
        END IF;
        v_superseded := CASE WHEN v_row.archive_object_key IS NOT NULL AND v_row.archive_object_key <> v_key
            THEN v_row.archive_object_key ELSE NULL END;
        UPDATE public.embed_diffs SET
            archive_state = 'copied', archive_object_key = v_key, archive_checksum = v_checksum,
            archive_regions = v_regions::json,
            archive_size_bytes = octet_length(convert_to(v_encoded, 'UTF8')),
            archive_hashed_chat_id = v_embed.hashed_chat_id,
            archive_owner_kind = v_owner_kind, archive_owner_hash = v_owner_hash,
            archive_superseded_object_key = v_superseded,
            archive_pending_object_key = NULL, archive_pending_checksum = NULL, archive_copy_lease_until = NULL,
            archive_copied_at = v_now, archive_reader_activated_at = NULL, archive_source_copy_until = NULL
        WHERE id = v_row.id;
        RETURN jsonb_build_object('status', 'copied', 'version_number', v_row.version_number,
            'idempotent', false, 'superseded_object_key', v_superseded);

    ELSIF op IN ('archive-activate', 'archive-prune') THEN
        SELECT * INTO v_rollout FROM public.embed_version_archive_rollout
        WHERE id = 'agentic-storage-v2' FOR SHARE;
        IF op = 'archive-activate' THEN
            IF NOT FOUND OR NOT coalesce(v_rollout.read_enabled, false)
                OR NOT coalesce(v_rollout.compatibility_verified, false)
                OR coalesce(v_rollout.reader_receipt, '') = '' OR v_rollout.failure_code IS NOT NULL THEN
                RAISE EXCEPTION 'version_archive_read_rollout_not_verified' USING ERRCODE = 'OM409';
            END IF;
            IF v_row.archive_state IN ('reader_active', 'pruned') THEN
                RETURN jsonb_build_object('status', v_row.archive_state,
                    'version_number', v_row.version_number, 'idempotent', true);
            END IF;
            IF v_row.archive_state IS DISTINCT FROM 'copied' THEN
                RAISE EXCEPTION 'version_archive_not_copied' USING ERRCODE = 'OM409';
            END IF;
        ELSE
            IF NOT FOUND OR NOT coalesce(v_rollout.read_enabled, false)
                OR NOT coalesce(v_rollout.pruning_enabled, false)
                OR NOT coalesce(v_rollout.compatibility_verified, false)
                OR coalesce(v_rollout.reader_receipt, '') = ''
                OR coalesce(v_rollout.validation_receipt, '') = '' OR v_rollout.failure_code IS NOT NULL THEN
                RAISE EXCEPTION 'version_archive_prune_rollout_not_verified' USING ERRCODE = 'OM409';
            END IF;
            IF v_row.archive_state = 'pruned' THEN
                IF v_row.archive_checksum IS DISTINCT FROM v_checksum
                    OR coalesce(v_row.encrypted_snapshot::text, '') <> ''
                    OR coalesce(v_row.encrypted_patch::text, '') <> '' THEN
                    RAISE EXCEPTION 'pruned_archive_mismatch' USING ERRCODE = 'OM409';
                END IF;
                RETURN jsonb_build_object('status', 'pruned', 'version_number', v_row.version_number,
                    'duplicate', true, 'pruned_count', 0);
            END IF;
            IF v_row.archive_state IS DISTINCT FROM 'reader_active'
                OR coalesce(v_row.archive_reader_activated_at, 0) = 0
                OR coalesce(v_row.archive_source_copy_until, 0) = 0
                OR v_row.archive_source_copy_until > v_now THEN
                RAISE EXCEPTION 'version_archive_rollback_buffer_active' USING ERRCODE = 'OM409';
            END IF;
        END IF;
        -- copiedArchiveReady: the copied locator must still match the source and be region-verified.
        IF v_row.archive_checksum IS DISTINCT FROM v_checksum
            OR public.openmates_embed_archive_source_checksum(
                v_row.encrypted_patch::text, v_row.encrypted_snapshot::text, v_row.version_number) <> v_checksum
            OR coalesce(v_row.archive_object_key, '') = '' OR v_row.archive_superseded_object_key IS NOT NULL
            OR jsonb_typeof(to_jsonb(v_row.archive_regions)) IS DISTINCT FROM 'array'
            OR jsonb_array_length(to_jsonb(v_row.archive_regions)) = 0 THEN
            RAISE EXCEPTION 'archive_source_changed_or_unverified' USING ERRCODE = 'OM409';
        END IF;
        IF op = 'archive-activate' THEN
            v_source_copy_until := v_now + CASE WHEN coalesce(v_rollout.initial_cohort, false) THEN 86400 ELSE 0 END;
            UPDATE public.embed_diffs SET archive_state = 'reader_active',
                archive_reader_activated_at = v_now, archive_source_copy_until = v_source_copy_until
            WHERE id = v_row.id;
            RETURN jsonb_build_object('status', 'reader_active', 'version_number', v_row.version_number,
                'source_copy_until', v_source_copy_until, 'idempotent', false);
        END IF;
        -- A pending recovery that still needs the canonical payload blocks pruning.
        SELECT (
            EXISTS (SELECT 1 FROM public.chat_recovery_outputs
                WHERE state IN ('PREPARING', 'PENDING') AND deleted_at IS NULL
                  AND (subject_id = v_embed.embed_id
                    OR public.openmates_embed_sha256(target_chat_id::text) = v_embed.hashed_chat_id
                    OR public.openmates_embed_sha256(root_chat_id::text) = v_embed.hashed_chat_id))
            OR EXISTS (SELECT 1 FROM public.chat_completion_recovery_jobs
                WHERE state IN ('AVAILABLE', 'LEASED') AND invalidated_at IS NULL
                  AND public.openmates_embed_sha256(chat_id::text) = v_embed.hashed_chat_id)
            OR EXISTS (SELECT 1 FROM public.chat_turn_preflights
                WHERE state = 'RUNNING' AND deletion_invalidated_at IS NULL
                  AND public.openmates_embed_sha256(chat_id::text) = v_embed.hashed_chat_id)
        ) INTO v_pending;
        IF v_pending THEN
            RAISE EXCEPTION 'canonical_recovery_acknowledgement_required' USING ERRCODE = 'OM409';
        END IF;
        UPDATE public.embed_diffs SET encrypted_snapshot = NULL, encrypted_patch = NULL,
            archive_state = 'pruned', archive_pruned_at = v_now
        WHERE id = v_row.id;
        RETURN jsonb_build_object('status', 'pruned', 'version_number', v_row.version_number,
            'duplicate', false, 'pruned_count', 1);
    END IF;
    RAISE EXCEPTION 'invalid_request' USING ERRCODE = 'OM400';
END;
$archive$;

REVOKE ALL ON FUNCTION public.openmates_embed_archive_transition(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_embed_archive_transition(text, jsonb)
    TO om_data_embed_version;
