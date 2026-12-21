SET LOCAL search_path TO pg_catalog;

DO $account_session_login$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_session_login'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing account login role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_session_login') IS NULL THEN
        CREATE ROLE om_data_account_session_login NOLOGIN NOINHERIT;
    END IF;
END;
$account_session_login$;

-- The private login workload verifies the existing encoded password. The
-- verifier never crosses the data-layer HTTP boundary or leaves this workload.
CREATE FUNCTION public.openmates_account_login_candidate(login_email text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $candidate$
DECLARE
    account public.directus_users%ROWTYPE;
BEGIN
    IF login_email IS NULL OR octet_length(login_email) NOT BETWEEN 1 AND 254 THEN
        RETURN jsonb_build_object('result', 'invalid');
    END IF;
    SELECT * INTO account FROM public.directus_users WHERE lower(email) = lower(login_email);
    IF NOT FOUND OR account.status IS DISTINCT FROM 'active' OR account.password IS NULL
       OR account.provider IS DISTINCT FROM 'default' OR account.hashed_email IS NULL
       OR account.email IS DISTINCT FROM (left(account.hashed_email, 64) || '@example.com') THEN
        RETURN jsonb_build_object('result', 'invalid');
    END IF;
    -- This lane handles only the built-in provider with no built-in lockout
    -- counter. The OpenMates sign-in limits and second factor stay in the API.
    IF EXISTS (SELECT 1 FROM public.directus_settings WHERE auth_login_attempts IS NOT NULL) THEN
        RETURN jsonb_build_object('result', 'unsupported');
    END IF;
    RETURN jsonb_build_object('result', 'active', 'id', account.id, 'password', account.password,
                              'otp_required', coalesce(account.tfa_secret <> '', false));
END;
$candidate$;
REVOKE ALL ON FUNCTION public.openmates_account_login_candidate(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_account_login_candidate(text) TO om_data_account_session_login;

CREATE FUNCTION public.openmates_lock_verified_account_login(
    account_id uuid, login_email text, verified_password text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $lock$
DECLARE
    account public.directus_users%ROWTYPE;
    policies jsonb;
    role_cycle boolean;
BEGIN
    SELECT * INTO account FROM public.directus_users WHERE id = account_id FOR NO KEY UPDATE;
    IF NOT FOUND OR account.status IS DISTINCT FROM 'active' OR account.provider IS DISTINCT FROM 'default'
       OR verified_password IS NULL OR account.password IS DISTINCT FROM verified_password
       OR lower(account.email) IS DISTINCT FROM lower(login_email) OR account.hashed_email IS NULL
       OR account.email IS DISTINCT FROM (left(account.hashed_email, 64) || '@example.com') THEN
        RETURN jsonb_build_object('result', 'invalid');
    END IF;
    IF (account.tfa_secret IS NOT NULL AND account.tfa_secret <> '')
       OR EXISTS (SELECT 1 FROM public.directus_settings WHERE auth_login_attempts IS NOT NULL) THEN
        RETURN jsonb_build_object('result', 'unsupported');
    END IF;
    SELECT access.role_cycle, access.policies INTO role_cycle, policies
    FROM public.openmates_account_access_policies(account_id, account.role) AS access;
    IF role_cycle OR EXISTS (
        SELECT 1 FROM jsonb_array_elements(policies) AS policy WHERE (policy ->> 'admin_access')::boolean
    ) THEN RETURN jsonb_build_object('result', 'unsupported'); END IF;
    RETURN jsonb_build_object('result', 'active', 'role', account.role, 'policies', policies);
END;
$lock$;
REVOKE ALL ON FUNCTION public.openmates_lock_verified_account_login(uuid, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_lock_verified_account_login(uuid, text, text)
    TO om_data_account_session_login;

CREATE FUNCTION public.openmates_issue_account_login(
    account_id uuid, login_email text, verified_password text, client_ip text, agent text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $issue$
DECLARE
    issued_at timestamptz := date_trunc('milliseconds', clock_timestamp());
    credential text;
BEGIN
    IF public.openmates_lock_verified_account_login(account_id, login_email, verified_password) ->> 'result'
       IS DISTINCT FROM 'active' THEN
        RETURN NULL;
    END IF;
    credential := translate(encode(public.gen_random_bytes(48), 'base64'), '+/', '-_');
    INSERT INTO public.directus_sessions (token, "user", expires, ip, user_agent, origin)
    VALUES (credential, account_id, issued_at + interval '720 hours', client_ip, left(agent, 1024), NULL);
    DELETE FROM public.directus_sessions WHERE expires < issued_at;
    INSERT INTO public.directus_activity (action, "user", timestamp, ip, user_agent, origin, collection, item)
    VALUES ('login', account_id, issued_at, client_ip, left(agent, 1024), NULL, 'directus_users', account_id::text);
    UPDATE public.directus_users SET last_access = issued_at WHERE id = account_id;
    RETURN credential;
END;
$issue$;
REVOKE ALL ON FUNCTION public.openmates_issue_account_login(uuid, text, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_issue_account_login(uuid, text, text, text, text)
    TO om_data_account_session_login;
GRANT USAGE ON SCHEMA public TO om_data_account_session_login;
