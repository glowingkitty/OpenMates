-- Collections the backend still wrote through Directus REST after the everyday set:
-- invite codes, newsletter subscribers and deliveries, the safety audit log and the
-- (server admins keep their own workload). The generic items gateway write role gets the privileges Directus'
-- admin token used for them. Missing tables are skipped and the grants are re-runnable.
SET LOCAL search_path TO pg_catalog;

DO $openmates_items_writer_directus_removal$
DECLARE
    name text;
BEGIN
    FOREACH name IN ARRAY ARRAY[
        'invite_codes', 'newsletter_subscribers', 'newsletter_deliveries',
        'safety_audit_log'
    ] LOOP
        IF to_regclass('public.' || quote_ident(name)) IS NOT NULL THEN
            EXECUTE format(
                'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.%I TO om_data_items_write',
                name
            );
        END IF;
    END LOOP;
END
$openmates_items_writer_directus_removal$;
