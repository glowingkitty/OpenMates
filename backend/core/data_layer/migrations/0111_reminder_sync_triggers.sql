-- Let the reminder writers advance the chat sync change log.
--
-- Triggers on public.reminders record every change in the sync clocks and the
-- change log with the rights of the writing role. The three reminder writers got
-- rights on public.reminders only, so each write failed inside the trigger.
-- SELECT on the clock is what ON CONFLICT and RETURNING need; the change log
-- stays insert-only for them. The tables exist where the sync feed is installed.
SET LOCAL search_path TO pg_catalog;

DO $openmates_reminder_sync_triggers$
BEGIN
    IF to_regclass('public.chat_sync_clocks') IS NOT NULL THEN
        GRANT SELECT (scope, revision), INSERT (scope, revision), UPDATE (revision)
            ON public.chat_sync_clocks
            TO om_data_reminders_create, om_data_reminders_owner_write, om_data_reminders_system_write;
    END IF;
    IF to_regclass('public.chat_sync_changes') IS NOT NULL THEN
        GRANT INSERT (scope, revision, chat_id, hashed_chat_id, kinds)
            ON public.chat_sync_changes
            TO om_data_reminders_create, om_data_reminders_owner_write, om_data_reminders_system_write;
    END IF;
END;
$openmates_reminder_sync_triggers$;
