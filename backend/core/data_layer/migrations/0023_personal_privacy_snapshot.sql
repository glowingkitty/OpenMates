SET LOCAL search_path TO pg_catalog;

DO $openmates_privacy_snapshot_role$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_privacy_snapshot'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing privacy snapshot role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_privacy_snapshot') IS NULL THEN
        CREATE ROLE om_data_privacy_snapshot NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_privacy_snapshot_role$;

-- PostgreSQL requires UPDATE for a row lock. Use a fixed-purpose function so
-- the snapshot login cannot change the generation counter or its epoch.
CREATE FUNCTION public.openmates_lock_personal_privacy_generation(account_id text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $generation$
DECLARE
    account_hash text := encode(sha256(convert_to(account_id, 'UTF8')), 'hex');
    token text;
BEGIN
    INSERT INTO public.personal_privacy_generations (owner_hash)
    VALUES (account_hash) ON CONFLICT (owner_hash) DO NOTHING;
    SELECT clock.epoch::text || ':' || clock.generation::text INTO token
    FROM public.personal_privacy_generations AS clock
    WHERE clock.owner_hash = account_hash FOR SHARE OF clock;
    RETURN token;
END;
$generation$;

REVOKE ALL ON FUNCTION public.openmates_lock_personal_privacy_generation(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_lock_personal_privacy_generation(text) TO om_data_privacy_snapshot;
GRANT USAGE ON SCHEMA public TO om_data_privacy_snapshot;
GRANT SELECT (id, encrypted_settings) ON public.directus_users TO om_data_privacy_snapshot;
GRANT SELECT (id, hashed_user_id, hashed_team_id, app_id, item_type, item_key,
              encrypted_item_json, item_version, created_at, updated_at)
    ON public.user_app_settings_and_memories TO om_data_privacy_snapshot;
