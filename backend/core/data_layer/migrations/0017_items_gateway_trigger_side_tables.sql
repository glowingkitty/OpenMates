-- Triggers on the everyday write tables (TASK-5733) run with the caller's rights
-- and keep two change feeds current: project_task_sync_* (record_project_task_sync_change,
-- fired by user_tasks, user_task_activity, user_task_key_wrappers and
-- user_work_dependencies) and personal_privacy_generations (bump_personal_privacy_generation
-- and personal_privacy_memories_truncated on user_app_settings_and_memories).
-- Directus ran them as the table owner; the items writer needs exactly the
-- inserts/updates those functions perform, and no more. Missing tables are skipped.
SET LOCAL search_path TO pg_catalog;

DO $openmates_items_writer_trigger_side_tables$
DECLARE
    name text;
BEGIN
    FOREACH name IN ARRAY ARRAY[
        'project_task_sync_clocks',
        'project_task_sync_changes',
        'personal_privacy_generations'
    ] LOOP
        IF to_regclass('public.' || quote_ident(name)) IS NOT NULL THEN
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE ON TABLE public.%I TO om_data_items_write',
                name
            );
        END IF;
    END LOOP;
END
$openmates_items_writer_trigger_side_tables$;
