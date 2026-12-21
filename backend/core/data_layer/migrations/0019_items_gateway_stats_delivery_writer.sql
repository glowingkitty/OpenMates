-- The last two application tables the backend still wrote through Directus REST
-- (TASK-5733): the daily signup funnel counters (server stats flush) and the
-- workflow chat delivery records. Missing tables are skipped; the write parity
-- suite lists the same tables and fails when one is absent where it is expected.
SET LOCAL search_path TO pg_catalog;

DO $openmates_items_writer_stats_delivery$
DECLARE
    name text;
BEGIN
    FOREACH name IN ARRAY ARRAY['signup_funnel_daily', 'workflow_chat_deliveries'] LOOP
        IF to_regclass('public.' || quote_ident(name)) IS NOT NULL THEN
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO om_data_items_write',
                name
            );
        END IF;
    END LOOP;
END
$openmates_items_writer_stats_delivery$;
