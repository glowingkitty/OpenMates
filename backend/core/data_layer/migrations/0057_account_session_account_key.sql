SET LOCAL search_path TO pg_catalog;

-- The full account schema has a separate users.account_id column, so a bare
-- account_id in these functions was ambiguous and every refresh and login
-- failed there. Each bare account_id means the function's own parameter or
-- variable (users.id); the bodies are otherwise unchanged. Replacing the
-- functions keeps their owners and execute grants.

CREATE OR REPLACE FUNCTION public.openmates_lock_account_refresh(credential text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $prepare$
#variable_conflict use_variable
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

CREATE OR REPLACE FUNCTION public.openmates_rotate_account_refresh(
    credential text, account_id uuid
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $rotate$
#variable_conflict use_variable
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

CREATE OR REPLACE FUNCTION public.openmates_lock_verified_account_login(
    account_id uuid, login_email text, verified_password text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $lock$
#variable_conflict use_variable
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

CREATE OR REPLACE FUNCTION public.openmates_issue_account_login(
    account_id uuid, login_email text, verified_password text, client_ip text, agent text
) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $issue$
#variable_conflict use_variable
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
