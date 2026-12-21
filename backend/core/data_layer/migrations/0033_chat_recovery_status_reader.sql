SET LOCAL search_path TO pg_catalog;

DO $chat_recovery_status_reader$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_recovery_status'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat recovery status reader is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_recovery_status') IS NULL THEN
        CREATE ROLE om_data_chat_recovery_status NOLOGIN NOINHERIT;
    END IF;
END;
$chat_recovery_status_reader$;

GRANT USAGE ON SCHEMA public TO om_data_chat_recovery_status;
GRANT SELECT (hashed_user_id, target_chat_id, state, deleted_at)
    ON public.chat_recovery_outputs TO om_data_chat_recovery_status;
GRANT SELECT (id, hashed_user_id, chat_id, preflight_id, state, invalidated_at, assistant_message_id)
    ON public.chat_completion_recovery_jobs TO om_data_chat_recovery_status;
GRANT SELECT (id, hashed_user_id, chat_id, user_message_id, state, deletion_invalidated_at,
              prepared_at, turn_id, inference_task_id)
    ON public.chat_turn_preflights TO om_data_chat_recovery_status;
GRANT SELECT (id, hashed_user_id, hashed_team_id, messages_v)
    ON public.chats TO om_data_chat_recovery_status;
GRANT SELECT (id) ON public.chat_recovery_chat_deletion_fences TO om_data_chat_recovery_status;
