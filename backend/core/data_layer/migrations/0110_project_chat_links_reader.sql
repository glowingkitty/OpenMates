SET LOCAL search_path TO pg_catalog;

DO $project_chat_links$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_project_chat_links_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing Project chat links reader is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_project_chat_links_read') IS NULL THEN
        CREATE ROLE om_data_project_chat_links_read NOLOGIN NOINHERIT;
    END IF;
END;
$project_chat_links$;

-- Only the two hashes of a link plus the columns that scope it to one owner and to chats:
-- no ids, no ciphertext, no other table.
GRANT USAGE ON SCHEMA public TO om_data_project_chat_links_read;
GRANT SELECT (hashed_project_id, target_id_hash, hashed_user_id, hashed_team_id, item_type)
    ON public.project_items TO om_data_project_chat_links_read;
