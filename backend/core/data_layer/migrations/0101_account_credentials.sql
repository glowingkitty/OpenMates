SET LOCAL search_path TO pg_catalog;

DO $account_credentials$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_credentials'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing account credentials role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_credentials') IS NULL THEN
        CREATE ROLE om_data_account_credentials NOLOGIN NOINHERIT;
    END IF;
END;
$account_credentials$;

-- Account email change and the account-deletion vault key clear. The role has no table
-- privileges: the definer function below is its only door. The allow-list holds the email
-- identity columns and the Argon2id password verifier (hashed by the Rust handler, never
-- plaintext), and vault_key_id accepts only JSON null. Email must be the placeholder
-- derived from hashed_email in the same patch, as at signup and login.
GRANT USAGE ON SCHEMA public TO om_data_account_credentials;
CREATE FUNCTION public.openmates_patch_account_credentials(target uuid, supplied json)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $patch$
DECLARE
    fields text[];
    assignments text;
    saved uuid;
    field_name text;
    changes jsonb := supplied::jsonb;
BEGIN
    IF jsonb_typeof(changes) IS DISTINCT FROM 'object' OR changes = '{}'::jsonb THEN
        RAISE EXCEPTION 'Account credentials patch must contain fields' USING ERRCODE = '22023';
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
        )
    ) THEN
        RAISE EXCEPTION 'Unknown account field' USING ERRCODE = '22023';
    END IF;
    IF NOT fields <@ ARRAY[
        'email', 'password', 'hashed_email', 'encrypted_email_address',
        'encrypted_email_with_master_key', 'vault_key_id'
    ] THEN
        RAISE EXCEPTION 'This workload cannot update these account fields' USING ERRCODE = '42501';
    END IF;
    IF changes ? 'vault_key_id' AND changes -> 'vault_key_id' IS DISTINCT FROM 'null'::jsonb THEN
        RAISE EXCEPTION 'This workload may only clear the vault key' USING ERRCODE = '42501';
    END IF;
    FOREACH field_name IN ARRAY ARRAY['email', 'password', 'hashed_email'] LOOP
        IF changes ? field_name AND jsonb_typeof(changes -> field_name) IS DISTINCT FROM 'string' THEN
            RAISE EXCEPTION 'Credential field must be a string' USING ERRCODE = '22023';
        END IF;
    END LOOP;
    FOREACH field_name IN ARRAY ARRAY['encrypted_email_address', 'encrypted_email_with_master_key'] LOOP
        IF changes ? field_name AND jsonb_typeof(changes -> field_name) NOT IN ('string', 'null') THEN
            RAISE EXCEPTION 'Credential field must be a string' USING ERRCODE = '22023';
        END IF;
    END LOOP;
    IF changes ? 'password' AND (changes ->> 'password') NOT LIKE '$argon2id$%' THEN
        RAISE EXCEPTION 'Password must be an Argon2id verifier' USING ERRCODE = '42501';
    END IF;
    IF changes ? 'email' AND (
        NOT changes ? 'hashed_email'
        OR (changes ->> 'email') IS DISTINCT FROM (left(changes ->> 'hashed_email', 64) || '@example.com')
    ) THEN
        RAISE EXCEPTION 'Email must match the hashed email' USING ERRCODE = '42501';
    END IF;
    EXECUTE format(
        'UPDATE public.directus_users AS account SET %s
         FROM jsonb_populate_record(NULL::public.directus_users, $2) AS patch
         WHERE account.id = $1 RETURNING account.id',
        assignments
    ) INTO saved USING target, changes;
    IF saved IS NULL THEN RETURN false; END IF;
    PERFORM public.openmates_append_account_revision(saved, fields, '{}'::jsonb);
    RETURN true;
END;
$patch$;
REVOKE ALL ON FUNCTION public.openmates_patch_account_credentials(uuid, json) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_patch_account_credentials(uuid, json)
    TO om_data_account_credentials;
