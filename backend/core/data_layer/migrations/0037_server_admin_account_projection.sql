SET LOCAL search_path TO pg_catalog;

DO $server_admin_projection$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_server_admin_projection'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing administrator projection role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_server_admin_projection') IS NULL THEN
        CREATE ROLE om_data_server_admin_projection NOLOGIN NOINHERIT;
    END IF;
END;
$server_admin_projection$;

-- Only the restricted profile and administrator-projection functions may call
-- this owner-only audit routine. Keep one masked snapshot implementation.
CREATE FUNCTION public.openmates_append_account_revision(target uuid, fields text[])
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
    VALUES (activity_id, 'directus_users', target::text, snapshot, changed);
END;
$audit$;
REVOKE ALL ON FUNCTION public.openmates_append_account_revision(uuid, text[]) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.openmates_record_account_profile_revision(target uuid, fields text[])
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $profile_audit$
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
    PERFORM public.openmates_append_account_revision(target, fields);
END;
$profile_audit$;

CREATE FUNCTION public.openmates_sync_server_admin_projection(target uuid, desired boolean)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $projection$
DECLARE
    owner_hash text;
    active_grant boolean;
BEGIN
    IF target IS NULL OR desired IS NULL THEN
        RAISE EXCEPTION 'Invalid administrator projection request' USING ERRCODE = '22023';
    END IF;
    PERFORM 1 FROM public.directus_users WHERE id = target FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN 'account_not_found'; END IF;
    owner_hash := encode(sha256(convert_to(target::text, 'UTF8')), 'hex');
    SELECT is_active INTO active_grant FROM public.server_admins
      WHERE hashed_user_id = owner_hash FOR SHARE;
    IF coalesce(active_grant, false) IS DISTINCT FROM desired THEN RETURN 'grant_mismatch'; END IF;

    UPDATE public.directus_users SET is_admin = desired WHERE id = target;
    PERFORM public.openmates_append_account_revision(target, ARRAY['is_admin']);
    RETURN 'updated';
END;
$projection$;
REVOKE ALL ON FUNCTION public.openmates_sync_server_admin_projection(uuid, boolean) FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO om_data_server_admin_projection;
GRANT EXECUTE ON FUNCTION public.openmates_sync_server_admin_projection(uuid, boolean)
    TO om_data_server_admin_projection;
