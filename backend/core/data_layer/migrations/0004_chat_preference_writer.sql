SET LOCAL search_path TO pg_catalog;

DO $openmates_chat_preference_writer$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_preferences_write'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat preference writer is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_preferences_write') IS NULL THEN
        CREATE ROLE om_data_chat_preferences_write NOLOGIN NOINHERIT;
    END IF;
END;
$openmates_chat_preference_writer$;

GRANT USAGE ON SCHEMA public TO om_data_chat_preferences_write;
GRANT SELECT (id, hashed_user_id, chat_id, encrypted_selected_ai_model, preference_v, updated_at),
      INSERT (id, hashed_user_id, chat_id, encrypted_selected_ai_model, preference_v, updated_at),
      UPDATE (encrypted_selected_ai_model, preference_v, updated_at)
    ON public.user_chat_preferences TO om_data_chat_preferences_write;
