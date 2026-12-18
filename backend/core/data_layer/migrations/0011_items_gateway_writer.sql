-- Write access group for the Directus-compatible items gateway (chat collections
-- only, until the rest of the data moves). Assign the gateway's writer login only
-- this group. The grant list is explicit: nothing is looped over all tables, no
-- directus_* system table (activity and revisions included) is writable, and no
-- DDL or sequence right is given.
SET LOCAL search_path TO pg_catalog;

DO $openmates_items_writer$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_items_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing items gateway writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_items_write') IS NULL THEN
        CREATE ROLE om_data_items_write NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_items_writer$;

GRANT USAGE ON SCHEMA public TO om_data_items_write;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
    public.chats,
    public.messages,
    public.drafts,
    public.embeds,
    public.embed_keys,
    public.chat_key_wrappers,
    public.new_chat_suggestions,
    public.usage,
    public.usage_monthly_api_key_summaries,
    public.usage_monthly_app_summaries,
    public.usage_monthly_chat_summaries,
    public.usage_daily_api_key_summaries,
    public.usage_daily_app_summaries,
    public.usage_daily_chat_summaries
TO om_data_items_write;

-- Column metadata the catalog needs (the writer reuses the reader's catalog, but
-- keeps this grant so it can introspect on its own). The reader also gains
-- `validation` so the catalog can refuse tables with Directus validation rules.
GRANT SELECT (collection, field, special, validation) ON public.directus_fields TO om_data_items_write;
GRANT SELECT (validation) ON public.directus_fields TO om_data_items_read;
