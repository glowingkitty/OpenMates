SET LOCAL search_path TO pg_catalog;

DO $openmates_server_admin_writer$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_server_admin_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing server admin writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_server_admin_write') IS NULL THEN
        CREATE ROLE om_data_server_admin_write NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_server_admin_writer$;

GRANT USAGE ON SCHEMA public TO om_data_server_admin_write;
GRANT SELECT (id, hashed_user_id),
      INSERT (id, hashed_user_id, granted_at, is_active),
      UPDATE (is_active, revoked_at)
    ON public.server_admins TO om_data_server_admin_write;
