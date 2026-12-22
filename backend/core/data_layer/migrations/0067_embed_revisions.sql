SET LOCAL search_path TO pg_catalog;

-- Embed revision operations of the embed-version-transaction extension
-- (commitEmbedRevision, commitChatDiagramRevision, publishEmbedSnapshot,
-- writeLegacyEmbedKey, writeLegacyEmbedDiff). The Rust route validates the request
-- shape exactly like operations.js and passes normalized values; every lock, owner or
-- team permission, version CAS, history and receipt check runs here in the extension's
-- order. Ciphertext columns are copied byte for byte and never parsed (except the
-- OMRV1 epoch prefix, which the extension also reads). Failures raise SQLSTATE
-- OM400/OM403/OM404/OM409 with the extension's error code as the message.
-- The om_data_embed_version role is created by migration 0066.

CREATE FUNCTION public.openmates_embed_sha256(value text) RETURNS text
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $sha$ SELECT encode(sha256(convert_to(value, 'UTF8')), 'hex') $sha$;

CREATE FUNCTION public.openmates_embed_revision_epoch(ciphertext text) RETURNS integer
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $epoch$
DECLARE
    sep integer;
    epoch_text text;
    payload text;
BEGIN
    IF ciphertext IS NULL OR left(ciphertext, 6) <> 'OMRV1.' THEN
        RETURN NULL;
    END IF;
    sep := position('.' IN substr(ciphertext, 7));
    IF sep = 0 THEN
        RAISE EXCEPTION 'invalid_revision_ciphertext' USING ERRCODE = 'OM400';
    END IF;
    epoch_text := substr(ciphertext, 7, sep - 1);
    payload := substr(ciphertext, 7 + sep);
    IF epoch_text !~ '^[1-9][0-9]{0,9}$' THEN
        RAISE EXCEPTION 'invalid_revision_ciphertext' USING ERRCODE = 'OM400';
    END IF;
    IF epoch_text::bigint < 2 OR epoch_text::bigint > 2147483647
       OR char_length(payload) < 40 OR char_length(payload) % 4 <> 0
       OR payload !~ '^[A-Za-z0-9+/]+={0,2}$' THEN
        RAISE EXCEPTION 'invalid_revision_ciphertext' USING ERRCODE = 'OM400';
    END IF;
    RETURN epoch_text::integer;
END;
$epoch$;

-- requireRevisionCipherEpoch: returns whether the revision is epoch framed.
CREATE FUNCTION public.openmates_embed_check_epoch(
    team_found boolean, team_epoch integer, current_cipher text, next_ciphers text[], affected boolean
) RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $check$
DECLARE
    current_epoch integer;
    next_text text;
    next_epoch integer;
    any_unframed boolean := false;
    any_mismatch boolean := false;
BEGIN
    current_epoch := public.openmates_embed_revision_epoch(current_cipher);
    FOREACH next_text IN ARRAY next_ciphers LOOP
        IF next_text IS NOT NULL THEN
            next_epoch := public.openmates_embed_revision_epoch(next_text);
            IF next_epoch IS NULL THEN
                any_unframed := true;
            ELSIF team_found AND next_epoch IS DISTINCT FROM team_epoch THEN
                any_mismatch := true;
            END IF;
        END IF;
    END LOOP;
    IF NOT (affected AND team_found AND coalesce(team_epoch, 0) > 1)
       AND current_epoch IS NULL AND NOT any_unframed AND NOT any_mismatch THEN
        RETURN false;
    END IF;
    IF NOT team_found OR (current_epoch IS NOT NULL AND current_epoch > team_epoch)
       OR any_unframed OR any_mismatch THEN
        RAISE EXCEPTION 'team_key_epoch_conflict' USING ERRCODE = 'OM409';
    END IF;
    RETURN true;
END;
$check$;

-- requireLegacyRevisionAllowed
CREATE FUNCTION public.openmates_embed_legacy_revision_allowed(
    team_found boolean, team_epoch integer, rotation_pending boolean,
    content text, app text, skill text
) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $allowed$
BEGIN
    IF public.openmates_embed_revision_epoch(content) IS NOT NULL
       OR ((app || '/' || skill) IN ('docs/document', 'sheets/sheet', 'slides/deck', 'code/code')
           AND team_found AND (coalesce(rotation_pending, false) OR coalesce(team_epoch, 0) > 1)) THEN
        RAISE EXCEPTION 'team_key_epoch_conflict' USING ERRCODE = 'OM409';
    END IF;
END;
$allowed$;

CREATE FUNCTION public.openmates_embed_is_media_child(
    embed_id text, parent text, app text, skill text
) RETURNS boolean
LANGUAGE sql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $media$
    SELECT embed_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
       AND parent IS NOT NULL
       AND (app || ':' || skill) IN ('images:generated_image', 'videos:generated_video')
$media$;

-- isDirectEnvelope
CREATE FUNCTION public.openmates_embed_direct_envelope(envelope jsonb) RETURNS boolean
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $envelope$
DECLARE
    has_v2 boolean;
    v1 jsonb;
    v1_text text;
BEGIN
    IF envelope IS NULL OR jsonb_typeof(envelope) <> 'object' THEN
        RETURN false;
    END IF;
    IF EXISTS (
        SELECT 1 FROM jsonb_object_keys(envelope) AS k
        WHERE k NOT IN ('key_id', 'encrypted_chat_key', 'pq_key_id', 'encrypted_chat_key_v2', 'pq_confirmed')
    ) THEN
        RETURN false;
    END IF;
    has_v2 := envelope ? 'encrypted_chat_key_v2';
    IF jsonb_typeof(envelope -> 'key_id') IS DISTINCT FROM 'string'
       OR (envelope ->> 'key_id') !~ '^[A-Za-z0-9_.:-]{1,128}$'
       OR has_v2 <> (envelope ? 'pq_key_id')
       OR ((envelope ? 'pq_confirmed')
           AND (NOT has_v2 OR jsonb_typeof(envelope -> 'pq_confirmed') <> 'boolean')) THEN
        RETURN false;
    END IF;
    v1 := envelope -> 'encrypted_chat_key';
    IF v1 IS NULL OR jsonb_typeof(v1) = 'null' THEN
        IF NOT has_v2 THEN
            RETURN false;
        END IF;
    ELSE
        v1_text := envelope ->> 'encrypted_chat_key';
        IF jsonb_typeof(v1) <> 'string' OR v1_text !~ '^OMDM1\.[A-Za-z0-9._-]+$'
           OR char_length(v1_text) < 22 OR char_length(v1_text) > 16384 THEN
            RETURN false;
        END IF;
    END IF;
    IF NOT has_v2 THEN
        RETURN true;
    END IF;
    RETURN jsonb_typeof(envelope -> 'pq_key_id') = 'string'
       AND (envelope ->> 'pq_key_id') ~ '^[0-9a-f]{64}$'
       AND jsonb_typeof(envelope -> 'encrypted_chat_key_v2') = 'string'
       AND char_length(envelope ->> 'encrypted_chat_key_v2') <= 4096
       AND (envelope ->> 'encrypted_chat_key_v2') ~ '^OMDM2\.[A-Za-z0-9_-]{16,}$';
END;
$envelope$;

-- directJson: one level of JSON text is parsed; a parse failure is a 404.
CREATE FUNCTION public.openmates_embed_direct_json(value jsonb) RETURNS jsonb
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog, public, pg_temp
AS $direct_json$
BEGIN
    IF value IS NULL THEN
        RETURN 'null'::jsonb;
    END IF;
    IF jsonb_typeof(value) = 'string' THEN
        RETURN (value #>> '{}')::jsonb;
    END IF;
    RETURN value;
EXCEPTION WHEN invalid_text_representation THEN
    RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
END;
$direct_json$;

-- requireLegacyChatWrite (with requireDirectParticipant). The caller holds the chat row
-- FOR SHARE. Returns the locked Team row facts when the chat belongs to a Team.
CREATE FUNCTION public.openmates_embed_legacy_chat_write(
    chat public.chats, actor text,
    OUT team_found boolean, OUT team_epoch integer, OUT rotation_pending boolean
) RETURNS record
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $chat_write$
DECLARE
    marked boolean;
    direct boolean := false;
    participants jsonb;
    envelopes jsonb;
    entry text;
    team_row public.teams%ROWTYPE;
    member_role text;
BEGIN
    team_found := false;
    IF chat.storage_state = 'deleting' THEN
        RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
    END IF;
    marked := (chat.chat_visibility IS NOT NULL AND chat.chat_visibility <> 'team')
        OR chat.participant_user_hashes IS NOT NULL OR chat.participant_key_envelopes IS NOT NULL;
    IF marked THEN
        direct := true;
        participants := public.openmates_embed_direct_json(to_jsonb(chat.participant_user_hashes));
        envelopes := public.openmates_embed_direct_json(to_jsonb(chat.participant_key_envelopes));
        IF chat.chat_visibility IS DISTINCT FROM 'direct' OR coalesce(chat.hashed_team_id, '') = ''
           OR coalesce(chat.encrypted_chat_key, '') <> ''
           OR jsonb_typeof(participants) <> 'array' OR jsonb_array_length(participants) <> 2
           OR EXISTS (
               SELECT 1 FROM jsonb_array_elements(participants) AS p
               WHERE jsonb_typeof(p) <> 'string' OR (p #>> '{}') !~ '^[0-9a-f]{64}$')
           OR (SELECT count(DISTINCT p #>> '{}') FROM jsonb_array_elements(participants) AS p) <> 2
           OR jsonb_typeof(envelopes) <> 'object'
           OR (SELECT count(*) FROM jsonb_object_keys(envelopes)) <> 2
           OR EXISTS (
               SELECT 1 FROM jsonb_array_elements_text(participants) AS p WHERE NOT (envelopes ? p))
           OR NOT (participants @> to_jsonb(actor)) THEN
            RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
        END IF;
        FOR entry IN SELECT p FROM jsonb_array_elements_text(participants) AS p LOOP
            IF NOT public.openmates_embed_direct_envelope(envelopes -> entry) THEN
                RAISE EXCEPTION 'chat_not_found' USING ERRCODE = 'OM404';
            END IF;
        END LOOP;
    END IF;
    IF coalesce(chat.hashed_team_id, '') = '' THEN
        IF chat.hashed_user_id IS DISTINCT FROM actor THEN
            RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
        END IF;
        RETURN;
    END IF;
    SELECT * INTO team_row FROM public.teams
    WHERE hashed_team_id = chat.hashed_team_id AND status = 'active' LIMIT 1 FOR SHARE;
    team_found := FOUND;
    SELECT m.role INTO member_role FROM public.team_memberships AS m
    WHERE m.hashed_team_id = chat.hashed_team_id AND m.hashed_user_id = actor AND m.status = 'active'
    LIMIT 1 FOR SHARE;
    IF NOT team_found OR member_role IS NULL
       OR NOT (member_role = ANY (CASE WHEN direct
            THEN ARRAY['owner', 'admin', 'member', 'viewer'] ELSE ARRAY['owner', 'admin', 'member'] END)) THEN
        RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
    END IF;
    team_epoch := team_row.team_key_epoch;
    rotation_pending := coalesce(team_row.rotation_pending, false);
END;
$chat_write$;

-- authorize(): Project lock, Team or owner scope and the Project item link.
CREATE FUNCTION public.openmates_embed_authorize(
    project_id_in text, team_in text, actor text, embed_in text, create_item_id text, has_create boolean,
    OUT project_pk uuid, OUT project_hash text, OUT team_hash text,
    OUT team_found boolean, OUT team_epoch integer, OUT rotation_pending boolean
) RETURNS record
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $authorize$
DECLARE
    project_row public.projects%ROWTYPE;
    team_row public.teams%ROWTYPE;
    member_role text;
    item_id text;
    item_found boolean;
BEGIN
    project_hash := public.openmates_embed_sha256(project_id_in);
    IF coalesce(team_in, '') <> '' THEN
        team_hash := public.openmates_embed_sha256(team_in);
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('project:' || project_hash, 0));
    SELECT * INTO project_row FROM public.projects WHERE project_id = project_id_in LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'project_access_denied' USING ERRCODE = 'OM403';
    END IF;
    project_pk := project_row.id;
    team_found := false;
    IF team_hash IS NOT NULL THEN
        IF project_row.hashed_team_id IS DISTINCT FROM team_hash OR project_row.hashed_user_id IS NOT NULL THEN
            RAISE EXCEPTION 'project_access_denied' USING ERRCODE = 'OM403';
        END IF;
        SELECT * INTO team_row FROM public.teams
        WHERE hashed_team_id = team_hash AND status = 'active' LIMIT 1 FOR SHARE;
        team_found := FOUND;
        SELECT m.role INTO member_role FROM public.team_memberships AS m
        WHERE m.hashed_team_id = team_hash AND m.hashed_user_id = actor AND m.status = 'active'
        LIMIT 1 FOR SHARE;
        IF NOT team_found OR member_role IS NULL OR member_role NOT IN ('owner', 'admin', 'member') THEN
            RAISE EXCEPTION 'project_access_denied' USING ERRCODE = 'OM403';
        END IF;
        team_epoch := team_row.team_key_epoch;
        rotation_pending := coalesce(team_row.rotation_pending, false);
    ELSIF project_row.hashed_user_id IS DISTINCT FROM actor OR project_row.hashed_team_id IS NOT NULL THEN
        RAISE EXCEPTION 'project_access_denied' USING ERRCODE = 'OM403';
    END IF;
    SELECT i.project_item_id INTO item_id FROM public.project_items AS i
    WHERE i.hashed_project_id = project_hash AND i.target_id_hash = public.openmates_embed_sha256(embed_in)
      AND i.item_type IN ('embed', 'upload')
      AND (CASE WHEN team_hash IS NOT NULL THEN i.hashed_team_id = team_hash ELSE i.hashed_user_id = actor END)
    LIMIT 1;
    item_found := FOUND;
    IF NOT item_found AND NOT has_create THEN
        RAISE EXCEPTION 'project_item_access_denied' USING ERRCODE = 'OM403';
    END IF;
    IF item_found AND has_create AND item_id IS DISTINCT FROM create_item_id THEN
        RAISE EXCEPTION 'project_item_identity_mismatch' USING ERRCODE = 'OM409';
    END IF;
END;
$authorize$;

-- Insert one history row unless an identical one exists (historiesMatch).
CREATE FUNCTION public.openmates_embed_put_history(
    embed_in text, owner_hash text, row_in jsonb, mismatch_code text
) RETURNS void
LANGUAGE plpgsql
SET search_path = pg_catalog, public, pg_temp
AS $history$
DECLARE
    existing public.embed_diffs%ROWTYPE;
BEGIN
    SELECT * INTO existing FROM public.embed_diffs
    WHERE embed_id = embed_in AND version_number = (row_in ->> 'version_number')::integer LIMIT 1;
    IF FOUND THEN
        IF existing.encrypted_snapshot IS DISTINCT FROM (row_in ->> 'encrypted_snapshot')
           OR existing.encrypted_patch IS DISTINCT FROM (row_in ->> 'encrypted_patch')
           OR existing.created_at IS DISTINCT FROM (row_in ->> 'created_at')::integer THEN
            RAISE EXCEPTION '%', mismatch_code USING ERRCODE = 'OM409';
        END IF;
    ELSE
        INSERT INTO public.embed_diffs (
            id, embed_id, hashed_user_id, version_number, encrypted_snapshot, encrypted_patch,
            created_at, has_snapshot, has_patch)
        VALUES (
            gen_random_uuid(), embed_in, owner_hash, (row_in ->> 'version_number')::integer,
            row_in ->> 'encrypted_snapshot', row_in ->> 'encrypted_patch',
            (row_in ->> 'created_at')::integer,
            (row_in ->> 'encrypted_snapshot') IS NOT NULL, (row_in ->> 'encrypted_patch') IS NOT NULL);
    END IF;
END;
$history$;

-- commitEmbedRevision. `body` is the validated request; `canonical` its stable JSON text
-- (the Rust route builds it exactly like payloadDigest) whose SHA-256 is the payload digest.
CREATE FUNCTION public.openmates_commit_embed_revision(body jsonb, canonical text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $commit$
DECLARE
    digest text := public.openmates_embed_sha256(canonical);
    v_embed text := body ->> 'embed_id';
    v_op text := body ->> 'operation_id';
    v_actor text := body ->> 'actor_user_hash';
    v_chat_hash text := public.openmates_embed_sha256(body ->> 'chat_id');
    v_identity text := encode(sha256(convert_to(v_embed, 'UTF8') || '\x00'::bytea || convert_to(v_op, 'UTF8')), 'hex');
    v_expected integer := (body ->> 'expected_revision')::integer;
    v_head jsonb := body -> 'head';
    v_create jsonb := body -> 'create';
    v_media jsonb := body -> 'sandbox_media';
    scope record;
    receipt public.embed_version_commits%ROWTYPE;
    embed_row public.embeds%ROWTYPE;
    embed_found boolean;
    embed_pk uuid;
    embed_owner text;
    current_revision integer;
    new_revision integer;
    next_history jsonb;
    initial jsonb;
    framed boolean;
    row_in jsonb;
    created_at_in integer;
    embed_hash text;
    wrapper jsonb;
    history_count bigint;
BEGIN
    SELECT * INTO scope FROM public.openmates_embed_authorize(
        body ->> 'project_id', body ->> 'team_id', v_actor, v_embed,
        v_create ->> 'project_item_id', v_create IS NOT NULL AND jsonb_typeof(v_create) = 'object');
    PERFORM pg_advisory_xact_lock(hashtextextended('embed:' || v_embed, 0));
    SELECT * INTO receipt FROM public.embed_version_commits WHERE commit_identity = v_identity LIMIT 1;
    IF FOUND THEN
        IF receipt.payload_digest IS DISTINCT FROM digest THEN
            RAISE EXCEPTION 'operation_payload_mismatch' USING ERRCODE = 'OM409';
        END IF;
        RETURN jsonb_build_object('status', 'committed', 'operation_id', v_op, 'embed_id', v_embed,
            'current_revision', receipt.committed_revision, 'idempotent', true);
    END IF;
    IF scope.team_found AND scope.rotation_pending THEN
        RAISE EXCEPTION 'team_key_rotation_pending' USING ERRCODE = 'OM409';
    END IF;
    SELECT * INTO embed_row FROM public.embeds WHERE embed_id = v_embed LIMIT 1 FOR UPDATE;
    embed_found := FOUND;
    IF NOT embed_found AND (v_create IS NULL OR jsonb_typeof(v_create) <> 'object') THEN
        RAISE EXCEPTION 'embed_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF embed_found AND scope.team_hash IS NULL AND embed_row.hashed_user_id IS DISTINCT FROM v_actor THEN
        RAISE EXCEPTION 'embed_access_denied' USING ERRCODE = 'OM403';
    END IF;
    IF embed_found THEN
        current_revision := coalesce(embed_row.version_number, 1);
    ELSE
        current_revision := 0;
    END IF;
    IF current_revision < 0 THEN
        RAISE EXCEPTION 'invalid_current_revision' USING ERRCODE = 'OM409';
    END IF;
    IF current_revision <> v_expected THEN
        RETURN jsonb_build_object('status', 'conflict', 'operation_id', v_op, 'embed_id', v_embed,
            'current_revision', current_revision);
    END IF;
    new_revision := current_revision + 1;
    SELECT h INTO next_history FROM jsonb_array_elements(body -> 'history_rows') AS h
    WHERE (h ->> 'version_number')::integer = new_revision LIMIT 1;
    framed := public.openmates_embed_check_epoch(
        scope.team_found, scope.team_epoch, embed_row.encrypted_content,
        ARRAY[v_head ->> 'encrypted_content', v_head ->> 'encrypted_text_preview', v_head ->> 'encrypted_diff',
              next_history ->> 'encrypted_snapshot', next_history ->> 'encrypted_patch'], true);
    IF NOT embed_found THEN
        SELECT h INTO initial FROM jsonb_array_elements(body -> 'history_rows') AS h
        WHERE (h ->> 'version_number')::integer = 1 LIMIT 1;
        IF initial IS NULL OR v_create IS NULL OR jsonb_typeof(v_create) <> 'object' THEN
            RAISE EXCEPTION 'invalid_create' USING ERRCODE = 'OM400';
        END IF;
        created_at_in := (initial ->> 'created_at')::integer;
        embed_hash := public.openmates_embed_sha256(v_embed);
        INSERT INTO public.embeds (
            id, embed_id, hashed_embed_id, hashed_chat_id, encrypted_type, status, hashed_user_id,
            is_private, is_shared, encrypted_content, encrypted_text_preview, encrypted_diff,
            version_number, encryption_mode, created_at, updated_at)
        VALUES (
            gen_random_uuid(), v_embed, embed_hash, v_chat_hash, v_create ->> 'encrypted_type',
            coalesce(v_head ->> 'status', 'finished'), v_actor, true, false,
            v_head ->> 'encrypted_content', v_head ->> 'encrypted_text_preview', v_head ->> 'encrypted_diff',
            1, 'client', created_at_in, coalesce((v_head ->> 'updated_at')::integer, created_at_in));
        INSERT INTO public.project_items (
            id, project_item_id, hashed_project_id, hashed_folder_id, hashed_user_id, hashed_team_id,
            attached_by_user_hash, item_type, target_id_hash, target_id_encrypted, encrypted_display_name,
            encrypted_note, encrypted_metadata, deleted_target_state, created_at, updated_at, position)
        VALUES (
            gen_random_uuid(), v_create ->> 'project_item_id', scope.project_hash, NULL,
            CASE WHEN scope.team_hash IS NULL THEN v_actor END, scope.team_hash,
            v_actor, 'embed', embed_hash, v_create ->> 'target_id_encrypted',
            v_create ->> 'encrypted_display_name', NULL, v_create ->> 'encrypted_metadata', NULL,
            created_at_in, created_at_in, 0);
        UPDATE public.projects SET item_count = coalesce(item_count, 0) + 1 WHERE id = scope.project_pk;
        FOR wrapper IN SELECT w FROM jsonb_array_elements(v_create -> 'key_wrappers') AS w LOOP
            INSERT INTO public.embed_keys (
                id, hashed_embed_id, key_type, hashed_chat_id, hashed_project_id, hashed_plan_id,
                hashed_team_id, team_key_epoch, encrypted_embed_key, hashed_user_id, created_at)
            VALUES (
                gen_random_uuid(), embed_hash, wrapper ->> 'key_type',
                CASE WHEN wrapper ->> 'key_type' = 'chat' THEN v_chat_hash END,
                CASE WHEN wrapper ->> 'key_type' = 'project' THEN scope.project_hash END,
                NULL, NULL, NULL, wrapper ->> 'encrypted_embed_key', v_actor,
                (wrapper ->> 'created_at')::integer);
        END LOOP;
        IF v_media IS NOT NULL AND jsonb_typeof(v_media) = 'object' THEN
            INSERT INTO public.upload_files (
                id, embed_id, user_id, content_hash, original_filename, content_type, file_size_bytes,
                s3_base_url, created_at, files_metadata)
            VALUES (
                gen_random_uuid(), v_embed, v_media ->> 'user_id', v_media ->> 'ciphertext_sha256',
                'project-video.mp4', 'video/mp4', (v_media ->> 'size_bytes')::integer,
                v_media ->> 'base_url', created_at_in,
                jsonb_build_object('original', jsonb_build_object(
                    's3_key', v_media ->> 'object_key', 'active_region', v_media ->> 'region',
                    'mime_type', 'video/mp4', 'encryption', 'aes-gcm-nonce-prefixed-v1',
                    'size_bytes', (v_media ->> 'size_bytes')::integer)));
        END IF;
        embed_pk := NULL;
        embed_owner := v_actor;
    ELSIF v_create IS NOT NULL AND jsonb_typeof(v_create) = 'object' THEN
        RETURN jsonb_build_object('status', 'conflict', 'operation_id', v_op, 'embed_id', v_embed,
            'current_revision', current_revision);
    ELSE
        embed_pk := embed_row.id;
        embed_owner := embed_row.hashed_user_id;
    END IF;
    FOR row_in IN SELECT h FROM jsonb_array_elements(body -> 'history_rows') AS h LOOP
        PERFORM public.openmates_embed_put_history(v_embed, embed_owner, row_in, 'immutable_history_mismatch');
    END LOOP;
    SELECT count(*) INTO history_count FROM public.embed_diffs
    WHERE embed_id = v_embed AND version_number <= new_revision;
    IF history_count <> new_revision THEN
        RAISE EXCEPTION 'incomplete_history' USING ERRCODE = 'OM409';
    END IF;
    IF embed_pk IS NOT NULL THEN
        UPDATE public.embeds SET
            encrypted_content = v_head ->> 'encrypted_content',
            encrypted_text_preview = CASE WHEN v_head ? 'encrypted_text_preview' OR framed
                THEN v_head ->> 'encrypted_text_preview' ELSE encrypted_text_preview END,
            encrypted_diff = CASE WHEN v_head ? 'encrypted_diff' OR framed
                THEN v_head ->> 'encrypted_diff' ELSE encrypted_diff END,
            status = CASE WHEN v_head ? 'status' THEN v_head ->> 'status' ELSE status END,
            updated_at = CASE WHEN v_head ? 'updated_at' THEN (v_head ->> 'updated_at')::integer ELSE updated_at END,
            version_number = new_revision
        WHERE id = embed_pk;
    END IF;
    INSERT INTO public.embed_version_commits (
        id, operation_id, commit_identity, embed_id, hashed_project_id, hashed_team_id, actor_user_hash,
        hashed_chat_id, proposal_digest, payload_digest, expected_revision, committed_revision, created_at)
    VALUES (
        gen_random_uuid(), v_op, v_identity, v_embed, scope.project_hash, scope.team_hash, v_actor,
        v_chat_hash, body ->> 'proposal_digest', digest, v_expected, new_revision,
        floor(extract(epoch FROM clock_timestamp()))::integer);
    RETURN jsonb_build_object('status', 'committed', 'operation_id', v_op, 'embed_id', v_embed,
        'current_revision', new_revision, 'idempotent', false);
END;
$commit$;

-- commitChatDiagramRevision.
CREATE FUNCTION public.openmates_commit_chat_diagram_revision(body jsonb, canonical text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $diagram$
DECLARE
    digest text := public.openmates_embed_sha256(canonical);
    v_embed text := body ->> 'embed_id';
    v_chat text := body ->> 'chat_id';
    v_op text := body ->> 'operation_id';
    v_actor text := body ->> 'actor_user_hash';
    v_team_hash text;
    v_identity text := encode(sha256(convert_to(v_embed, 'UTF8') || '\x00'::bytea || convert_to(v_op, 'UTF8')), 'hex');
    v_expected integer := (body ->> 'expected_revision')::integer;
    v_hash text := body ->> 'expected_content_hash';
    v_head jsonb := body -> 'head';
    chat_row public.chats%ROWTYPE;
    team_found boolean;
    member_role text;
    embed_row public.embeds%ROWTYPE;
    receipt public.chat_diagram_revision_commits%ROWTYPE;
    current_revision integer;
    row_in jsonb;
    history_count bigint;
BEGIN
    IF body ->> 'team_id' IS NOT NULL THEN
        v_team_hash := public.openmates_embed_sha256(body ->> 'team_id');
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('embed:' || v_embed, 0));
    SELECT * INTO chat_row FROM public.chats WHERE id::text = v_chat LIMIT 1 FOR SHARE;
    IF NOT FOUND OR chat_row.storage_state = 'deleting'
       OR chat_row.hashed_team_id IS DISTINCT FROM v_team_hash THEN
        RAISE EXCEPTION 'chat_access_denied' USING ERRCODE = 'OM403';
    END IF;
    IF v_team_hash IS NOT NULL THEN
        PERFORM 1 FROM public.teams WHERE hashed_team_id = v_team_hash AND status = 'active' LIMIT 1 FOR SHARE;
        team_found := FOUND;
        SELECT m.role INTO member_role FROM public.team_memberships AS m
        WHERE m.hashed_team_id = v_team_hash AND m.hashed_user_id = v_actor AND m.status = 'active'
        LIMIT 1 FOR SHARE;
        IF NOT team_found OR member_role IS NULL OR member_role NOT IN ('owner', 'admin', 'member') THEN
            RAISE EXCEPTION 'chat_access_denied' USING ERRCODE = 'OM403';
        END IF;
    ELSIF chat_row.hashed_user_id IS DISTINCT FROM v_actor THEN
        RAISE EXCEPTION 'chat_access_denied' USING ERRCODE = 'OM403';
    END IF;
    IF EXISTS (SELECT 1 FROM public.project_items
               WHERE target_id_hash = public.openmates_embed_sha256(v_embed)
                 AND item_type IN ('embed', 'upload')) THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO embed_row FROM public.embeds WHERE embed_id = v_embed LIMIT 1 FOR UPDATE;
    IF NOT FOUND OR embed_row.hashed_chat_id IS DISTINCT FROM public.openmates_embed_sha256(v_chat)
       OR embed_row.hashed_team_id IS DISTINCT FROM v_team_hash
       OR (v_team_hash IS NULL AND embed_row.hashed_user_id IS DISTINCT FROM v_actor)
       OR (coalesce(embed_row.app_id, '') || '/' || coalesce(embed_row.skill_id, ''))
            NOT IN ('diagrams/html', 'slides/deck', 'sheets/sheet')
       OR (embed_row.workspace_origin IS NOT NULL AND embed_row.workspace_origin <> 'chat')
       OR (embed_row.root_embed_id IS NOT NULL AND embed_row.root_embed_id <> v_embed)
       OR embed_row.encryption_mode IS DISTINCT FROM 'client' THEN
        RAISE EXCEPTION 'diagram_access_denied' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO receipt FROM public.chat_diagram_revision_commits WHERE commit_identity = v_identity LIMIT 1;
    IF FOUND THEN
        IF receipt.payload_digest IS DISTINCT FROM digest THEN
            RAISE EXCEPTION 'operation_payload_mismatch' USING ERRCODE = 'OM409';
        END IF;
        RETURN jsonb_build_object('status', 'committed', 'operation_id', v_op, 'embed_id', v_embed,
            'current_revision', receipt.committed_revision,
            'current_content_hash', receipt.content_hash, 'idempotent', true);
    END IF;
    current_revision := coalesce(embed_row.version_number, 1);
    IF current_revision < 1 THEN
        RAISE EXCEPTION 'invalid_current_revision' USING ERRCODE = 'OM409';
    END IF;
    IF current_revision <> v_expected OR embed_row.content_hash IS DISTINCT FROM v_hash THEN
        RETURN jsonb_build_object('status', 'conflict', 'operation_id', v_op, 'embed_id', v_embed,
            'current_revision', current_revision, 'current_content_hash', embed_row.content_hash);
    END IF;
    FOR row_in IN SELECT h FROM jsonb_array_elements(body -> 'history_rows') AS h LOOP
        PERFORM public.openmates_embed_put_history(v_embed, embed_row.hashed_user_id, row_in,
            'immutable_history_mismatch');
    END LOOP;
    SELECT count(*) INTO history_count FROM public.embed_diffs
    WHERE embed_id = v_embed AND version_number <= v_expected + 1;
    IF history_count <> v_expected + 1 THEN
        RAISE EXCEPTION 'incomplete_history' USING ERRCODE = 'OM409';
    END IF;
    UPDATE public.embeds SET
        encrypted_content = v_head ->> 'encrypted_content',
        content_hash = v_head ->> 'content_hash',
        status = v_head ->> 'status',
        updated_at = (v_head ->> 'updated_at')::integer,
        encrypted_text_preview = CASE WHEN v_head ? 'encrypted_text_preview'
            THEN v_head ->> 'encrypted_text_preview' ELSE encrypted_text_preview END,
        version_number = v_expected + 1
    WHERE id = embed_row.id;
    INSERT INTO public.chat_diagram_revision_commits (
        id, operation_id, commit_identity, embed_id, hashed_chat_id, hashed_team_id, actor_user_hash,
        payload_digest, expected_revision, committed_revision, content_hash, created_at)
    VALUES (
        gen_random_uuid(), v_op, v_identity, v_embed, public.openmates_embed_sha256(v_chat), v_team_hash,
        v_actor, digest, v_expected, v_expected + 1, v_head ->> 'content_hash',
        floor(extract(epoch FROM clock_timestamp()))::integer);
    RETURN jsonb_build_object('status', 'committed', 'operation_id', v_op, 'embed_id', v_embed,
        'current_revision', v_expected + 1, 'current_content_hash', v_head ->> 'content_hash',
        'idempotent', false);
END;
$diagram$;

-- publishEmbedSnapshot.
CREATE FUNCTION public.openmates_publish_embed_snapshot(
    embed_in text, version_in integer, expected_in integer, cipher_in text, op_in text,
    actor_in text, project_in text, team_in text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $snapshot$
DECLARE
    v_digest text := public.openmates_embed_sha256(cipher_in);
    embed_row public.embeds%ROWTYPE;
    diff_row public.embed_diffs%ROWTYPE;
BEGIN
    IF project_in IS NOT NULL THEN
        PERFORM public.openmates_embed_authorize(project_in, team_in, actor_in, embed_in, NULL, false);
    ELSIF EXISTS (SELECT 1 FROM public.project_items
                  WHERE target_id_hash = public.openmates_embed_sha256(embed_in)
                    AND item_type IN ('embed', 'upload')) THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('embed:' || embed_in, 0));
    SELECT * INTO embed_row FROM public.embeds WHERE embed_id = embed_in LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'embed_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF project_in IS NULL AND embed_row.hashed_user_id IS DISTINCT FROM actor_in THEN
        RAISE EXCEPTION 'embed_access_denied' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO diff_row FROM public.embed_diffs
    WHERE embed_id = embed_in AND version_number = version_in LIMIT 1 FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'version_not_found' USING ERRCODE = 'OM404';
    END IF;
    IF diff_row.hashed_user_id IS DISTINCT FROM embed_row.hashed_user_id THEN
        RAISE EXCEPTION 'history_owner_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF diff_row.snapshot_operation_id IS NOT NULL OR diff_row.encrypted_snapshot IS NOT NULL THEN
        IF diff_row.snapshot_operation_id IS NOT DISTINCT FROM op_in AND diff_row.snapshot_digest IS NOT DISTINCT FROM v_digest THEN
            RETURN jsonb_build_object('status', 'committed', 'embed_id', embed_in,
                'version_number', version_in, 'idempotent', true);
        END IF;
        RAISE EXCEPTION 'immutable_snapshot_mismatch' USING ERRCODE = 'OM409';
    END IF;
    IF diff_row.archive_state = 'pruned' THEN
        RAISE EXCEPTION 'snapshot_target_pruned' USING ERRCODE = 'OM409';
    END IF;
    IF embed_row.version_number IS DISTINCT FROM expected_in THEN
        RETURN jsonb_build_object('status', 'conflict', 'embed_id', embed_in,
            'current_revision', embed_row.version_number);
    END IF;
    UPDATE public.embed_diffs SET
        encrypted_snapshot = cipher_in, has_snapshot = true,
        snapshot_operation_id = op_in, snapshot_digest = v_digest,
        archive_state = CASE WHEN archive_state IN ('copied', 'reader_active', 'preparing')
            THEN 'stale' ELSE archive_state END,
        archive_reader_activated_at = CASE WHEN archive_state IN ('copied', 'reader_active', 'preparing')
            THEN NULL ELSE archive_reader_activated_at END,
        archive_source_copy_until = CASE WHEN archive_state IN ('copied', 'reader_active', 'preparing')
            THEN NULL ELSE archive_source_copy_until END
    WHERE id = diff_row.id;
    RETURN jsonb_build_object('status', 'committed', 'embed_id', embed_in,
        'version_number', version_in, 'idempotent', false);
END;
$snapshot$;

-- writeLegacyEmbedKey.
CREATE FUNCTION public.openmates_write_legacy_embed_key(
    embed_in text, actor_in text, hashed_embed_in text, key_type_in text, hashed_chat_in text,
    key_in text, created_in integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $key$
DECLARE
    embed_row public.embeds%ROWTYPE;
    chat_row public.chats%ROWTYPE;
    key_row public.embed_keys%ROWTYPE;
    rows_seen integer := 0;
    chats_seen integer := 0;
    known record;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('embed:' || embed_in, 0));
    IF (SELECT count(*) FROM public.embeds WHERE embed_id = embed_in) <> 1 THEN
        RAISE EXCEPTION 'embed_access_denied' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO embed_row FROM public.embeds WHERE embed_id = embed_in FOR UPDATE;
    IF embed_row.hashed_user_id IS DISTINCT FROM actor_in
       OR embed_row.hashed_embed_id IS DISTINCT FROM hashed_embed_in THEN
        RAISE EXCEPTION 'embed_access_denied' USING ERRCODE = 'OM403';
    END IF;
    IF EXISTS (SELECT 1 FROM public.project_items
               WHERE target_id_hash = public.openmates_embed_sha256(embed_in)
                 AND item_type IN ('embed', 'upload')) THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    IF key_type_in = 'chat' THEN
        FOR chat_row IN SELECT * FROM public.chats
            WHERE public.openmates_embed_sha256(id::text) = hashed_chat_in LIMIT 2 FOR SHARE LOOP
            chats_seen := chats_seen + 1;
            IF chats_seen = 1 THEN
                SELECT * INTO known FROM public.openmates_embed_legacy_chat_write(chat_row, actor_in);
            END IF;
        END LOOP;
        IF chats_seen <> 1 THEN
            RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
        END IF;
    END IF;
    IF key_type_in = 'master' AND embed_row.hashed_team_id IS NOT NULL THEN
        chats_seen := 0;
        FOR chat_row IN SELECT * FROM public.chats
            WHERE public.openmates_embed_sha256(id::text) = embed_row.hashed_chat_id LIMIT 2 FOR SHARE LOOP
            chats_seen := chats_seen + 1;
            IF chats_seen = 1 THEN
                IF chat_row.hashed_team_id IS DISTINCT FROM embed_row.hashed_team_id THEN
                    RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
                END IF;
                SELECT * INTO known FROM public.openmates_embed_legacy_chat_write(chat_row, actor_in);
            END IF;
        END LOOP;
        IF chats_seen <> 1 THEN
            RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
        END IF;
    END IF;
    FOR key_row IN SELECT * FROM public.embed_keys
        WHERE hashed_embed_id = hashed_embed_in AND key_type = key_type_in
          AND hashed_chat_id IS NOT DISTINCT FROM hashed_chat_in LIMIT 2 FOR UPDATE LOOP
        rows_seen := rows_seen + 1;
        IF rows_seen = 1 THEN
            IF key_row.id IS NULL OR key_row.hashed_user_id IS DISTINCT FROM actor_in
               OR key_row.hashed_project_id IS NOT NULL OR key_row.hashed_team_id IS NOT NULL
               OR key_row.hashed_plan_id IS NOT NULL THEN
                RAISE EXCEPTION 'embed_key_owner_mismatch' USING ERRCODE = 'OM403';
            END IF;
        END IF;
    END LOOP;
    IF rows_seen > 1 THEN
        RAISE EXCEPTION 'embed_key_ambiguous' USING ERRCODE = 'OM409';
    END IF;
    IF rows_seen = 1 THEN
        IF key_row.encrypted_embed_key IS DISTINCT FROM key_in THEN
            UPDATE public.embed_keys SET encrypted_embed_key = key_in WHERE id = key_row.id;
        END IF;
    ELSE
        INSERT INTO public.embed_keys (
            id, hashed_embed_id, key_type, hashed_chat_id, hashed_user_id, encrypted_embed_key, created_at)
        VALUES (gen_random_uuid(), hashed_embed_in, key_type_in, hashed_chat_in, actor_in, key_in, created_in);
    END IF;
    RETURN jsonb_build_object(
        'status', CASE WHEN rows_seen = 1 THEN 'updated' ELSE 'created' END,
        'embed', to_jsonb(embed_row));
END;
$key$;

-- writeLegacyEmbedDiff. canonical_in is the JSON text of [snapshot, patch] (as JSON.stringify).
CREATE FUNCTION public.openmates_write_legacy_embed_diff(
    embed_in text, actor_in text, version_in integer, snapshot_in text, patch_in text,
    created_in integer, created_given boolean, canonical_in text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $diff$
DECLARE
    reserved boolean := embed_in ~ '^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$';
    embed_row public.embeds%ROWTYPE;
    heads_seen integer;
    image_child boolean := false;
    chat_row public.chats%ROWTYPE;
    chats_seen integer := 0;
    chat_facts record;
    existing public.embed_diffs%ROWTYPE;
    existing_seen integer := 0;
    current_version integer;
BEGIN
    PERFORM pg_advisory_xact_lock(hashtextextended('embed:' || embed_in, 0));
    SELECT count(*) INTO heads_seen FROM (
        SELECT 1 FROM public.embeds WHERE embed_id = embed_in LIMIT 2 FOR UPDATE) AS locked;
    IF heads_seen = 1 THEN
        SELECT * INTO embed_row FROM public.embeds WHERE embed_id = embed_in;
        image_child := public.openmates_embed_is_media_child(
            embed_in, embed_row.parent_embed_id, embed_row.app_id, embed_row.skill_id);
    END IF;
    IF reserved AND NOT image_child THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    IF heads_seen <> 1 OR embed_row.hashed_user_id IS DISTINCT FROM actor_in THEN
        RAISE EXCEPTION 'embed_access_denied' USING ERRCODE = 'OM403';
    END IF;
    IF version_in > 1 AND patch_in IS NULL AND NOT image_child THEN
        RAISE EXCEPTION 'invalid_history' USING ERRCODE = 'OM400';
    END IF;
    current_version := coalesce(embed_row.version_number, 1);
    IF current_version < 1 THEN
        RAISE EXCEPTION 'invalid_canonical_embed_version' USING ERRCODE = 'OM409';
    END IF;
    IF image_child AND version_in > current_version + 1 THEN
        RAISE EXCEPTION 'invalid_version' USING ERRCODE = 'OM400';
    END IF;
    IF EXISTS (SELECT 1 FROM public.project_items
               WHERE target_id_hash = public.openmates_embed_sha256(embed_in)
                 AND item_type IN ('embed', 'upload')) THEN
        RAISE EXCEPTION 'project_context_required' USING ERRCODE = 'OM403';
    END IF;
    IF embed_row.app_id = 'diagrams' AND embed_row.skill_id = 'html' AND version_in > 1 THEN
        RAISE EXCEPTION 'diagram_atomic_commit_required' USING ERRCODE = 'OM403';
    END IF;
    FOR chat_row IN SELECT * FROM public.chats
        WHERE public.openmates_embed_sha256(id::text) = embed_row.hashed_chat_id LIMIT 2 FOR SHARE LOOP
        chats_seen := chats_seen + 1;
        IF chats_seen = 1 THEN
            IF chat_row.hashed_team_id IS DISTINCT FROM embed_row.hashed_team_id THEN
                RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
            END IF;
            SELECT * INTO chat_facts FROM public.openmates_embed_legacy_chat_write(chat_row, actor_in);
        END IF;
    END LOOP;
    IF chats_seen <> 1 THEN
        RAISE EXCEPTION 'chat_write_denied' USING ERRCODE = 'OM403';
    END IF;
    FOR existing IN SELECT * FROM public.embed_diffs
        WHERE embed_id = embed_in AND version_number = version_in LIMIT 2 FOR UPDATE LOOP
        existing_seen := existing_seen + 1;
        IF existing_seen = 1 THEN
            EXIT;
        END IF;
    END LOOP;
    IF existing_seen > 0 THEN
        IF (SELECT count(*) FROM public.embed_diffs
            WHERE embed_id = embed_in AND version_number = version_in) > 1 THEN
            RAISE EXCEPTION 'ambiguous_history' USING ERRCODE = 'OM409';
        END IF;
        IF existing.hashed_user_id IS DISTINCT FROM actor_in
           OR existing.encrypted_snapshot IS DISTINCT FROM snapshot_in
           OR existing.encrypted_patch IS DISTINCT FROM patch_in
           OR (created_given AND existing.created_at IS DISTINCT FROM created_in) THEN
            RAISE EXCEPTION 'immutable_version_mismatch' USING ERRCODE = 'OM409';
        END IF;
    ELSE
        PERFORM public.openmates_embed_legacy_revision_allowed(
            chat_facts.team_found, chat_facts.team_epoch, chat_facts.rotation_pending,
            embed_row.encrypted_content, embed_row.app_id, embed_row.skill_id);
        INSERT INTO public.embed_diffs (
            id, embed_id, version_number, hashed_user_id, encrypted_snapshot, encrypted_patch,
            created_at, has_snapshot, has_patch)
        VALUES (gen_random_uuid(), embed_in, version_in, actor_in, snapshot_in, patch_in, created_in,
            snapshot_in IS NOT NULL, patch_in IS NOT NULL);
    END IF;
    RETURN jsonb_build_object('embed_id', embed_in, 'version_number', version_in,
        'canonical_source', 'version_row', 'canonical_digest', public.openmates_embed_sha256(canonical_in), 'idempotent', existing_seen = 1);
END;
$diff$;

DO $grants$
DECLARE
    routine regprocedure;
BEGIN
    FOR routine IN
        SELECT p.oid::regprocedure FROM pg_proc AS p
        WHERE p.pronamespace = 'public'::regnamespace
          AND p.proname IN ('openmates_commit_embed_revision', 'openmates_commit_chat_diagram_revision',
                            'openmates_publish_embed_snapshot', 'openmates_write_legacy_embed_key',
                            'openmates_write_legacy_embed_diff')
    LOOP
        EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', routine);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO om_data_embed_version', routine);
    END LOOP;
END;
$grants$;
REVOKE ALL ON FUNCTION public.openmates_embed_authorize(text, text, text, text, text, boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_embed_put_history(text, text, jsonb, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_embed_legacy_chat_write(public.chats, text) FROM PUBLIC;
