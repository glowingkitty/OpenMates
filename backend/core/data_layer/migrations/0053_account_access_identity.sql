SET LOCAL search_path TO pg_catalog;

DO $account_access_identity$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_access_identity'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing access identity role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_access_identity') IS NULL THEN
        CREATE ROLE om_data_account_access_identity NOLOGIN NOINHERIT;
    END IF;
END;
$account_access_identity$;

-- The first-party API verifies JWT signatures, expiration and issuer before
-- calling this projection. No profile fields or stored credentials are returned.
CREATE FUNCTION public.openmates_resolve_signed_access_identity(
    account_id uuid, share_id uuid, session_token text
) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
SET TimeZone = 'UTC'
AS $signed$
    -- directus_users also has an account_id column, which wins over the parameter
    -- inside its subquery, so the parameter is qualified with the function name.
    SELECT CASE
        WHEN session_token IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM public.directus_sessions AS session
            WHERE session.token = session_token AND session."user" IS NOT DISTINCT FROM account_id
            AND session.share IS NOT DISTINCT FROM share_id AND session.expires >= statement_timestamp()
        ) THEN NULL
        WHEN share_id IS NOT NULL THEN jsonb_build_object('share', share_id)
        WHEN EXISTS (SELECT 1 FROM public.directus_users AS account WHERE account.id = openmates_resolve_signed_access_identity.account_id AND account.status = 'active')
            THEN jsonb_build_object('id', account_id)
        ELSE NULL
    END;
$signed$;
REVOKE ALL ON FUNCTION public.openmates_resolve_signed_access_identity(uuid,uuid,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_resolve_signed_access_identity(uuid,uuid,text) TO om_data_account_access_identity;

CREATE FUNCTION public.openmates_resolve_static_access_identity(credential text)
RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog
AS $static$
    SELECT jsonb_build_object('id', account.id)
    FROM public.directus_users AS account
    WHERE account.token = credential AND account.status = 'active' AND octet_length(credential) BETWEEN 1 AND 255
    LIMIT 1;
$static$;
REVOKE ALL ON FUNCTION public.openmates_resolve_static_access_identity(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_resolve_static_access_identity(text) TO om_data_account_access_identity;
GRANT USAGE ON SCHEMA public TO om_data_account_access_identity;
