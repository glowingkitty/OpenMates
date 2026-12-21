-- Read access group for the Directus-compatible items gateway. Assign the
-- gateway login only this group. It reads the application tables and the user
-- table; every other directus_* system table stays unreadable, except the three
-- metadata columns of directus_fields that describe how values are cast and the
-- collection list (collection, sort_field) of directus_collections.
-- New application tables need this migration's grant loop run again.
SET LOCAL search_path TO pg_catalog;

DO $openmates_items_reader$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_items_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing items gateway reader is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_items_read') IS NULL THEN
        CREATE ROLE om_data_items_read NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_items_reader$;

GRANT USAGE ON SCHEMA public TO om_data_items_read;

DO $openmates_items_grants$
DECLARE
    table_name text;
BEGIN
    FOR table_name IN
        SELECT relation.relname
        FROM pg_class AS relation
        JOIN pg_namespace AS namespace ON namespace.oid = relation.relnamespace
        WHERE namespace.nspname = 'public'
          AND relation.relkind IN ('r', 'p')
          AND (relation.relname NOT LIKE 'directus\_%' OR relation.relname = 'directus_users')
    LOOP
        EXECUTE format('GRANT SELECT ON TABLE public.%I TO om_data_items_read', table_name);
    END LOOP;
END;
$openmates_items_grants$;

GRANT SELECT (collection, field, special) ON public.directus_fields TO om_data_items_read;
GRANT SELECT (collection, sort_field) ON public.directus_collections TO om_data_items_read;
