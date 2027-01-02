-- The last everyday tables the backend still wrote through Directus REST, found
-- by listing every `create_item`/`update_item`/`delete_item`/`bulk_delete_items`
-- collection against the gateway write list: task archives, account imports,
-- browser runs, cold archive manifests and parts, embed diff cleanup, live item
-- snapshots and team data exports. Same privileges Directus' admin token used
-- for these rows; the write parity suite lists the same tables. Missing tables
-- are skipped, as in 0019. Billing tables, server admins and /users stay with
-- their own workloads.
SET LOCAL search_path TO pg_catalog;

DO $openmates_items_writer_remaining$
DECLARE
    name text;
BEGIN
    FOREACH name IN ARRAY ARRAY[
        'account_imports', 'browser_runs', 'cold_archive_manifests', 'cold_archive_parts',
        'embed_diffs', 'live_item_snapshots', 'team_data_exports', 'user_task_archives'
    ] LOOP
        IF to_regclass('public.' || quote_ident(name)) IS NOT NULL THEN
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO om_data_items_write',
                name
            );
        END IF;
    END LOOP;
END
$openmates_items_writer_remaining$;
