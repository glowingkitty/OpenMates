SET LOCAL search_path TO pg_catalog;

DO $account_signup$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_signup'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing signup role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_signup') IS NULL THEN
        CREATE ROLE om_data_account_signup NOLOGIN NOINHERIT;
    END IF;
END;
$account_signup$;

-- Signup proof, invitation and rate-limit checks live in the first-party API.
-- This transaction accepts only its roleless signup payload and writes the
-- account and its concealed audit revision atomically.
CREATE FUNCTION public.openmates_create_signup_account(supplied json, verifier text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
SET TimeZone = 'UTC'
AS $signup$
DECLARE
    account public.directus_users%ROWTYPE;
    fields text[];
    columns text;
    values_sql text;
    account_key uuid;
    actor_id uuid;
    activity_id integer;
    accountability_mode text;
    delta jsonb;
BEGIN
    IF json_typeof(supplied) IS DISTINCT FROM 'object' OR verifier IS NULL
       OR verifier !~ '^\$argon2id\$v=19\$m=65536,t=3,p=4\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$' THEN
        RAISE EXCEPTION 'invalid_signup' USING ERRCODE = 'OM400';
    END IF;
    SELECT array_agg(field ORDER BY field), string_agg(format('%I', field), ', ' ORDER BY field),
        string_agg(format('signup.%I', field), ', ' ORDER BY field)
    INTO fields, columns, values_sql
    FROM jsonb_object_keys(supplied::jsonb) AS field;
    IF fields IS NULL OR NOT fields <@ ARRAY[
        'email', 'status', 'role', 'vault_key_id', 'vault_key_version', 'encrypted_email_address',
        'email_notifications_enabled', 'email_notification_preferences', 'email_notification_preference_choices',
        'encrypted_email_with_master_key', 'encrypted_username', 'encrypted_credit_balance', 'encrypted_devices',
        'is_admin', 'last_opened', 'signup_started_at', 'language', 'darkmode', 'hashed_email',
        'hashed_username', 'user_email_salt', 'lookup_hashes', 'credential_lookup_hashes', 'account_id'
    ] THEN
        RAISE EXCEPTION 'invalid_signup_fields' USING ERRCODE = 'OM400';
    END IF;
    account := jsonb_populate_record(NULL::public.directus_users, supplied::jsonb);
    IF account.status IS DISTINCT FROM 'active' OR account.role IS NOT NULL OR account.is_admin IS DISTINCT FROM false
       OR nullif(account.hashed_email, '') IS NULL
       OR account.email IS DISTINCT FROM (left(account.hashed_email, 64) || '@example.com')
       OR account.hashed_username IS NULL OR account.account_id IS NULL
       OR account.vault_key_id IS NULL OR account.encrypted_username IS NULL OR account.encrypted_credit_balance IS NULL THEN
        RAISE EXCEPTION 'invalid_signup_identity' USING ERRCODE = 'OM400';
    END IF;
    IF EXISTS (SELECT 1 FROM public.directus_settings WHERE nullif(auth_password_policy, '') IS NOT NULL) THEN
        RAISE EXCEPTION 'signup_policy_unavailable' USING ERRCODE = 'OM503';
    END IF;
    -- Different signup identifiers can collide across the same draw. Keep the
    -- checks and insert serialized without changing unique indexes for old accounts.
    PERFORM pg_advisory_xact_lock(hashtext('openmates-account-signup'));
    IF EXISTS (SELECT 1 FROM public.directus_users AS existing
               WHERE lower(existing.email) = lower(account.email)
                  OR existing.hashed_email = account.hashed_email
                  OR existing.hashed_username = account.hashed_username
                  OR existing.account_id = account.account_id) THEN
        RAISE EXCEPTION 'signup_identity_exists' USING ERRCODE = 'OM409';
    END IF;
    -- Older schemas did not persist this optional signup property. Directus
    -- excluded it from INSERT while retaining the original audit delta.
    IF 'encrypted_devices' = ANY(fields) AND NOT EXISTS (
        SELECT 1 FROM pg_attribute WHERE attrelid = 'public.directus_users'::regclass
            AND attname = 'encrypted_devices' AND attnum > 0 AND NOT attisdropped
    ) THEN
        SELECT string_agg(format('%I', field), ', ' ORDER BY field),
            string_agg(format('signup.%I', field), ', ' ORDER BY field)
        INTO columns, values_sql
        FROM unnest(fields) AS field WHERE field <> 'encrypted_devices';
    END IF;
    EXECUTE format('INSERT INTO public.directus_users (id, password, %s)
                   SELECT gen_random_uuid(), $2, %s
                   FROM jsonb_populate_record(NULL::public.directus_users, $1) AS signup
                   RETURNING id', columns, values_sql)
    INTO STRICT account_key USING supplied::jsonb, verifier;
    SELECT accountability INTO accountability_mode FROM public.directus_collections
    WHERE collection = 'directus_users';
    IF NOT FOUND THEN accountability_mode := 'all'; END IF;
    IF accountability_mode IS NOT NULL THEN
        SELECT identity.actor INTO actor_id FROM public.openmates_data_audit_identity AS identity
        JOIN public.directus_users AS service_actor ON service_actor.id = identity.actor
        WHERE identity.singleton AND service_actor.status = 'active';
        IF actor_id IS NULL THEN
            RAISE EXCEPTION 'signup_audit_unavailable' USING ERRCODE = 'OM503';
        END IF;
        INSERT INTO public.directus_activity (action, "user", collection, item, user_agent)
        VALUES ('create', actor_id, 'directus_users', account_key::text, 'openmates-data-layer') RETURNING id INTO activity_id;
        IF accountability_mode = 'all' THEN
            -- Directus prepares creation revisions from the input before
            -- serializing JSON columns for persistence.
            delta := supplied::jsonb || jsonb_build_object('password', '**********');
            INSERT INTO public.directus_revisions (activity, collection, item, data, delta)
            VALUES (activity_id, 'directus_users', account_key::text, delta, delta);
        END IF;
    END IF;
    RETURN jsonb_build_object('id', account_key, 'vault_key_id', account.vault_key_id, 'account_id', account.account_id);
END;
$signup$;
REVOKE ALL ON FUNCTION public.openmates_create_signup_account(json, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_create_signup_account(json, text) TO om_data_account_signup;
GRANT USAGE ON SCHEMA public TO om_data_account_signup;
