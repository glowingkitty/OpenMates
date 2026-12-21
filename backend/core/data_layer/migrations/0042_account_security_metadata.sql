SET LOCAL search_path TO pg_catalog;

DO $account_security_metadata$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_security_metadata'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing account security metadata role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_security_metadata') IS NULL THEN
        CREATE ROLE om_data_account_security_metadata NOLOGIN NOINHERIT;
    END IF;
END;
$account_security_metadata$;

-- Directus snapshots store native JSON values, but its audit delta keeps
-- JSON fields without cast-json in their compact string representation.
CREATE FUNCTION public.openmates_compact_account_delta_json(source json)
RETURNS text
LANGUAGE plpgsql IMMUTABLE
SET search_path = pg_catalog
AS $compact$
BEGIN
    RETURN CASE json_typeof(source)
        WHEN 'object' THEN (
            SELECT '{' || coalesce(string_agg(to_json(field)::text || ':'
                || public.openmates_compact_account_delta_json(value), ',' ORDER BY position), '') || '}'
            FROM json_each(source) WITH ORDINALITY AS item(field, value, position)
        )
        WHEN 'array' THEN (
            SELECT '[' || coalesce(string_agg(public.openmates_compact_account_delta_json(value),
                ',' ORDER BY position), '') || ']'
            FROM json_array_elements(source) WITH ORDINALITY AS item(value, position)
        )
        WHEN 'string' THEN to_json(source #>> '{}')::text
        ELSE source::text
    END;
END;
$compact$;
REVOKE ALL ON FUNCTION public.openmates_compact_account_delta_json(json) FROM PUBLIC;

CREATE FUNCTION public.openmates_append_account_revision(target uuid, fields text[], delta_overrides jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $audit$
DECLARE
    configured_mode text;
    actor_id uuid;
    activity_id integer;
    snapshot jsonb;
    changed jsonb;
BEGIN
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
    VALUES (activity_id, 'directus_users', target::text, snapshot, changed || delta_overrides);
END;
$audit$;
REVOKE ALL ON FUNCTION public.openmates_append_account_revision(uuid, text[], jsonb) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.openmates_append_account_revision(target uuid, fields text[])
RETURNS void
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $audit_profile$
    SELECT public.openmates_append_account_revision(target, fields, '{}'::jsonb);
$audit_profile$;

-- These are OpenMates' encrypted or derived credential fields. They have no
-- Directus password, user role, token, account status or balance side effects.
GRANT USAGE ON SCHEMA public TO om_data_account_security_metadata;
CREATE FUNCTION public.openmates_patch_account_security_metadata(target uuid, supplied json)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $patch$
DECLARE
    fields text[];
    assignments text;
    saved uuid;
    json_field text;
    changes jsonb := supplied::jsonb;
    delta_overrides jsonb := '{}'::jsonb;
BEGIN
    IF jsonb_typeof(changes) IS DISTINCT FROM 'object' OR changes = '{}'::jsonb THEN
        RAISE EXCEPTION 'Account security metadata patch must contain fields' USING ERRCODE = '22023';
    END IF;
    SELECT array_agg(field ORDER BY field), string_agg(format('%1$I = patch.%1$I', field), ', ' ORDER BY field)
    INTO fields, assignments
    FROM jsonb_object_keys(changes) AS field;
    IF NOT fields <@ ARRAY[
        'hashed_email', 'user_email_salt', 'encrypted_email_address', 'encrypted_email_with_master_key',
        'encrypted_notification_email', 'encrypted_settings', 'lookup_hashes', 'credential_lookup_hashes',
        'encrypted_tfa_secret', 'encrypted_tfa_app_name', 'tfa_backup_codes_hashes', 'tfa_last_used',
        'consent_tfa_safely_stored_timestamp', 'consent_recovery_key_stored_timestamp', 'connected_devices',
        'language', 'darkmode', 'timezone', 'last_online_timestamp', 'encrypted_username', 'hashed_username',
        'encrypted_profileimage_url', 'profile_image_s3_key', 'encrypted_profile_image_aes_key',
        'profile_image_aes_nonce', 'recommendations_enabled', 'follow_up_suggestions_enabled',
        'encrypted_hidden_demo_chats', 'encrypted_top_recommended_apps', 'auto_delete_chats_after_days'
    ] THEN
        RAISE EXCEPTION 'This workload cannot update these account fields' USING ERRCODE = '42501';
    END IF;
    -- Older callers serialize these three JSON fields before calling Directus.
    -- Preserve the database JSON value when a current caller sends JSON directly.
    FOREACH json_field IN ARRAY ARRAY['lookup_hashes', 'credential_lookup_hashes', 'connected_devices']
    LOOP
        IF changes ? json_field AND NOT EXISTS (
            SELECT 1 FROM public.directus_fields
            WHERE collection = 'directus_users' AND field = json_field
              AND 'cast-json' = ANY(string_to_array(special, ','))
        ) THEN
            CASE json_typeof(supplied -> json_field)
            WHEN 'object', 'array' THEN
                delta_overrides := delta_overrides || jsonb_build_object(
                    json_field, public.openmates_compact_account_delta_json(supplied -> json_field)
                );
            WHEN 'string' THEN
                delta_overrides := delta_overrides || jsonb_build_object(json_field, supplied ->> json_field);
            ELSE NULL;
            END CASE;
        END IF;
        IF jsonb_typeof(changes -> json_field) = 'string' THEN
            changes := jsonb_set(changes, ARRAY[json_field], (changes ->> json_field)::jsonb);
        END IF;
    END LOOP;
    EXECUTE format(
        'UPDATE public.directus_users AS account SET %s
         FROM jsonb_populate_record(NULL::public.directus_users, $2) AS patch
         WHERE account.id = $1 RETURNING account.id',
        assignments
    ) INTO saved USING target, changes;
    IF saved IS NULL THEN RETURN false; END IF;
    PERFORM public.openmates_append_account_revision(saved, fields, delta_overrides);
    RETURN true;
END;
$patch$;
REVOKE ALL ON FUNCTION public.openmates_patch_account_security_metadata(uuid, json) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_patch_account_security_metadata(uuid, json)
    TO om_data_account_security_metadata;
