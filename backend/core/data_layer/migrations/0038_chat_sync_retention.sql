SET LOCAL search_path TO pg_catalog;

DO $openmates_chat_sync_retention$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_sync_retention'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat sync retention role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_sync_retention') IS NULL THEN
        CREATE ROLE om_data_chat_sync_retention NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_chat_sync_retention$;

-- A durable switch allows each process to see the same owner without a
-- simultaneous restart. The table contains one operational row and no chat data.
CREATE TABLE public.openmates_chat_sync_retention (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    use_rust boolean NOT NULL DEFAULT false,
    last_batch timestamptz
);
INSERT INTO public.openmates_chat_sync_retention DEFAULT VALUES;
REVOKE ALL ON TABLE public.openmates_chat_sync_retention FROM PUBLIC;

CREATE FUNCTION public.openmates_prune_chat_sync_changes(source_is_rust boolean)
RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog
AS $prune$
DECLARE
    removed bigint;
BEGIN
    -- The update serializes both schedulers, even during cutover or rollback.
    -- Keep the legacy one-batch-per-hour bound across restarts and replicas.
    UPDATE public.openmates_chat_sync_retention SET last_batch = now()
    WHERE singleton AND use_rust = source_is_rust
      AND (last_batch IS NULL OR last_batch <= now() - interval '1 hour');
    IF NOT FOUND THEN RETURN 0; END IF;

    DELETE FROM public.chat_sync_changes WHERE ctid IN (
        SELECT ctid FROM public.chat_sync_changes
        WHERE created_at < now() - interval '30 days'
        LIMIT 5000
    );
    GET DIAGNOSTICS removed = ROW_COUNT;
    RETURN removed;
END;
$prune$;
REVOKE ALL ON FUNCTION public.openmates_prune_chat_sync_changes(boolean) FROM PUBLIC;

-- The Rust scheduler can use only its own branch and cannot change the switch.
CREATE FUNCTION public.openmates_run_rust_chat_sync_retention()
RETURNS bigint
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $run$
    SELECT public.openmates_prune_chat_sync_changes(true);
$run$;
REVOKE ALL ON FUNCTION public.openmates_run_rust_chat_sync_retention() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_run_rust_chat_sync_retention() TO om_data_chat_sync_retention;
GRANT USAGE ON SCHEMA public TO om_data_chat_sync_retention;
