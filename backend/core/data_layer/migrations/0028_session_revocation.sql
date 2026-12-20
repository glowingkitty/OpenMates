SET LOCAL search_path TO pg_catalog;

DO $openmates_session_revocation$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_session_revoke'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing session revocation role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_session_revoke') IS NULL THEN
        CREATE ROLE om_data_session_revoke NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_session_revocation$;

-- This workload can invalidate a presented credential, or all credentials
-- for an account already authorized by the API. It cannot list credentials.
CREATE FUNCTION public.openmates_revoke_refresh_session(refresh_credential text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $revoke$
DECLARE
    auth_provider text;
BEGIN
    SELECT account.provider INTO auth_provider
    FROM public.directus_sessions AS session
    JOIN public.directus_users AS account ON account.id = session."user"
    WHERE session.token = refresh_credential
    FOR UPDATE OF session;
    IF NOT FOUND THEN RETURN true; END IF;
    -- The built-in password provider does not require external logout.
    -- Fail closed for a provider whose logout side effects are still owned by CMS.
    IF auth_provider IS DISTINCT FROM 'default' THEN RETURN false; END IF;
    DELETE FROM public.directus_sessions WHERE token = refresh_credential;
    RETURN true;
END;
$revoke$;
REVOKE ALL ON FUNCTION public.openmates_revoke_refresh_session(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_revoke_refresh_session(text) TO om_data_session_revoke;

CREATE FUNCTION public.openmates_revoke_account_sessions(account_id uuid)
RETURNS bigint
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $revoke_all$
    WITH revoked AS (
        DELETE FROM public.directus_sessions WHERE "user" = account_id RETURNING 1
    )
    SELECT count(*) FROM revoked;
$revoke_all$;
REVOKE ALL ON FUNCTION public.openmates_revoke_account_sessions(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_revoke_account_sessions(uuid) TO om_data_session_revoke;
GRANT USAGE ON SCHEMA public TO om_data_session_revoke;
