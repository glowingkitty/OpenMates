-- Projects and archive rollout markers join the everyday writes (TASK-5733) once the
-- gateway matches Directus on them: payload-ordered insert columns, VALUE_TOO_LONG
-- on inserts and updates, and an empty read-back after an update-by-query that
-- matched nothing. Billing and server admins stay Directus-only. Missing tables
-- are skipped.
SET LOCAL search_path TO pg_catalog;

DO $openmates_items_writer_projects$
DECLARE
    name text;
BEGIN
    FOREACH name IN ARRAY ARRAY[
        'projects', 'project_commits', 'project_folders', 'project_items',
        'project_settings', 'project_sources', 'chat_message_archive_rollout'
    ] LOOP
        IF to_regclass('public.' || quote_ident(name)) IS NOT NULL THEN
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO om_data_items_write',
                name
            );
        END IF;
    END LOOP;
    -- projects_specification_scope (sync_project_specification_scope) moves a
    -- Project's Specifications with it to another owner or team: exactly these columns.
    IF to_regclass('public.user_specifications') IS NOT NULL THEN
        GRANT SELECT (home_project_hash, key_wrappers),
              UPDATE (hashed_user_id, hashed_team_id, key_wrappers)
            ON public.user_specifications TO om_data_items_write;
    END IF;
    IF to_regclass('public.user_specification_revisions') IS NOT NULL THEN
        GRANT SELECT (home_project_hash), UPDATE (hashed_user_id, hashed_team_id)
            ON public.user_specification_revisions TO om_data_items_write;
    END IF;
END
$openmates_items_writer_projects$;
