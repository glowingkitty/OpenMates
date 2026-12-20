SET LOCAL search_path TO pg_catalog;

DO $openmates_email_feedback_writer$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_email_feedback_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing email feedback writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_email_feedback_write') IS NULL THEN
        CREATE ROLE om_data_email_feedback_write NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_email_feedback_writer$;

-- Keep the existing URL-namespace UUIDv5 for suppression rows created in Python
-- or Directus, so changing the writer does not change recipient identity.
CREATE FUNCTION public.openmates_email_suppression_id(environment text, recipient_hash text)
RETURNS uuid
LANGUAGE sql IMMUTABLE STRICT
SET search_path = pg_catalog
AS $identity$
    WITH digest_bytes AS (
        SELECT substring(
            public.digest(
                decode('6ba7b8119dad11d180b400c04fd430c8', 'hex')
                || convert_to('email-feedback:' || environment || ':' || recipient_hash, 'UTF8'),
                'sha1'
            ) FROM 1 FOR 16
        ) AS bytes
    )
    SELECT encode(
        set_byte(set_byte(bytes, 6, (get_byte(bytes, 6) & 15) | 80),
                 8, (get_byte(bytes, 8) & 63) | 128),
        'hex'
    )::uuid FROM digest_bytes;
$identity$;
REVOKE ALL ON FUNCTION public.openmates_email_suppression_id(text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_email_suppression_id(text, text) TO om_data_email_feedback_write;
GRANT USAGE ON SCHEMA public TO om_data_email_feedback_write;
GRANT SELECT, UPDATE (status, reason_code, last_event_at, last_event_hash,
                      suppressed_until, recent_failures, version)
    ON public.email_delivery_suppressions TO om_data_email_feedback_write;

-- The first observation uses the audited items create path. Updates must use
-- the scoped compare-and-swap endpoint and preserve the permanent-state fence.
GRANT SELECT, INSERT ON public.email_delivery_suppressions TO om_data_items_write;
