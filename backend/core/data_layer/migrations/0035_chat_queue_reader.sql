SET LOCAL search_path TO pg_catalog;

DO $chat_queue_reader$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_roles AS existing
        WHERE existing.rolname = 'om_data_chat_queue_read'
          AND (existing.rolcanlogin OR existing.rolinherit OR existing.rolsuper
               OR existing.rolcreaterole OR existing.rolcreatedb OR existing.rolreplication
               OR existing.rolbypassrls OR EXISTS (
                   SELECT 1 FROM pg_auth_members WHERE member = existing.oid
               ))
    ) THEN
        RAISE EXCEPTION 'Existing chat queue reader is incompatible with a workload access group';
    END IF;
    IF to_regrole('om_data_chat_queue_read') IS NULL THEN
        CREATE ROLE om_data_chat_queue_read NOLOGIN NOINHERIT;
    END IF;
END;
$chat_queue_reader$;

GRANT USAGE ON SCHEMA public TO om_data_chat_queue_read;
GRANT SELECT (id, hashed_user_id, hashed_team_id, chat_visibility, encrypted_chat_key,
              participant_user_hashes, participant_key_envelopes, messages_v)
    ON public.chats TO om_data_chat_queue_read;
GRANT SELECT (hashed_team_id, status)
    ON public.teams TO om_data_chat_queue_read;
GRANT SELECT (hashed_team_id, hashed_user_id, status, role)
    ON public.team_memberships TO om_data_chat_queue_read;
GRANT SELECT (chat_id, hashed_user_id, role, created_at, client_message_id,
              queue_revision, queue_pending_revision, queue_pending_token, queue_last_committed_stage_token,
              queue_last_aborted_stage_token, queue_dispatch_status, queue_dispatch_mode, queue_pause_reason,
              queue_recovery_preflight_id, queue_recovery_task_id)
    ON public.messages TO om_data_chat_queue_read;
GRANT SELECT (id, state, outbox_id, inference_commitment)
    ON public.chat_turn_preflights TO om_data_chat_queue_read;
GRANT SELECT (id, state) ON public.chat_inference_outbox TO om_data_chat_queue_read;
GRANT SELECT (id, chat_id, inference_task_id, assistant_message_id, hashed_user_id, invalidated_at, state,
              preflight_id, sealed_payload_digest)
    ON public.chat_completion_recovery_jobs TO om_data_chat_queue_read;
