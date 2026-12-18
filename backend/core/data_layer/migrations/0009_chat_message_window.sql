SET LOCAL search_path TO pg_catalog;

DO $openmates_chat_message_window_role$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_message_window_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat message window role is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_message_window_read') IS NULL THEN
        CREATE ROLE om_data_chat_message_window_read NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_chat_message_window_role$;

GRANT USAGE ON SCHEMA public TO om_data_chat_message_window_read;
-- Existence, deletion state and owner presence, exactly what the extension read under its row lock.
GRANT SELECT (id, storage_state, hashed_user_id, hashed_team_id)
    ON public.chats TO om_data_chat_message_window_read;
-- The fixed ciphertext projection of hot_message_window plus the content-free timeline columns.
GRANT SELECT (id, client_message_id, chat_id, encrypted_content, role, hashed_user_id,
              encrypted_sender_name, encrypted_category, encrypted_model_name,
              encrypted_thinking_content, encrypted_thinking_signature, has_thinking,
              thinking_token_count, encrypted_pii_mappings, queue_revision,
              user_message_id, created_at)
    ON public.messages TO om_data_chat_message_window_read;

-- The extension locks the chat row FOR UPDATE before reading the window, so a read
-- never interleaves with an archive move or team transfer of the same chat.
-- PostgreSQL requires UPDATE privilege for that lock; this function keeps the
-- exact lock while the reader login still cannot change any chat column.
CREATE FUNCTION public.openmates_lock_chat_for_message_window(chat_id uuid)
RETURNS TABLE (storage_state text, owned boolean)
LANGUAGE sql SECURITY DEFINER
SET search_path = pg_catalog
AS $lock$
    SELECT chat.storage_state::text,
           (coalesce(chat.hashed_user_id, '') <> '' OR coalesce(chat.hashed_team_id, '') <> '')
    FROM public.chats AS chat WHERE chat.id = chat_id FOR UPDATE OF chat;
$lock$;

REVOKE ALL ON FUNCTION public.openmates_lock_chat_for_message_window(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.openmates_lock_chat_for_message_window(uuid)
    TO om_data_chat_message_window_read;
