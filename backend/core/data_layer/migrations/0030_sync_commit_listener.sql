SET LOCAL search_path TO pg_catalog;

DO $openmates_sync_commit_listener$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_sync_commit_listener'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing sync commit listener is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_sync_commit_listener') IS NULL THEN
        CREATE ROLE om_data_sync_commit_listener NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_sync_commit_listener$;

-- PostgreSQL LISTEN needs only CONNECT. This workload has no table grants.
DO $database_access$
BEGIN
    EXECUTE format('GRANT CONNECT ON DATABASE %I TO om_data_sync_commit_listener', current_database());
END;
$database_access$;
