SET LOCAL search_path TO pg_catalog;

DO $account_deletion$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_account_deletion'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing account deletion role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_account_deletion') IS NULL THEN
        CREATE ROLE om_data_account_deletion NOLOGIN NOINHERIT;
    END IF;
END;
$account_deletion$;

-- Account deletion as Directus performs it (UsersService.deleteMany): clear the three
-- user references Directus nulls itself, delete the row (the database cascades sessions and
-- other owned rows; files still referencing the user fail with a foreign-key error, as in
-- Directus) and record one 'delete' activity row without a revision. Accounts with a role
-- (administrators) stay with Directus. The role has no table privileges.
GRANT USAGE ON SCHEMA public TO om_data_account_deletion;
CREATE FUNCTION public.openmates_delete_account(target uuid)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $delete$
DECLARE
    account_role uuid;
    configured_mode text;
    actor_id uuid;
BEGIN
    -- FOUND is PL/pgSQL's own flag; a local variable of that name would hide it and
    -- break the accountability lookup below.
    SELECT account.role INTO account_role
    FROM public.directus_users AS account WHERE account.id = target FOR UPDATE;
    IF NOT FOUND THEN RETURN false; END IF;
    IF account_role IS NOT NULL THEN
        RAISE EXCEPTION 'This workload cannot delete accounts with a role' USING ERRCODE = '42501';
    END IF;

    SELECT accountability INTO configured_mode
    FROM public.directus_collections WHERE collection = 'directus_users';
    IF NOT FOUND THEN configured_mode := 'all'; END IF;
    IF configured_mode IS NOT NULL THEN
        SELECT identity.actor INTO actor_id
        FROM public.openmates_data_audit_identity AS identity
        JOIN public.directus_users AS service_actor ON service_actor.id = identity.actor
        WHERE identity.singleton AND service_actor.status = 'active';
        IF actor_id IS NULL THEN RAISE EXCEPTION 'Data workload audit identity is missing'; END IF;
        IF actor_id = target THEN
            RAISE EXCEPTION 'The audit identity cannot be deleted' USING ERRCODE = '42501';
        END IF;
    END IF;

    UPDATE public.directus_comments SET user_updated = NULL WHERE user_updated = target;
    UPDATE public.directus_notifications SET sender = NULL WHERE sender = target;
    UPDATE public.directus_versions SET user_updated = NULL WHERE user_updated = target;
    DELETE FROM public.directus_users WHERE id = target;

    IF configured_mode IS NOT NULL THEN
        INSERT INTO public.directus_activity (action, "user", collection, item, user_agent)
        VALUES ('delete', actor_id, 'directus_users', target::text, 'openmates-data-layer');
    END IF;
    RETURN true;
END;
$delete$;
REVOKE ALL ON FUNCTION public.openmates_delete_account(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_delete_account(uuid) TO om_data_account_deletion;
