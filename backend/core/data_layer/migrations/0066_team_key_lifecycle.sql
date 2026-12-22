SET LOCAL search_path TO pg_catalog;

DO $team_key_lifecycle$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_embed_version'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing embed version role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_embed_version') IS NULL THEN
        CREATE ROLE om_data_embed_version NOLOGIN NOINHERIT;
    END IF;
END;
$team_key_lifecycle$;

-- Team key lifecycle operations of the embed-version-transaction extension
-- (team-member-removal, team-key-rotation). The role has no table privileges:
-- the definer functions below are its only door. The Rust route validates the
-- request shape (as the extension did before opening a transaction) and passes
-- typed values; every state check, lock and write order mirrors team-key-rotation.js.
-- Failures raise SQLSTATE OM400/OM403/OM404/OM409 with the extension's error code
-- as the message; the Rust route maps them to the same HTTP statuses.
GRANT USAGE ON SCHEMA public TO om_data_embed_version;

CREATE FUNCTION public.openmates_remove_team_member(
    team_hash text, actor_hash text, target_hash text, removed_at integer
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $remove$
DECLARE
    team_row public.teams%ROWTYPE;
    actor_role text;
    target_row public.team_memberships%ROWTYPE;
BEGIN
    SELECT * INTO team_row FROM public.teams
    WHERE hashed_team_id = team_hash AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'team_permission_denied' USING ERRCODE = 'OM403';
    END IF;
    SELECT role INTO actor_role FROM public.team_memberships
    WHERE hashed_team_id = team_hash AND status = 'active' AND hashed_user_id = actor_hash
    LIMIT 1 FOR SHARE;
    IF actor_role IS NULL OR actor_role NOT IN ('owner', 'admin') THEN
        RAISE EXCEPTION 'team_permission_denied' USING ERRCODE = 'OM403';
    END IF;
    SELECT * INTO target_row FROM public.team_memberships
    WHERE hashed_team_id = team_hash AND status = 'active' AND hashed_user_id = target_hash
    LIMIT 1 FOR UPDATE;
    IF NOT FOUND OR target_row.role = 'owner' THEN
        RAISE EXCEPTION 'team_member_not_found' USING ERRCODE = 'OM404';
    END IF;
    UPDATE public.team_memberships
    SET status = 'removed', removed_at = openmates_remove_team_member.removed_at,
        updated_at = openmates_remove_team_member.removed_at
    WHERE id = target_row.id;
    DELETE FROM public.team_key_wrappers
    WHERE hashed_team_id = team_hash AND hashed_user_id = target_hash;
    UPDATE public.teams
    SET rotation_pending = true, updated_at = openmates_remove_team_member.removed_at
    WHERE id = team_row.id;
    RETURN jsonb_build_object('removed', true);
END;
$remove$;
REVOKE ALL ON FUNCTION public.openmates_remove_team_member(text, text, text, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_remove_team_member(text, text, text, integer)
    TO om_data_embed_version;

-- UTF-16 length, matching the extension's JavaScript String.length bounds.
CREATE FUNCTION public.openmates_utf16_length(value text) RETURNS integer
LANGUAGE sql IMMUTABLE STRICT
SET search_path = pg_catalog, public, pg_temp
AS $$ SELECT pg_catalog.length(value)
    + pg_catalog.length(pg_catalog.regexp_replace(value, '[^\U00010000-\U0010FFFF]', '', 'g')) $$;
REVOKE ALL ON FUNCTION public.openmates_utf16_length(text) FROM PUBLIC;

-- wrappers: [{hashed_user_id, v1, v2}], projects: [{hashed_project_id, cipher}],
-- profile: the request's profile object (any JSON), all pre-validated by Rust.
CREATE FUNCTION public.openmates_apply_team_key_rotation(
    team_hash text, actor_hash text, epoch integer, previous text,
    wrappers jsonb, projects jsonb, profile jsonb
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $rotate$
DECLARE
    team_row public.teams%ROWTYPE;
    member_hashes text[];
    actor_ok boolean;
    field text;
    expected_fields text[] := ARRAY[]::text[];
    current_value text;
    entry jsonb;
    after_value text;
    new_profile jsonb := '{}'::jsonb;
    project_hashes text[];
    now_epoch integer := floor(extract(epoch FROM clock_timestamp()))::integer;
BEGIN
    SELECT * INTO team_row FROM public.teams
    WHERE hashed_team_id = team_hash AND status = 'active' FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'team_permission_denied' USING ERRCODE = 'OM403';
    END IF;
    -- Recheck membership under row locks: a removal that won the membership
    -- update cannot appear in a key set committed after it.
    PERFORM 1 FROM public.team_memberships
    WHERE hashed_team_id = team_hash AND status = 'active' FOR SHARE;
    SELECT coalesce(array_agg(hashed_user_id), ARRAY[]::text[]),
           coalesce(bool_or(hashed_user_id = actor_hash AND role IN ('owner', 'admin')), false)
    INTO member_hashes, actor_ok
    FROM public.team_memberships WHERE hashed_team_id = team_hash AND status = 'active';
    IF NOT actor_ok THEN
        RAISE EXCEPTION 'team_permission_denied' USING ERRCODE = 'OM403';
    END IF;
    IF NOT coalesce(team_row.rotation_pending, false)
       OR epoch <> coalesce(team_row.team_key_epoch, 1) + 1 THEN
        RAISE EXCEPTION 'team_key_epoch_conflict' USING ERRCODE = 'OM409';
    END IF;

    -- A concurrent profile edit must survive; the admin retries with its current ciphertext.
    IF profile IS NULL OR jsonb_typeof(profile) <> 'object' THEN
        RAISE EXCEPTION 'invalid_team_profile_rotation' USING ERRCODE = 'OM400';
    END IF;
    FOREACH field IN ARRAY ARRAY['encrypted_name', 'encrypted_description', 'encrypted_profile_image_metadata'] LOOP
        EXECUTE format('SELECT t.%I FROM public.teams t WHERE t.id = $1', field)
            INTO current_value USING team_row.id;
        IF current_value IS NOT NULL AND current_value <> '' THEN
            expected_fields := expected_fields || field;
        END IF;
    END LOOP;
    IF (SELECT count(*) FROM jsonb_object_keys(profile)) <> coalesce(array_length(expected_fields, 1), 0) THEN
        RAISE EXCEPTION 'team_profile_changed' USING ERRCODE = 'OM409';
    END IF;
    FOREACH field IN ARRAY expected_fields LOOP
        EXECUTE format('SELECT t.%I FROM public.teams t WHERE t.id = $1', field)
            INTO current_value USING team_row.id;
        entry := profile -> field;
        IF entry IS NULL OR jsonb_typeof(entry) <> 'object'
           OR (entry -> 'before') IS DISTINCT FROM to_jsonb(current_value) THEN
            RAISE EXCEPTION 'team_profile_changed' USING ERRCODE = 'OM409';
        END IF;
        IF jsonb_typeof(entry -> 'after') <> 'string' THEN
            RAISE EXCEPTION 'invalid_team_profile_rotation' USING ERRCODE = 'OM400';
        END IF;
        after_value := entry ->> 'after';
        IF after_value = '' OR public.openmates_utf16_length(after_value) > 65536 THEN
            RAISE EXCEPTION 'invalid_team_profile_rotation' USING ERRCODE = 'OM400';
        END IF;
        new_profile := new_profile || jsonb_build_object(field, after_value);
    END LOOP;

    IF (SELECT count(*) FROM jsonb_array_elements(wrappers)) <> cardinality(member_hashes)
       OR EXISTS (
           SELECT 1 FROM unnest(member_hashes) AS member(hash)
           WHERE NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(wrappers) AS w WHERE w ->> 'hashed_user_id' = member.hash)) THEN
        RAISE EXCEPTION 'team_key_member_set_changed' USING ERRCODE = 'OM409';
    END IF;
    PERFORM 1 FROM public.project_key_wrappers
    WHERE hashed_team_id = team_hash AND key_type = 'team' FOR UPDATE;
    SELECT coalesce(array_agg(hashed_project_id), ARRAY[]::text[]) INTO project_hashes
    FROM public.project_key_wrappers WHERE hashed_team_id = team_hash AND key_type = 'team';
    IF (SELECT count(*) FROM jsonb_array_elements(projects)) <> cardinality(project_hashes)
       OR EXISTS (
           SELECT 1 FROM unnest(project_hashes) AS project(hash)
           WHERE NOT EXISTS (
               SELECT 1 FROM jsonb_array_elements(projects) AS p WHERE p ->> 'hashed_project_id' = project.hash)) THEN
        RAISE EXCEPTION 'team_key_project_set_changed' USING ERRCODE = 'OM409';
    END IF;

    UPDATE public.project_key_wrappers AS existing
    SET encrypted_project_key = upload ->> 'encrypted_project_key', team_key_epoch = epoch
    FROM jsonb_array_elements(projects) AS upload
    WHERE existing.hashed_team_id = team_hash AND existing.key_type = 'team'
      AND existing.hashed_project_id = upload ->> 'hashed_project_id';
    DELETE FROM public.team_key_wrappers WHERE hashed_team_id = team_hash;
    INSERT INTO public.team_key_wrappers (
        id, hashed_team_id, hashed_user_id, team_key_epoch,
        encrypted_team_key, encrypted_team_key_v2, status, created_at, revoked_at)
    SELECT gen_random_uuid(), team_hash, w ->> 'hashed_user_id', epoch,
           w ->> 'encrypted_team_key', w ->> 'encrypted_team_key_v2', 'active', now_epoch, NULL
    FROM jsonb_array_elements(wrappers) AS w;
    UPDATE public.teams SET
        encrypted_name = coalesce(new_profile ->> 'encrypted_name', encrypted_name),
        encrypted_description = coalesce(new_profile ->> 'encrypted_description', encrypted_description),
        encrypted_profile_image_metadata = coalesce(
            new_profile ->> 'encrypted_profile_image_metadata', encrypted_profile_image_metadata),
        team_key_epoch = epoch, rotation_pending = false,
        encrypted_previous_team_keys = previous, updated_at = now_epoch
    WHERE id = team_row.id;
    RETURN jsonb_build_object('team_key_epoch', epoch);
END;
$rotate$;
REVOKE ALL ON FUNCTION public.openmates_apply_team_key_rotation(text, text, integer, text, jsonb, jsonb, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_apply_team_key_rotation(text, text, integer, text, jsonb, jsonb, jsonb)
    TO om_data_embed_version;
