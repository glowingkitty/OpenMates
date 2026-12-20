SET LOCAL search_path TO pg_catalog;

DO $openmates_account_profile_writer$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_profile_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing account profile writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_profile_write') IS NULL THEN
        CREATE ROLE om_data_account_profile_write NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_account_profile_writer$;

-- This profile workload has no credential, role, account lifecycle, credit
-- balance, or sync-clock update privileges.
GRANT USAGE ON SCHEMA public TO om_data_account_profile_write;
GRANT SELECT (id),
      UPDATE (language, darkmode, timezone, last_online_timestamp, encrypted_username,
              hashed_username, encrypted_profileimage_url, profile_image_s3_key,
              encrypted_profile_image_aes_key, profile_image_aes_nonce,
              recommendations_enabled, follow_up_suggestions_enabled,
              encrypted_hidden_demo_chats, encrypted_top_recommended_apps,
              auto_delete_chats_after_days, auto_delete_usage_after_days)
    ON public.directus_users TO om_data_account_profile_write;

-- The audit function reads the existing hidden values only to reproduce the
-- concealment already used in Directus revision snapshots. Credentials never
-- leave this function, and the scoped writer cannot read the audit tables.
CREATE FUNCTION public.openmates_record_account_profile_revision(target uuid, fields text[])
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $revision$
DECLARE
    configured_mode text;
    actor_id uuid;
    activity_id integer;
    snapshot jsonb;
    changed jsonb;
BEGIN
    IF fields IS NULL OR EXISTS (
        SELECT 1 FROM unnest(fields) AS field
        WHERE NOT EXISTS (
            SELECT 1 FROM pg_attribute AS column_info
            WHERE column_info.attrelid = 'public.directus_users'::regclass
              AND column_info.attname = field AND column_info.attnum > 0 AND NOT column_info.attisdropped
              AND has_column_privilege(session_user, column_info.attrelid, column_info.attnum, 'UPDATE')
        )
    ) THEN
        RAISE EXCEPTION 'This workload cannot record these account fields' USING ERRCODE = '42501';
    END IF;
    SELECT accountability INTO configured_mode
    FROM public.directus_collections WHERE collection = 'directus_users';
    IF NOT FOUND THEN configured_mode := 'all'; END IF;
    IF configured_mode IS NULL THEN RETURN; END IF;

    SELECT identity.actor INTO actor_id
    FROM public.openmates_data_audit_identity AS identity
    JOIN public.directus_users AS service_actor ON service_actor.id = identity.actor
    WHERE identity.singleton AND service_actor.status = 'active';
    IF actor_id IS NULL THEN RAISE EXCEPTION 'Data workload audit identity is missing'; END IF;

    INSERT INTO public.directus_activity (action, "user", collection, item, user_agent)
    VALUES ('update', actor_id, 'directus_users', target::text, 'openmates-data-layer')
    RETURNING id INTO activity_id;
    IF configured_mode <> 'all' THEN RETURN; END IF;

    SELECT to_jsonb(account) || jsonb_build_object(
        'password', CASE WHEN nullif(account.password, '') IS NOT NULL THEN '**********' END,
        'token', CASE WHEN nullif(account.token, '') IS NOT NULL THEN '**********' END,
        'tfa_secret', CASE WHEN nullif(account.tfa_secret, '') IS NOT NULL THEN '**********' END,
        'auth_data', CASE WHEN account.auth_data::jsonb NOT IN ('null', 'false', '0', '""') THEN '**********' END,
        'last_access', to_char(account.last_access AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'policies', (
            SELECT COALESCE(jsonb_agg(access.id ORDER BY access.sort ASC NULLS LAST), '[]'::jsonb)
            FROM public.directus_access AS access WHERE access."user" = target
        )
    ) INTO STRICT snapshot
    FROM public.directus_users AS account WHERE account.id = target;
    SELECT jsonb_object_agg(field, snapshot -> field) INTO changed FROM unnest(fields) AS field;
    INSERT INTO public.directus_revisions (activity, collection, item, data, delta)
    VALUES (activity_id, 'directus_users', target::text, snapshot, changed);
END;
$revision$;
REVOKE ALL ON FUNCTION public.openmates_record_account_profile_revision(uuid, text[]) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_record_account_profile_revision(uuid, text[])
    TO om_data_account_profile_write;

CREATE FUNCTION public.openmates_patch_account_profile(target uuid, changes jsonb)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = pg_catalog
AS $patch$
DECLARE
    fields text[];
    assignments text;
    saved uuid;
BEGIN
    IF jsonb_typeof(changes) IS DISTINCT FROM 'object' OR changes = '{}'::jsonb THEN
        RAISE EXCEPTION 'An account profile patch must contain fields' USING ERRCODE = '22023';
    END IF;
    SELECT array_agg(field ORDER BY field), string_agg(format('%1$I = patch.%1$I', field), ', ' ORDER BY field)
    INTO fields, assignments
    FROM jsonb_object_keys(changes) AS field;
    IF EXISTS (
        SELECT 1 FROM unnest(fields) AS field
        WHERE NOT EXISTS (
            SELECT 1 FROM pg_attribute AS column_info
            WHERE column_info.attrelid = 'public.directus_users'::regclass
              AND column_info.attname = field AND column_info.attnum > 0 AND NOT column_info.attisdropped
              AND has_column_privilege(current_user, column_info.attrelid, column_info.attnum, 'UPDATE')
        )
    ) THEN
        RAISE EXCEPTION 'This workload cannot update these account fields' USING ERRCODE = '42501';
    END IF;
    EXECUTE format(
        'UPDATE public.directus_users AS account SET %s
         FROM jsonb_populate_record(NULL::public.directus_users, $2) AS patch
         WHERE account.id = $1 RETURNING account.id',
        assignments
    ) INTO saved USING target, changes;
    IF saved IS NULL THEN RETURN false; END IF;
    PERFORM public.openmates_record_account_profile_revision(saved, fields);
    RETURN true;
END;
$patch$;
REVOKE ALL ON FUNCTION public.openmates_patch_account_profile(uuid, jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_patch_account_profile(uuid, jsonb)
    TO om_data_account_profile_write;
