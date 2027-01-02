SET LOCAL search_path TO pg_catalog;

-- Chat recovery output reads and legacy output asset references. Reproduces the
-- chat-recovery-transaction operations list_pending_outputs, get_pending_output,
-- get_output_status, get_replay_output(s), register_legacy_output_asset_references,
-- get_legacy_output_asset_binding, inspect_output_asset_references and
-- release_output_asset_references. Request shape is validated in Rust in the
-- extension's order; every state check, lock and write runs here in one
-- transaction per call. The pure reads (list, get_pending, get_status) take no
-- row locks, exactly as the extension reads through the plain database handle.
-- Output errors are raised as OM4xx errors whose message is the extension's code.
DO $reads$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_recovery_output_reads'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat recovery output reads role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_recovery_output_reads') IS NULL THEN
        CREATE ROLE om_data_chat_recovery_output_reads NOLOGIN NOINHERIT;
    END IF;
END;
$reads$;

CREATE FUNCTION public.openmates_cro_fail(code text, state text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    RAISE EXCEPTION '%', code USING ERRCODE = coalesce(state, CASE
        WHEN code IN ('chat_not_found', 'recovery_output_not_found', 'legacy_producer_actor_not_found') THEN 'OM404'
        WHEN code IN ('legacy_asset_references_too_large', 'asset_reference_inventory_too_large') THEN 'OM413'
        WHEN code LIKE 'invalid\_%' THEN 'OM400'
        ELSE 'OM409' END);
END;
$f$;

CREATE FUNCTION public.openmates_cro_is_uuid(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT jsonb_typeof(v) = 'string'
    AND (v #>> '{}') ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'; $f$;

CREATE FUNCTION public.openmates_cro_is_hex(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT jsonb_typeof(v) = 'string' AND (v #>> '{}') ~ '^[0-9a-f]{64}$'; $f$;

CREATE FUNCTION public.openmates_cro_is_int(v jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$ SELECT jsonb_typeof(v) = 'number' AND (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric)
    AND (v #>> '{}')::numeric BETWEEN 0 AND 2147483647; $f$;

-- JSON.stringify length basis: compact serialisation (no spaces).
CREATE FUNCTION public.openmates_cro_compact(v jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF jsonb_typeof(v) = 'array' THEN
        RETURN '[' || coalesce((SELECT string_agg(public.openmates_cro_compact(e.value), ',' ORDER BY e.ord)
                                FROM jsonb_array_elements(v) WITH ORDINALITY AS e(value, ord)), '') || ']';
    ELSIF jsonb_typeof(v) = 'object' THEN
        RETURN '{' || coalesce((SELECT string_agg(to_jsonb(k.key)::text || ':' || public.openmates_cro_compact(k.value), ',')
                                FROM jsonb_each(v) AS k), '') || '}';
    END IF;
    RETURN v::text;
END;
$f$;

-- outputS3FileKeys: NULL for absent, else the normalised bucket/key list.
CREATE FUNCTION public.openmates_cro_s3_keys(raw jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    item jsonb;
    seen text[] := '{}';
    result jsonb := '[]';
    key_text text;
BEGIN
    IF raw IS NULL OR jsonb_typeof(raw) = 'null' THEN RETURN NULL; END IF;
    IF jsonb_typeof(raw) <> 'array' OR jsonb_array_length(raw) > 64 THEN
        PERFORM public.openmates_cro_fail('invalid_output_s3_file_keys');
    END IF;
    FOR item IN SELECT e.value FROM jsonb_array_elements(raw) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord LOOP
        IF jsonb_typeof(item) <> 'object' OR NOT (item ?& ARRAY['bucket', 'key'])
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(item) AS k WHERE k NOT IN ('bucket', 'key')) THEN
            PERFORM public.openmates_cro_fail('invalid_output_s3_file_keys');
        END IF;
        key_text := item #>> '{key}';
        IF item -> 'bucket' <> '"chatfiles"'::jsonb OR jsonb_typeof(item -> 'key') <> 'string'
           OR key_text ~ '^\s*$' OR char_length(key_text) > 4096 OR key_text = ANY(seen) THEN
            PERFORM public.openmates_cro_fail('invalid_output_s3_file_keys');
        END IF;
        seen := seen || key_text;
        result := result || jsonb_build_array(jsonb_build_object('bucket', 'chatfiles', 'key', key_text));
    END LOOP;
    RETURN result;
END;
$f$;

-- storedOutputS3FileKeys: the json column may hold a JSON string of JSON.
CREATE FUNCTION public.openmates_cro_stored_keys(raw json) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    value jsonb := raw::jsonb;
BEGIN
    IF jsonb_typeof(value) = 'string' THEN
        BEGIN
            value := (value #>> '{}')::jsonb;
        EXCEPTION WHEN invalid_text_representation THEN
            PERFORM public.openmates_cro_fail('invalid_output_s3_file_keys', 'OM409');
        END;
    END IF;
    RETURN public.openmates_cro_s3_keys(value);
END;
$f$;

-- legacyOutputAssetReferences: validated entry array. Several refusals use the
-- extension's 400 status for the same code, kept here as OM400.
CREATE FUNCTION public.openmates_cro_legacy_refs(raw jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    allowed text[] := ARRAY['embed_id', 'output_version', 'target_chat_id', 'hashed_chat_id',
        'hashed_message_id', 'parent_embed_id', 'content_commitment', 's3_file_keys'];
    v jsonb := raw;
    entry jsonb;
    refs jsonb;
    seen text[] := '{}';
    slot text;
    result jsonb := '[]';
BEGIN
    IF v IS NULL OR jsonb_typeof(v) = 'null' THEN RETURN '[]'; END IF;
    IF jsonb_typeof(v) = 'string' THEN
        BEGIN
            v := (v #>> '{}')::jsonb;
        EXCEPTION WHEN invalid_text_representation THEN
            PERFORM public.openmates_cro_fail('legacy_asset_state_corrupt');
        END;
    END IF;
    IF jsonb_typeof(v) <> 'array' OR jsonb_array_length(v) > 128
       OR octet_length(public.openmates_cro_compact(v)) > 512 * 1024 THEN
        PERFORM public.openmates_cro_fail('legacy_asset_state_corrupt');
    END IF;
    FOR entry IN SELECT e.value FROM jsonb_array_elements(v) WITH ORDINALITY AS e(value, ord) ORDER BY e.ord LOOP
        IF jsonb_typeof(entry) <> 'object' OR NOT (entry ?& allowed)
           OR EXISTS (SELECT 1 FROM jsonb_object_keys(entry) AS k WHERE k <> ALL (allowed)) THEN
            PERFORM public.openmates_cro_fail('legacy_asset_state_corrupt', 'OM400');
        END IF;
        IF NOT public.openmates_cro_is_uuid(entry -> 'embed_id') OR NOT public.openmates_cro_is_uuid(entry -> 'target_chat_id')
           OR NOT public.openmates_cro_is_int(entry -> 'output_version') THEN
            PERFORM public.openmates_cro_fail('legacy_asset_state_corrupt', 'OM400');
        END IF;
        IF (entry ->> 'output_version')::numeric < 1
           OR entry ->> 'hashed_chat_id' IS DISTINCT FROM public.openmates_prod_hash(entry ->> 'target_chat_id') THEN
            PERFORM public.openmates_cro_fail('legacy_asset_state_corrupt');
        END IF;
        IF NOT public.openmates_cro_is_hex(entry -> 'hashed_message_id') OR NOT public.openmates_cro_is_hex(entry -> 'content_commitment')
           OR (jsonb_typeof(entry -> 'parent_embed_id') <> 'null' AND NOT public.openmates_cro_is_uuid(entry -> 'parent_embed_id')) THEN
            PERFORM public.openmates_cro_fail('legacy_asset_state_corrupt', 'OM400');
        END IF;
        refs := public.openmates_cro_s3_keys(entry -> 's3_file_keys');
        slot := (entry ->> 'embed_id') || ':' || ((entry ->> 'output_version')::numeric)::bigint::text;
        IF refs IS NULL OR slot = ANY (seen) THEN
            PERFORM public.openmates_cro_fail('legacy_asset_state_corrupt');
        END IF;
        seen := seen || slot;
        result := result || jsonb_build_array(entry || jsonb_build_object('s3_file_keys', refs));
    END LOOP;
    RETURN result;
END;
$f$;

-- authorizedOutputChat without row locks (reads through the plain handle).
-- Returns a row with a NULL id when the actor may not see the chat.
CREATE FUNCTION public.openmates_cro_chat(chat_key uuid, actor_hash text) RETURNS public.chats
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    chat public.chats%ROWTYPE;
    direct boolean;
    member_role text;
BEGIN
    SELECT * INTO chat FROM public.chats WHERE id = chat_key;
    IF NOT FOUND OR chat.storage_state = 'deleting' THEN RETURN NULL; END IF;
    IF nullif(chat.hashed_team_id, '') IS NULL THEN
        IF chat.hashed_user_id IS DISTINCT FROM actor_hash THEN RETURN NULL; END IF;
        RETURN chat;
    END IF;
    direct := public.openmates_recovery_direct_participant(chat, actor_hash);
    SELECT role INTO member_role FROM public.team_memberships
    WHERE hashed_team_id = chat.hashed_team_id AND hashed_user_id = actor_hash AND status = 'active' LIMIT 1;
    PERFORM 1 FROM public.teams WHERE hashed_team_id = chat.hashed_team_id AND status = 'active';
    IF NOT FOUND OR member_role IS NULL
       OR (member_role NOT IN ('owner', 'admin', 'member') AND NOT (direct AND member_role = 'viewer')) THEN
        RETURN NULL;
    END IF;
    RETURN chat;
EXCEPTION WHEN SQLSTATE 'OM404' THEN
    RETURN NULL;
END;
$f$;

CREATE FUNCTION public.openmates_cro_receipt(orow public.chat_recovery_outputs) RETURNS jsonb
LANGUAGE sql STABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT jsonb_build_object(
        'record_id', orow.id, 'state', orow.state, 'idempotent', true,
        'sealed_payload', CASE WHEN orow.state = 'PENDING' THEN orow.sealed_payload END,
        'payload_storage', orow.payload_storage,
        'payload_s3_key', CASE WHEN orow.state = 'PENDING' THEN orow.payload_s3_key END,
        'payload_size_bytes', orow.payload_size_bytes,
        'sealed_payload_digest', orow.sealed_payload_digest,
        'payload_verified_regions', orow.payload_verified_regions::jsonb);
$f$;

-- getReplayOutput inside the caller's transaction.
CREATE FUNCTION public.openmates_cro_replay(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := input ->> 'hashed_user_id';
    root uuid := (input ->> 'root_chat_id')::uuid;
    target uuid := (input ->> 'target_chat_id')::uuid;
    message_hash text := input ->> 'hashed_message_id';
    pf public.chat_turn_preflights%ROWTYPE;
    orow public.chat_recovery_outputs%ROWTYPE;
BEGIN
    PERFORM public.openmates_prod_unfenced(owner);
    PERFORM public.openmates_prod_lock_chats(root, target);
    SELECT * INTO pf FROM public.chat_turn_preflights WHERE id = (input ->> 'preflight_id')::uuid FOR UPDATE;
    IF NOT FOUND OR pf.state IS DISTINCT FROM 'RUNNING' OR pf.deletion_invalidated_at IS NOT NULL
       OR pf.hashed_user_id IS DISTINCT FROM owner OR pf.chat_id IS DISTINCT FROM root THEN
        PERFORM public.openmates_cro_fail('inference_not_running');
    END IF;
    PERFORM public.openmates_prod_output_chat(root, owner);
    PERFORM public.openmates_prod_output_chat(target, owner);
    IF public.openmates_prod_message_fenced(owner, target, message_hash) THEN
        PERFORM public.openmates_cro_fail('message_output_deleted');
    END IF;
    SELECT * INTO orow FROM public.chat_recovery_outputs WHERE id = (input ->> 'record_id')::uuid FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('status', 'ABSENT'); END IF;
    IF orow.producer_intent_id IS NOT NULL OR orow.deleted_at IS NOT NULL
       OR orow.hashed_user_id IS DISTINCT FROM owner OR orow.preflight_id IS DISTINCT FROM pf.id
       OR orow.root_chat_id IS DISTINCT FROM root OR orow.target_chat_id IS DISTINCT FROM target
       OR orow.subject_id IS DISTINCT FROM input ->> 'subject_id'
       OR orow.output_kind IS DISTINCT FROM input ->> 'output_kind'
       OR orow.output_version IS DISTINCT FROM (input ->> 'output_version')::integer
       OR orow.content_commitment IS DISTINCT FROM input ->> 'content_commitment'
       OR orow.hashed_message_id IS DISTINCT FROM message_hash THEN
        PERFORM public.openmates_cro_fail('replay_output_mismatch');
    END IF;
    RETURN jsonb_build_object('status', orow.state) || public.openmates_cro_receipt(orow);
END;
$f$;

CREATE FUNCTION public.openmates_cro_list(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp SET timezone = 'UTC'
AS $f$
DECLARE
    owner text := input ->> 'hashed_user_id';
    cursor_ts timestamp;
    cursor_id uuid := (input ->> 'after_record_id')::uuid;
    rows public.chat_recovery_outputs[];
    r public.chat_recovery_outputs;
    root public.chats%ROWTYPE;
    target public.chats%ROWTYPE;
    available jsonb := '[]';
    origin text;
BEGIN
    IF input ->> 'after_created_at' IS NOT NULL THEN
        BEGIN
            cursor_ts := date_trunc('milliseconds', (input ->> 'after_created_at')::timestamptz AT TIME ZONE 'UTC');
        EXCEPTION WHEN OTHERS THEN
            PERFORM public.openmates_cro_fail('invalid_output_cursor');
        END;
    END IF;
    SELECT coalesce(array_agg(o ORDER BY o.created_at, o.id), '{}') INTO rows FROM (
        SELECT * FROM public.chat_recovery_outputs
        WHERE hashed_user_id = owner AND state = 'PENDING' AND deleted_at IS NULL
          AND (cursor_ts IS NULL OR (created_at, id) > (cursor_ts, cursor_id))
        ORDER BY created_at, id LIMIT 100) AS o;
    FOREACH r IN ARRAY rows LOOP
        root := public.openmates_cro_chat(r.root_chat_id, owner);
        IF root.id IS NULL THEN CONTINUE; END IF;
        IF r.target_chat_id = r.root_chat_id THEN target := root;
        ELSE
            target := public.openmates_cro_chat(r.target_chat_id, owner);
            IF target.id IS NULL THEN CONTINUE; END IF;
        END IF;
        IF coalesce(nullif(root.hashed_team_id, ''), '') <> coalesce(nullif(r.root_hashed_team_id, ''), '')
           OR coalesce(nullif(target.hashed_team_id, ''), '') <> coalesce(nullif(root.hashed_team_id, ''), '') THEN
            CONTINUE;
        END IF;
        SELECT nullif(device_hash, '') INTO origin FROM public.chat_turn_preflights
        WHERE hashed_user_id = owner AND turn_id = r.turn_id LIMIT 1;
        available := available || jsonb_build_array(jsonb_build_object(
            'record_id', r.id, 'root_chat_id', r.root_chat_id, 'root_hashed_team_id', r.root_hashed_team_id,
            'target_chat_id', r.target_chat_id, 'turn_id', r.turn_id, 'subject_id', r.subject_id,
            'output_kind', r.output_kind, 'output_version', r.output_version,
            'chat_key_version', r.chat_key_version, 'message_role', r.message_role,
            'payload_storage', r.payload_storage, 'origin_device_hash', origin));
        origin := NULL;
    END LOOP;
    RETURN jsonb_build_object('outputs', available, 'next_cursor', CASE
        WHEN coalesce(array_length(rows, 1), 0) = 100 THEN jsonb_build_object(
            'after_created_at', to_char((rows[100]).created_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
            'after_record_id', (rows[100]).id)
        ELSE 'null'::jsonb END);
END;
$f$;

CREATE FUNCTION public.openmates_cro_get_pending(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := input ->> 'hashed_user_id';
    orow public.chat_recovery_outputs%ROWTYPE;
    root public.chats%ROWTYPE;
    chat public.chats%ROWTYPE;
BEGIN
    SELECT * INTO orow FROM public.chat_recovery_outputs
    WHERE id = (input ->> 'record_id')::uuid AND hashed_user_id = owner AND state = 'PENDING' LIMIT 1;
    IF NOT FOUND THEN PERFORM public.openmates_cro_fail('recovery_output_not_found'); END IF;
    root := public.openmates_cro_chat(orow.root_chat_id, owner);
    IF root.id IS NULL THEN PERFORM public.openmates_cro_fail('chat_not_found'); END IF;
    chat := public.openmates_cro_chat(orow.target_chat_id, owner);
    IF chat.id IS NULL THEN PERFORM public.openmates_cro_fail('chat_not_found'); END IF;
    IF coalesce(nullif(root.hashed_team_id, ''), '') <> coalesce(nullif(orow.root_hashed_team_id, ''), '')
       OR coalesce(nullif(chat.hashed_team_id, ''), '') <> coalesce(nullif(root.hashed_team_id, ''), '') THEN
        PERFORM public.openmates_cro_fail('recovery_output_not_found');
    END IF;
    RETURN jsonb_build_object(
        'record_id', orow.id, 'root_chat_id', orow.root_chat_id,
        'root_hashed_team_id', nullif(orow.root_hashed_team_id, ''),
        'target_chat_id', orow.target_chat_id, 'turn_id', orow.turn_id, 'subject_id', orow.subject_id,
        'output_kind', orow.output_kind, 'output_version', orow.output_version,
        'chat_key_version', orow.chat_key_version, 'message_role', orow.message_role,
        'sealed_payload', orow.sealed_payload, 'payload_storage', orow.payload_storage,
        'payload_s3_key', orow.payload_s3_key, 'payload_size_bytes', orow.payload_size_bytes,
        'payload_verified_regions', orow.payload_verified_regions::jsonb,
        'sealed_payload_digest', orow.sealed_payload_digest,
        'parent_id', chat.parent_id, 'messages_v', chat.messages_v, 'metadata_v', chat.metadata_v,
        'encrypted_chat_key', nullif(chat.encrypted_chat_key, ''),
        'encrypted_title', nullif(chat.encrypted_title, ''));
END;
$f$;

CREATE FUNCTION public.openmates_cro_get_status(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := input ->> 'hashed_user_id';
    orow public.chat_recovery_outputs%ROWTYPE;
    root public.chats%ROWTYPE;
    target public.chats%ROWTYPE;
    embed public.embeds%ROWTYPE;
    version public.embed_diffs%ROWTYPE;
    key_subject text;
    chat_hash text;
    has_master boolean;
    has_chat boolean;
    head_matches boolean := false;
    version_matches boolean := false;
    verified boolean := false;
    source text;
BEGIN
    SELECT * INTO orow FROM public.chat_recovery_outputs WHERE id = (input ->> 'record_id')::uuid AND hashed_user_id = owner LIMIT 1;
    IF NOT FOUND OR orow.deleted_at IS NOT NULL OR orow.state NOT IN ('PENDING', 'ACKNOWLEDGED') THEN
        PERFORM public.openmates_cro_fail('recovery_output_not_found');
    END IF;
    root := public.openmates_cro_chat(orow.root_chat_id, owner);
    target := public.openmates_cro_chat(orow.target_chat_id, owner);
    IF root.id IS NULL OR target.id IS NULL
       OR coalesce(nullif(root.hashed_team_id, ''), '') <> coalesce(nullif(orow.root_hashed_team_id, ''), '')
       OR coalesce(nullif(target.hashed_team_id, ''), '') <> coalesce(nullif(root.hashed_team_id, ''), '') THEN
        PERFORM public.openmates_cro_fail('recovery_output_not_found');
    END IF;
    chat_hash := public.openmates_prod_hash(orow.target_chat_id::text);
    IF orow.state = 'ACKNOWLEDGED' AND orow.output_kind IN ('embed', 'diff') AND orow.canonical_digest IS NOT NULL THEN
        SELECT * INTO embed FROM public.embeds WHERE embed_id = orow.subject_id AND hashed_user_id = owner LIMIT 1;
        IF FOUND AND embed.hashed_chat_id IS NOT DISTINCT FROM chat_hash AND nullif(embed.encrypted_content, '') IS NOT NULL
           AND coalesce(embed.version_number, 1) >= orow.output_version THEN
            key_subject := coalesce(nullif(embed.parent_embed_id, ''), orow.subject_id);
            SELECT coalesce(bool_or(key_type = 'master' AND nullif(encrypted_embed_key, '') IS NOT NULL), false),
                   coalesce(bool_or(key_type = 'chat' AND hashed_chat_id = chat_hash
                                    AND nullif(encrypted_embed_key, '') IS NOT NULL), false)
              INTO has_master, has_chat FROM public.embed_keys
            WHERE hashed_embed_id = public.openmates_prod_hash(key_subject) AND hashed_user_id = owner;
            IF has_master AND has_chat THEN
                head_matches := orow.output_kind = 'embed' AND coalesce(embed.version_number, 1) = orow.output_version
                    AND (orow.hashed_message_id IS NULL OR orow.hashed_message_id = embed.hashed_message_id)
                    AND public.openmates_prod_hash(embed.encrypted_content) = orow.canonical_digest;
                IF NOT head_matches THEN
                    SELECT * INTO version FROM public.embed_diffs
                    WHERE embed_id = orow.subject_id AND version_number = orow.output_version AND hashed_user_id = owner LIMIT 1;
                    version_matches := FOUND
                        AND (nullif(version.encrypted_snapshot, '') IS NOT NULL OR nullif(version.encrypted_patch, '') IS NOT NULL)
                        AND public.openmates_prod_hash('[' || coalesce(to_jsonb(nullif(version.encrypted_snapshot, ''))::text, 'null')
                            || ',' || coalesce(to_jsonb(nullif(version.encrypted_patch, ''))::text, 'null') || ']')
                            = orow.canonical_digest;
                END IF;
                verified := head_matches OR version_matches;
                source := CASE WHEN head_matches THEN 'head' WHEN version_matches THEN 'version_row' END;
            END IF;
        END IF;
    END IF;
    RETURN jsonb_build_object(
        'record_id', orow.id, 'state', orow.state, 'root_chat_id', orow.root_chat_id,
        'root_hashed_team_id', nullif(orow.root_hashed_team_id, ''),
        'target_chat_id', orow.target_chat_id, 'turn_id', orow.turn_id, 'subject_id', orow.subject_id,
        'output_kind', orow.output_kind, 'output_version', orow.output_version,
        'chat_key_version', orow.chat_key_version, 'message_role', nullif(orow.message_role, ''),
        'canonical_digest', CASE WHEN orow.state = 'ACKNOWLEDGED' THEN orow.canonical_digest END,
        'canonical_verified', verified, 'canonical_source', source);
END;
$f$;

-- checkedLegacyAssetAuthority.
CREATE FUNCTION public.openmates_cro_legacy_authority(
    actor uuid, owner text, team text, root_chat uuid, target_chat uuid, message_hash text
) RETURNS void
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    actor_row record;
    root public.chats%ROWTYPE;
    target public.chats%ROWTYPE;
BEGIN
    PERFORM public.openmates_prod_unfenced(owner);
    IF public.openmates_prod_chats_fenced(root_chat, target_chat) THEN
        PERFORM public.openmates_cro_fail('producer_chat_deleted');
    END IF;
    IF public.openmates_prod_message_fenced(owner, target_chat, message_hash) THEN
        PERFORM public.openmates_cro_fail('message_output_deleted');
    END IF;
    SELECT * INTO actor_row FROM public.directus_users WHERE id::text = actor::text;
    IF NOT FOUND OR actor_row.status IS DISTINCT FROM 'active'
       OR public.openmates_prod_hash(actor::text) IS DISTINCT FROM owner THEN
        PERFORM public.openmates_cro_fail('legacy_producer_actor_not_found');
    END IF;
    root := public.openmates_prod_output_chat(root_chat, owner);
    IF target_chat = root_chat THEN target := root;
    ELSE target := public.openmates_prod_output_chat(target_chat, owner); END IF;
    IF coalesce(nullif(root.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(team, '')
       OR coalesce(nullif(target.hashed_team_id, ''), '') IS DISTINCT FROM coalesce(nullif(root.hashed_team_id, ''), '') THEN
        PERFORM public.openmates_cro_fail('producer_team_scope_changed');
    END IF;
END;
$f$;

CREATE FUNCTION public.openmates_cro_register(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    task_key text := input ->> 'task_identity';
    actor uuid := (input ->> 'actor_user_id')::uuid;
    owner text := input ->> 'hashed_user_id';
    root uuid := (input ->> 'root_chat_id')::uuid;
    target uuid := (input ->> 'target_chat_id')::uuid;
    root_message text := input ->> 'root_user_message_id';
    primary_message text := input ->> 'primary_message_id';
    root_turn uuid := (input ->> 'root_turn_id')::uuid;
    entry jsonb;
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    child public.sub_chat_orchestration_children%ROWTYPE;
    orchestration public.sub_chat_orchestrations%ROWTYPE;
    entries jsonb;
    existing jsonb;
    next jsonb;
BEGIN
    entry := jsonb_build_object(
        'embed_id', input -> 'embed_id', 'output_version', input -> 'output_version',
        'target_chat_id', input -> 'target_chat_id', 'hashed_chat_id', public.openmates_prod_hash(target::text),
        'hashed_message_id', public.openmates_prod_hash(primary_message),
        'parent_embed_id', coalesce(input -> 'parent_embed_id', 'null'::jsonb),
        'content_commitment', input -> 'content_commitment', 's3_file_keys', input -> 's3_file_keys');
    IF (entry ->> 'output_version')::integer < 1 OR owner <> public.openmates_prod_hash(actor::text)
       OR task_key <> public.openmates_prod_hash(actor::text || ':' || root::text || ':' || root_message) THEN
        PERFORM public.openmates_cro_fail('legacy_asset_identity_mismatch');
    END IF;
    PERFORM public.openmates_prod_unfenced(owner);
    PERFORM public.openmates_prod_lock_chats(root, target);
    SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims WHERE chat_recovery_legacy_batch_claims.task_identity = task_key FOR UPDATE;
    IF NOT FOUND OR claim.state IS DISTINCT FROM 'CLAIMED' OR coalesce(claim.worker_completed, false)
       OR claim.actor_user_id IS DISTINCT FROM actor OR claim.hashed_user_id IS DISTINCT FROM owner
       OR claim.chat_id IS DISTINCT FROM root OR claim.first_message_id IS DISTINCT FROM root_message
       OR coalesce(claim.broker_task_id, '') = ''
       OR (CASE WHEN claim.kind = 'ORDINARY' THEN coalesce(claim.dispatch_binding, '') !~ '^[0-9a-f]{64}$'
                ELSE claim.kind IS DISTINCT FROM 'BATCH' OR claim.broker_task_id <> claim.id::text
                     OR coalesce(claim.batch_commitment, '') !~ '^[0-9a-f]{64}$' END) THEN
        PERFORM public.openmates_cro_fail('legacy_asset_claim_mismatch');
    END IF;
    PERFORM public.openmates_cro_legacy_authority(claim.actor_user_id, claim.hashed_user_id,
        nullif(claim.hashed_team_id, ''), claim.chat_id, target, entry ->> 'hashed_message_id');
    IF target = root THEN
        IF primary_message NOT IN (root_message, claim.broker_task_id) THEN
            PERFORM public.openmates_cro_fail('legacy_asset_identity_mismatch');
        END IF;
    ELSE
        IF root_turn IS NULL THEN PERFORM public.openmates_cro_fail('legacy_child_identity_mismatch'); END IF;
        SELECT * INTO child FROM public.sub_chat_orchestration_children
        WHERE child_chat_id = target AND user_message_id = primary_message LIMIT 1;
        IF FOUND THEN
            SELECT * INTO orchestration FROM public.sub_chat_orchestrations WHERE id = child.orchestration_id;
        END IF;
        IF NOT FOUND OR orchestration.root_chat_id IS DISTINCT FROM root OR orchestration.root_turn_id IS DISTINCT FROM root_turn
           OR orchestration.hashed_user_id IS DISTINCT FROM owner
           OR coalesce(nullif(orchestration.hashed_team_id, ''), '') <> coalesce(nullif(claim.hashed_team_id, ''), '') THEN
            PERFORM public.openmates_cro_fail('legacy_child_identity_mismatch');
        END IF;
    END IF;
    entries := public.openmates_cro_legacy_refs(claim.output_asset_references::jsonb);
    SELECT e.value INTO existing FROM jsonb_array_elements(entries) AS e(value)
    WHERE e.value -> 'embed_id' = entry -> 'embed_id' AND e.value -> 'output_version' = entry -> 'output_version' LIMIT 1;
    IF existing IS NOT NULL THEN
        IF existing <> entry THEN PERFORM public.openmates_cro_fail('legacy_asset_reference_mismatch'); END IF;
        RETURN jsonb_build_object('registered', true, 'task_identity', task_key, 'embed_id', entry -> 'embed_id',
            'output_version', entry -> 'output_version', 'idempotent', true);
    END IF;
    next := entries || jsonb_build_array(entry);
    IF jsonb_array_length(next) > 128 OR octet_length(public.openmates_cro_compact(next)) > 512 * 1024 THEN
        PERFORM public.openmates_cro_fail('legacy_asset_references_too_large');
    END IF;
    UPDATE public.chat_recovery_legacy_batch_claims SET output_asset_references = next::json
    WHERE chat_recovery_legacy_batch_claims.task_identity = task_key AND state = 'CLAIMED';
    RETURN jsonb_build_object('registered', true, 'task_identity', task_key, 'embed_id', entry -> 'embed_id',
        'output_version', entry -> 'output_version', 'idempotent', false);
END;
$f$;

CREATE FUNCTION public.openmates_cro_binding(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := input ->> 'hashed_user_id';
    identity jsonb := jsonb_build_object(
        'embed_id', input -> 'embed_id', 'output_version', input -> 'output_version',
        'target_chat_id', input -> 'target_chat_id',
        'hashed_chat_id', public.openmates_prod_hash(input ->> 'target_chat_id'),
        'hashed_message_id', input -> 'hashed_message_id',
        'parent_embed_id', coalesce(input -> 'parent_embed_id', 'null'::jsonb));
    claims public.chat_recovery_legacy_batch_claims[];
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    entries jsonb;
    matches jsonb;
BEGIN
    PERFORM public.openmates_prod_unfenced(owner);
    SELECT coalesce(array_agg(c), '{}') INTO claims FROM (
        SELECT * FROM public.chat_recovery_legacy_batch_claims
        WHERE hashed_user_id = owner AND state IN ('CLAIMED', 'COMPLETED')
          AND (output_asset_references::jsonb @> jsonb_build_array(identity)
               OR (output_asset_references IS NOT NULL AND jsonb_typeof(output_asset_references::jsonb) <> 'array'))
        LIMIT 2) AS c;
    IF coalesce(array_length(claims, 1), 0) > 1 THEN PERFORM public.openmates_cro_fail('legacy_asset_binding_ambiguous'); END IF;
    IF coalesce(array_length(claims, 1), 0) = 0 THEN RETURN jsonb_build_object('binding', NULL); END IF;
    claim := claims[1];
    entries := public.openmates_cro_legacy_refs(claim.output_asset_references::jsonb);
    SELECT coalesce(jsonb_agg(e.value), '[]') INTO matches FROM jsonb_array_elements(entries) AS e(value)
    WHERE NOT EXISTS (SELECT 1 FROM jsonb_each(identity) AS i WHERE e.value -> i.key IS DISTINCT FROM i.value);
    IF jsonb_array_length(matches) <> 1 THEN PERFORM public.openmates_cro_fail('legacy_asset_state_corrupt'); END IF;
    PERFORM public.openmates_cro_legacy_authority(claim.actor_user_id, claim.hashed_user_id,
        nullif(claim.hashed_team_id, ''), claim.chat_id, (input ->> 'target_chat_id')::uuid, input ->> 'hashed_message_id');
    RETURN jsonb_build_object('binding', jsonb_build_object(
        'task_identity', claim.task_identity, 'embed_id', input -> 'embed_id',
        'output_version', input -> 'output_version', 'content_commitment', matches -> 0 -> 'content_commitment'));
END;
$f$;

-- personalAssetDeletionFenced.
CREATE FUNCTION public.openmates_cro_asset_fenced(owner text, target uuid, original_team text, message_hash text)
RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    chat public.chats%ROWTYPE;
    fence public.chat_recovery_chat_deletion_fences%ROWTYPE;
BEGIN
    IF nullif(original_team, '') IS NOT NULL THEN RETURN false; END IF;
    SELECT * INTO chat FROM public.chats WHERE id = target LIMIT 1;
    IF FOUND AND (nullif(chat.hashed_team_id, '') IS NOT NULL OR chat.hashed_user_id IS DISTINCT FROM owner) THEN
        RETURN false;
    END IF;
    SELECT * INTO fence FROM public.chat_recovery_chat_deletion_fences
    WHERE id = target AND hashed_user_id = owner AND coalesce(scope, 'chat') = 'chat' LIMIT 1;
    IF FOUND AND nullif(fence.hashed_team_id, '') IS NULL THEN RETURN true; END IF;
    IF public.openmates_prod_message_fenced(owner, target, message_hash) THEN RETURN true; END IF;
    RETURN EXISTS (SELECT 1 FROM public.chat_recovery_account_fences WHERE id::text = owner);
END;
$f$;

CREATE FUNCTION public.openmates_cro_slot(
    source text, record_id uuid, embed text, version integer, target uuid, commitment text, keys jsonb
) RETURNS jsonb
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, public, pg_temp
AS $f$
    SELECT jsonb_build_object('source', source, 'record_id', record_id, 'embed_id', embed,
        'output_version', version, 'target_chat_id', target, 'content_commitment', commitment,
        's3_file_keys', keys);
$f$;

-- outputAssetSlots for one stored slot: the same checks as the request slots.
CREATE FUNCTION public.openmates_cro_slot_check(slot jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
BEGIN
    IF NOT public.openmates_cro_is_uuid(slot -> 'record_id') OR NOT public.openmates_cro_is_uuid(slot -> 'embed_id')
       OR NOT public.openmates_cro_is_uuid(slot -> 'target_chat_id') OR NOT public.openmates_cro_is_int(slot -> 'output_version')
       OR (slot ->> 'output_version')::numeric < 1
       OR (jsonb_typeof(slot -> 'content_commitment') <> 'null' AND NOT public.openmates_cro_is_hex(slot -> 'content_commitment'))
       OR public.openmates_cro_s3_keys(slot -> 's3_file_keys') IS NULL THEN
        PERFORM public.openmates_cro_fail('invalid_asset_reference_slots');
    END IF;
    RETURN slot || jsonb_build_object('s3_file_keys', public.openmates_cro_s3_keys(slot -> 's3_file_keys'));
END;
$f$;

-- consider(): one inventory candidate; returns the updated page state.
CREATE FUNCTION public.openmates_cro_consider(
    owner text, slot jsonb, team text, slot_message text, after jsonb,
    slots jsonb, scanned integer, last jsonb,
    OUT stop boolean, OUT slots_out jsonb, OUT scanned_out integer, OUT last_out jsonb
) RETURNS record
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    cur jsonb := jsonb_build_object('source', slot -> 'source', 'record_id', slot -> 'record_id',
        'embed_id', slot -> 'embed_id', 'output_version', slot -> 'output_version');
    normalized jsonb;
BEGIN
    stop := false; slots_out := slots; scanned_out := scanned; last_out := last;
    IF after IS NOT NULL AND ((cur ->> 'source') COLLATE "C", (cur ->> 'record_id') COLLATE "C",
            (cur ->> 'embed_id') COLLATE "C", (cur ->> 'output_version')::integer)
        <= ((after ->> 'source') COLLATE "C", (after ->> 'record_id') COLLATE "C",
            (after ->> 'embed_id') COLLATE "C", (after ->> 'output_version')::integer) THEN
        RETURN;
    END IF;
    IF scanned >= 128 THEN stop := true; RETURN; END IF;
    IF jsonb_typeof(slot -> 's3_file_keys') <> 'null'
       AND public.openmates_cro_asset_fenced(owner, (slot ->> 'target_chat_id')::uuid, team, slot_message) THEN
        normalized := public.openmates_cro_slot_check(slot);
        IF octet_length(public.openmates_cro_compact(jsonb_build_object(
               'slots', slots || jsonb_build_array(normalized), 'next_cursor', cur))) > 512 * 1024 THEN
            IF jsonb_array_length(slots) = 0 THEN PERFORM public.openmates_cro_fail('asset_reference_inventory_too_large'); END IF;
            stop := true;
            RETURN;
        END IF;
        slots_out := slots || jsonb_build_array(normalized);
    END IF;
    scanned_out := scanned + 1;
    last_out := cur;
END;
$f$;

CREATE FUNCTION public.openmates_cro_inspect(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := input ->> 'hashed_user_id';
    fld text := input ->> 'field';
    ids text[] := ARRAY(SELECT jsonb_array_elements_text(input -> 'ids'));
    message_hash text := input ->> 'hashed_message_id';
    after jsonb := CASE WHEN jsonb_typeof(input -> 'after') = 'object' THEN input -> 'after' END;
    slots jsonb := '[]';
    scanned integer := 0;
    last jsonb := NULL;
    source text;
    q record;
    entry jsonb;
    c record;
    rows_n integer;
BEGIN
    PERFORM public.openmates_prod_lock('account-recovery:' || owner);
    FOREACH source IN ARRAY ARRAY['legacy', 'sealed'] LOOP
        IF after IS NOT NULL AND source COLLATE "C" < (after ->> 'source') COLLATE "C" THEN CONTINUE; END IF;
        rows_n := 0;
        IF source = 'legacy' THEN
            FOR q IN SELECT cl.id, cl.hashed_team_id, cl.output_asset_references FROM public.chat_recovery_legacy_batch_claims cl
                WHERE cl.hashed_user_id = owner AND cl.output_asset_references IS NOT NULL
                  AND (EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(cl.output_asset_references::jsonb) = 'array'
                                    THEN cl.output_asset_references::jsonb ELSE '[]'::jsonb END) AS a
                               WHERE a ->> fld = ANY (ids) AND (message_hash IS NULL OR a ->> 'hashed_message_id' = message_hash))
                       OR jsonb_typeof(cl.output_asset_references::jsonb) <> 'array')
                  AND (after IS NULL OR after ->> 'source' IS DISTINCT FROM 'legacy' OR cl.id >= (after ->> 'record_id')::uuid)
                ORDER BY cl.id LIMIT 129 LOOP
                rows_n := rows_n + 1;
                FOR entry IN SELECT e.value FROM jsonb_array_elements(public.openmates_cro_legacy_refs(q.output_asset_references::jsonb)) AS e(value)
                    WHERE e.value ->> fld = ANY (ids) AND (message_hash IS NULL OR e.value ->> 'hashed_message_id' = message_hash)
                    ORDER BY (e.value ->> 'embed_id') COLLATE "C", (e.value ->> 'output_version')::integer LOOP
                    SELECT * INTO c FROM public.openmates_cro_consider(owner,
                        public.openmates_cro_slot('legacy', q.id, entry ->> 'embed_id', (entry ->> 'output_version')::integer,
                            (entry ->> 'target_chat_id')::uuid, entry ->> 'content_commitment', entry -> 's3_file_keys'),
                        q.hashed_team_id, entry ->> 'hashed_message_id', after, slots, scanned, last);
                    slots := c.slots_out; scanned := c.scanned_out; last := c.last_out;
                    IF c.stop THEN RETURN jsonb_build_object('slots', slots, 'next_cursor', last); END IF;
                END LOOP;
            END LOOP;
        ELSE
            FOR q IN SELECT o.id, o.subject_id, o.output_version, o.target_chat_id, o.root_hashed_team_id,
                            o.content_commitment, o.s3_file_keys, o.hashed_message_id
                FROM public.chat_recovery_outputs o
                WHERE o.hashed_user_id = owner AND o.output_kind IN ('embed', 'diff') AND o.s3_file_keys IS NOT NULL
                  AND (CASE WHEN fld = 'embed_id' THEN o.subject_id = ANY (ids) ELSE o.target_chat_id::text = ANY (ids) END)
                  AND (message_hash IS NULL OR o.hashed_message_id = message_hash)
                  AND (after IS NULL OR after ->> 'source' IS DISTINCT FROM 'sealed' OR o.id > (after ->> 'record_id')::uuid)
                ORDER BY o.id LIMIT 129 LOOP
                rows_n := rows_n + 1;
                SELECT * INTO c FROM public.openmates_cro_consider(owner,
                    public.openmates_cro_slot('sealed', q.id, q.subject_id, q.output_version, q.target_chat_id,
                        q.content_commitment, public.openmates_cro_stored_keys(q.s3_file_keys)),
                    q.root_hashed_team_id, q.hashed_message_id, after, slots, scanned, last);
                slots := c.slots_out; scanned := c.scanned_out; last := c.last_out;
                IF c.stop THEN RETURN jsonb_build_object('slots', slots, 'next_cursor', last); END IF;
            END LOOP;
        END IF;
        IF rows_n = 129 THEN RETURN jsonb_build_object('slots', slots, 'next_cursor', last); END IF;
    END LOOP;
    RETURN jsonb_build_object('slots', slots, 'next_cursor', NULL);
END;
$f$;

CREATE FUNCTION public.openmates_cro_release(input jsonb) RETURNS jsonb
LANGUAGE plpgsql SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    owner text := input ->> 'hashed_user_id';
    slot jsonb;
    released jsonb := '[]';
    retained jsonb := '[]';
    claim public.chat_recovery_legacy_batch_claims%ROWTYPE;
    out public.chat_recovery_outputs%ROWTYPE;
    entries jsonb;
    entry jsonb;
    found_row boolean;
    original_team text;
    entry_message text;
    embed_text text;
BEGIN
    PERFORM public.openmates_prod_lock('account-recovery:' || owner);
    FOR slot IN SELECT s.value FROM jsonb_array_elements(input -> 'slots') AS s(value)
        ORDER BY (s.value ->> 'source' || ':' || (s.value ->> 'record_id') || ':' || (s.value ->> 'embed_id') || ':'
                  || (s.value ->> 'output_version')) COLLATE "C" LOOP
        entry := NULL; entries := '[]'; found_row := false; embed_text := slot ->> 'embed_id';
        IF slot ->> 'source' = 'legacy' THEN
            SELECT * INTO claim FROM public.chat_recovery_legacy_batch_claims
            WHERE id = (slot ->> 'record_id')::uuid AND hashed_user_id = owner FOR UPDATE;
            found_row := FOUND;
            IF found_row THEN
                entries := public.openmates_cro_legacy_refs(claim.output_asset_references::jsonb);
                SELECT e.value INTO entry FROM jsonb_array_elements(entries) AS e(value)
                WHERE e.value -> 'embed_id' = slot -> 'embed_id' AND e.value -> 'output_version' = slot -> 'output_version' LIMIT 1;
                original_team := claim.hashed_team_id;
                entry_message := entry ->> 'hashed_message_id';
                IF entry IS NOT NULL THEN
                    entry := public.openmates_cro_slot('legacy', claim.id, entry ->> 'embed_id', (entry ->> 'output_version')::integer,
                        (entry ->> 'target_chat_id')::uuid, entry ->> 'content_commitment', entry -> 's3_file_keys');
                END IF;
            END IF;
        ELSE
            SELECT * INTO out FROM public.chat_recovery_outputs
            WHERE id = (slot ->> 'record_id')::uuid AND hashed_user_id = owner FOR UPDATE;
            found_row := FOUND;
            IF found_row THEN
                original_team := out.root_hashed_team_id;
                entry_message := out.hashed_message_id;
                IF out.output_kind IN ('embed', 'diff') AND public.openmates_cro_stored_keys(out.s3_file_keys) IS NOT NULL THEN
                    entry := public.openmates_cro_slot('sealed', out.id, out.subject_id, out.output_version, out.target_chat_id,
                        out.content_commitment, public.openmates_cro_stored_keys(out.s3_file_keys));
                END IF;
            END IF;
        END IF;
        IF entry IS NULL OR entry <> slot
           OR NOT public.openmates_cro_asset_fenced(owner, (slot ->> 'target_chat_id')::uuid, original_team, entry_message) THEN
            retained := retained || jsonb_build_array(slot);
            CONTINUE;
        END IF;
        IF slot ->> 'source' = 'sealed' AND (out.state = 'PREPARING' OR out.writer_lease_until IS NOT NULL) THEN
            -- An exact fence stops commit, but an in-flight regional copy must settle.
            IF out.writer_lease_until IS NULL
               OR out.writer_lease_until + interval '90 seconds' > (clock_timestamp() AT TIME ZONE 'UTC') THEN
                retained := retained || jsonb_build_array(slot);
                CONTINUE;
            END IF;
        END IF;
        -- Canonical writer lock order: account -> claim/output -> embed.
        PERFORM public.openmates_prod_lock('embed:' || embed_text);
        IF EXISTS (SELECT 1 FROM public.embeds WHERE embed_id = embed_text)
           OR EXISTS (SELECT 1 FROM public.embed_diffs WHERE embed_id = embed_text)
           OR EXISTS (SELECT 1 FROM public.embed_keys WHERE hashed_embed_id = public.openmates_prod_hash(embed_text)) THEN
            retained := retained || jsonb_build_array(slot);
            CONTINUE;
        END IF;
        IF slot ->> 'source' = 'legacy' THEN
            UPDATE public.chat_recovery_legacy_batch_claims SET output_asset_references = (
                SELECT coalesce(jsonb_agg(e.value ORDER BY e.ord), '[]') FROM jsonb_array_elements(entries) WITH ORDINALITY AS e(value, ord)
                WHERE e.value -> 'embed_id' <> slot -> 'embed_id' OR e.value -> 'output_version' <> slot -> 'output_version')::json
            WHERE id = claim.id AND hashed_user_id = owner;
        ELSE
            UPDATE public.chat_recovery_outputs SET s3_file_keys = NULL WHERE id = out.id AND hashed_user_id = owner;
        END IF;
        released := released || jsonb_build_array(slot);
    END LOOP;
    RETURN jsonb_build_object('released', released, 'retained', retained);
END;
$f$;

CREATE FUNCTION public.openmates_read_chat_recovery_output_reads(operation text, input jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public, pg_temp
AS $f$
DECLARE
    item jsonb;
    receipts jsonb := '[]';
BEGIN
    RETURN CASE operation
        WHEN 'list_pending_outputs' THEN public.openmates_cro_list(input)
        WHEN 'get_pending_output' THEN public.openmates_cro_get_pending(input)
        WHEN 'get_output_status' THEN public.openmates_cro_get_status(input)
        WHEN 'get_replay_output' THEN public.openmates_cro_replay(input)
        WHEN 'get_replay_outputs' THEN (
            SELECT jsonb_build_object('outputs', coalesce(jsonb_agg(
                public.openmates_cro_replay(o.value) || jsonb_build_object('record_id', o.value -> 'record_id') ORDER BY o.ord), '[]'))
            FROM jsonb_array_elements(input -> 'outputs') WITH ORDINALITY AS o(value, ord))
        WHEN 'register_legacy_output_asset_references' THEN public.openmates_cro_register(input)
        WHEN 'get_legacy_output_asset_binding' THEN public.openmates_cro_binding(input)
        WHEN 'inspect_output_asset_references' THEN public.openmates_cro_inspect(input)
        WHEN 'release_output_asset_references' THEN public.openmates_cro_release(input)
        ELSE NULL END;
END;
$f$;

REVOKE ALL ON FUNCTION public.openmates_cro_fail(text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_is_uuid(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_is_hex(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_is_int(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_compact(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_s3_keys(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_stored_keys(json) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_legacy_refs(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_chat(uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_receipt(public.chat_recovery_outputs) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_replay(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_list(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_get_pending(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_get_status(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_legacy_authority(uuid, text, text, uuid, uuid, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_register(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_binding(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_asset_fenced(text, uuid, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_slot(text, uuid, text, integer, uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_slot_check(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_consider(text, jsonb, text, text, jsonb, jsonb, integer, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_inspect(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_cro_release(jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.openmates_read_chat_recovery_output_reads(text, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_read_chat_recovery_output_reads(text, jsonb) TO om_data_chat_recovery_output_reads;
GRANT USAGE ON SCHEMA public TO om_data_chat_recovery_output_reads;
