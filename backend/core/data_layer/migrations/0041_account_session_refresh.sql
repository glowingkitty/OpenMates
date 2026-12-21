SET LOCAL search_path TO pg_catalog;

DO $account_session_refresh$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_session_refresh'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing account session refresh role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_session_refresh') IS NULL THEN
        CREATE ROLE om_data_account_session_refresh NOLOGIN NOINHERIT;
    END IF;
END;
$account_session_refresh$;

-- Shared by cookie refresh and built-in login policy checks.
CREATE FUNCTION public.openmates_account_access_policies(account_id uuid, role_id uuid)
RETURNS TABLE (role_cycle boolean, policies jsonb)
LANGUAGE sql STABLE
SET search_path = pg_catalog
AS $policies$
    WITH RECURSIVE role_path(id, parent, visited, cycle) AS (
        SELECT id, parent, ARRAY[id], false FROM public.directus_roles WHERE id = role_id
        UNION ALL
        SELECT role.id, role.parent, path.visited || role.id, role.id = ANY(path.visited)
        FROM public.directus_roles AS role JOIN role_path AS path ON role.id = path.parent
        WHERE NOT path.cycle
    ), matching_policies AS (
        SELECT DISTINCT policy.id, policy.app_access, policy.admin_access, policy.ip_access
        FROM public.directus_access AS access JOIN public.directus_policies AS policy ON policy.id = access.policy
        WHERE access."user" = account_id OR access.role IN (SELECT id FROM role_path)
    )
    SELECT (SELECT coalesce(bool_or(cycle), false) FROM role_path),
           (SELECT coalesce(jsonb_agg(jsonb_build_object(
               'app_access', coalesce(app_access, false), 'admin_access', coalesce(admin_access, false),
               'ip_access', ip_access
           ) ORDER BY id), '[]'::jsonb) FROM matching_policies);
$policies$;
REVOKE ALL ON FUNCTION public.openmates_account_access_policies(uuid, uuid) FROM PUBLIC;

-- Only a caller that presents an existing credential can obtain these claims.
-- The Rust operation keeps this lock until policy evaluation and rotation end.
CREATE FUNCTION public.openmates_lock_account_refresh(credential text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $prepare$
DECLARE
    account_id uuid;
    role_id uuid;
    account_status text;
    account_provider text;
    linked_token text;
    policies jsonb;
    role_cycle boolean;
BEGIN
    IF credential IS NULL OR octet_length(credential) NOT BETWEEN 1 AND 64 THEN
        RETURN jsonb_build_object('result', 'invalid');
    END IF;
    SELECT session."user" INTO account_id FROM public.directus_sessions AS session
    WHERE session.token = credential AND session.share IS NULL AND session.expires >= now();
    IF account_id IS NULL THEN RETURN jsonb_build_object('result', 'invalid'); END IF;

    -- Lock the parent first to serialize against removal and account-wide edits.
    SELECT account.role, account.status, account.provider INTO role_id, account_status, account_provider
    FROM public.directus_users AS account WHERE account.id = account_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('result', 'invalid'); END IF;
    SELECT session.next_token INTO linked_token
    FROM public.directus_sessions AS session
    WHERE session.token = credential AND session."user" = account_id
      AND session.share IS NULL AND session.expires >= now()
    FOR UPDATE;
    IF NOT FOUND THEN RETURN jsonb_build_object('result', 'invalid'); END IF;
    IF account_status IS DISTINCT FROM 'active' THEN
        DELETE FROM public.directus_sessions WHERE token = credential;
        RETURN jsonb_build_object('result', CASE WHEN account_status = 'suspended' THEN 'suspended' ELSE 'invalid' END);
    END IF;
    -- Cookie-mode OpenMates sessions use the built-in provider only. A
    -- configured external provider must still perform its own refresh.
    IF account_provider IS DISTINCT FROM 'default' OR linked_token IS NOT NULL THEN
        RETURN jsonb_build_object('result', 'unsupported');
    END IF;

    SELECT account_access.role_cycle, account_access.policies INTO role_cycle, policies
    FROM public.openmates_account_access_policies(account_id, role_id) AS account_access;
    IF role_cycle THEN RETURN jsonb_build_object('result', 'unsupported'); END IF;

    RETURN jsonb_build_object('result', 'active', 'id', account_id, 'role', role_id, 'policies', policies);
END;
$prepare$;
REVOKE ALL ON FUNCTION public.openmates_lock_account_refresh(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_lock_account_refresh(text) TO om_data_account_session_refresh;

-- Keep the credential and expiry column format shared with cookie-mode
-- Directus sessions. The API always uses the existing 30-day deployment TTL.
CREATE FUNCTION public.openmates_rotate_account_refresh(
    credential text, account_id uuid
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $rotate$
DECLARE
    refreshed_at timestamptz := date_trunc('milliseconds', clock_timestamp());
    account_status text;
    account_provider text;
    replacement text;
BEGIN
    IF credential IS NULL OR octet_length(credential) NOT BETWEEN 1 AND 64
       OR account_id IS NULL THEN
        RAISE EXCEPTION 'Invalid account refresh rotation' USING ERRCODE = '22023';
    END IF;
    SELECT account.status, account.provider INTO account_status, account_provider
    FROM public.directus_users AS account WHERE account.id = account_id FOR NO KEY UPDATE;
    IF account_status IS DISTINCT FROM 'active' OR account_provider IS DISTINCT FROM 'default' THEN
        RETURN NULL;
    END IF;
    -- Match the existing 64-character token's 384 bits of generated entropy.
    replacement := translate(encode(public.gen_random_bytes(48), 'base64'), '+/', '-_');
    UPDATE public.directus_sessions AS session SET token = replacement, expires = refreshed_at + interval '720 hours'
    WHERE session.token = credential AND session."user" = account_id AND session.share IS NULL
      AND session.next_token IS NULL AND session.expires >= refreshed_at;
    IF NOT FOUND THEN RETURN NULL; END IF;

    UPDATE public.directus_users SET last_access = refreshed_at WHERE id = account_id;
    DELETE FROM public.directus_sessions AS session
    WHERE session."user" = account_id AND session.share IS NULL AND session.expires < refreshed_at;
    RETURN replacement;
END;
$rotate$;
REVOKE ALL ON FUNCTION public.openmates_rotate_account_refresh(text, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_rotate_account_refresh(text, uuid) TO om_data_account_session_refresh;
GRANT USAGE ON SCHEMA public TO om_data_account_session_refresh;
